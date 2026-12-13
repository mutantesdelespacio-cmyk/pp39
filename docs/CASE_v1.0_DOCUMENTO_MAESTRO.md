# Documento Maestro de C.A.S.E. v1.0 — Arquitectura, Estado de Implementación y Pendientes de Calibración

**Versión de referencia:** `C.A.S.E. v1.0` (*Classic Analog Studio Emulator*)  
**Ámbito:** Documento técnico oficial de arquitectura, inventario verificado contra el código fuente, estado de calibración (`Spec 23`) y protocolo de expansión previo a nuevas funciones o incorporación de nuevos modelos de portaestudio.  
**Modelos activos v1.0:** **CATE 144 (1979)** (`teac-144`, inicio directo) y **CATSAM 244 (1982)** (`tascam-244`).

---

## 1. Visión, Principios de Diseño y Alcance v1.0

`C.A.S.E.` emula portaestudios analógicos multipista en casete bajo cuatro reglas invariantes verificadas en todo el código:

1. **Separación estricta entre hardware histórico y motor de estudio universal**:
   - Cada chasis reproduce sus límites físicos reales (velocidad de cinta, topología de preamplificador, tipo de EQ, sistema de reducción de ruido, número máximo de pistas simultáneas, formato de `AUX`/`TAPE CUE` y controles de transporte).
   - El **Motor Universal de Efectos** (`src/dsp/effects/`, `src/routing/`) se mantiene desacoplado de las limitaciones internas del portaestudio original y opera como parche externo/inserción de estudio sobre canales, envíos paralelos `FX A / FX B`, retornos y bus Master, disponible independientemente del chasis activo.
2. **Aislamiento inviolable entre chasis (`PortastudioCase`)**:
   - **CATE 144** conserva su Dolby B permanente (`2 enc / 4 dec`), su arquitectura de buses (`SYNC`, `AUX/CUE` mono, sin jacks `ACCESS` físicos) y sus `PRE/EQ` propios.
   - **CATSAM 244** conserva su `dbx Type II` conmutable (`4 enc / 4 dec`), su modo directo `4 CH REC`, `AUX/CUE` estéreo, `Zero Return` y sus `PRE/EQ` propios.
   - Los módulos `PRE` y `EQ` pueden intercambiarse por separado mediante `HardwareModuleCatalog`.
   - Cambiar de máquina nunca mezcla sesiones, casetes, transporte ni estados de procesamiento.
3. **Cero duplicación algorítmica entre tiempo real, render offline y pruebas**:
   - Tanto `WorkletProcessorCore` (ejecutado por `tascam244Worklet.ts`), como el fallback `ScriptProcessorNode`, `OfflineRenderer` y la batería automática en Vitest ejecutan el mismo núcleo `Tascam244DspKernel` (`src/dsp/tape/TapeCoreKernel.ts`) parametrizado por `PortastudioHardwareConfig`.
4. **Política de Honestidad Técnica (`Spec 23`)**:
   - Ningún parámetro físico queda oculto como número mágico sin trazabilidad. Todo parámetro en configuración usa el contrato `CalibratedParam<T>` (`src/machines/Machine.ts`) con certeza explícita:
     - `VERIFIED`: confirmado por manual de usuario/servicio, esquemático o medición directa documentada en `source`.
     - `APPROXIMATION`: aproximación técnica deliberada, centralizada en perfiles configurables y lista para recalibración.
     - `PENDING`: dato faltante de manual de servicio o medición en banco físico / navegador real.
     - `NOT_APPLICABLE`: característica inexistente en la máquina emulada.

---

## 2. Arquitectura Oficial del Software

### 2.1 Estructura de Módulos (`src/`)

| Capa | Directorio / Archivos clave | Responsabilidad principal |
| :--- | :--- | :--- |
| **Contenedor `CASE`** | `src/case/PortastudioCase.ts` | Host único multimodelo. Administra `CaseMachineWorkspace` aislados por `machineId`, preserva sesiones/casetes/ruteo/auxiliares al alternar chasis y expone `registerFutureMachine`. |
| **Registro y Perfiles de Máquinas** | `src/machines/Machine.ts`, `MachineHardwareConfig.ts`, `MachineRegistry.ts`, `HardwareModuleCatalog.ts`, `tascam244/`, `teac144/` | Contrato `PortastudioHardwareConfig`, resolución cronológica de modelos (`full-dsp` vs `capability-profile-only`), reglas de ruteo por modelo (`Tascam244Routing.ts`, `Teac144Routing.ts`) y catálogo intercambiable de módulos `PRE`/`EQ`. |
| **Motor de Audio y Transporte** | `src/engine/AudioEngine.ts`, `WorkletProcessorCore.ts`, `worklets/tascam244Worklet.ts`, `TransportEngine.ts`, `RecordingEngine.ts`, `MonitoringEngine.ts`, `OfflineRenderer.ts` | Orquestación Web Audio (`AudioWorklet` primario + fallback `ScriptProcessorNode`), FSM de transporte de 13 estados, límite de bounce y mixdown externo, punch-in/out, render estéreo offline y monitoreo `REMIX / CUE / AUX`. |
| **Estándar de Audio y Remuestreo** | `src/audio/AudioStandard.ts`, `AudioFileDecoder.ts`, `wavEncoder.ts`, `demoStems.ts` | Estándar de proyecto (`48,000 Hz`, `24 bits PCM`, DSP interno `float32`). `StreamingCubicResampler` en streaming y `resampleFloat32Sinc` (Lanczos/Blackman windowed-sinc) offline. |
| **Núcleo DSP y Cadena Magnética** | `src/dsp/tape/TapeCoreKernel.ts`, `MagneticTapeStage.ts`, `TapeProfiles.ts`, `src/dsp/preamps/`, `src/dsp/equalizers/`, `src/dsp/heads/`, `src/dsp/noise-reduction/`, `src/dsp/noise/`, `src/dsp/metering/`, `src/dsp/filters/` | Preamp (`Preamp144` / `Preamp244`), EQ (`BaxandallEq144` / `ParametricEq244`), NR (`DolbyB` / `DbxTypeII`), etapa magnética MOL/SOL con oversampling 2× selectivo, cabezales Permalloy/Ferrite, defectos, medición Triple/VU y analizador espectral. |
| **Motor Universal de Efectos y Ruteo** | `src/dsp/effects/*`, `src/routing/UniversalRoutingEngine.ts`, `UniversalRoutingTypes.ts`, `RoutingGraphValidator.ts` | Catálogo de **51 procesadores ejecutables** (**50 procesadores DSP activos + 1 procesador `bypass`**), más **15 descriptores ocultos de compatibilidad heredada** (`LEGACY_HIDDEN_DESCRIPTORS`), cadenas multi-slot (`CH 1–4`, `FX A/B`, `Retornos`, `Master`) y `RoutingEngineOutputConfig`. |
| **Mezclador** | `src/mixer/Channel.ts`, `Bus.ts`, `Aux.ts`, `TapeCue.ts`, `Master.ts` | Abstracciones de canal (`MIC/LINE–OFF–TAPE`), buses `L/R` con limitador de carril, envío/retorno `AUX`, mezclador independiente `TAPE CUE` y sección `Master`. |
| **Casete y Física del Medio** | `src/cassette/Cassette.ts`, `CassetteFormat.ts`, `CassetteLibrary.ts`, `CassetteAging.ts`, `TapePosition.ts`, `TapeActivity.ts` | Medio disperso por chunks (`SparseTapeMedium`), conversión tiempo/metros, 7 formulaciones seleccionables, historial de uso, envejecimiento en 3 escalas, generaciones orgánicas y mapa de actividad real por pista. |
| **Sesión y Persistencia** | `src/session/Session.ts`, `Track.ts`, `Recording.ts`, `ExternalMixdown.ts`, `SessionPersistence.ts` | Estado de sesión normalizado, regiones destructivas de grabación, mixdowns externos reimportables, IndexedDB (`tascam_244_studio_v1`) y paquetes portables JSON. |
| **Interfaz de Consola** | `src/app/App.tsx`, `src/ui/*` | Consola unificada de pantalla única, chasis diferenciados (`CATE 144` / `CATSAM 244`), puente de medidores, casetera animada, `UniversalFxDock` integrado y diálogos lazy-loaded. |

### 2.2 Estándar de Audio: PCM 24 bits frente a `float32`

El estándar de audio de `C.A.S.E. v1.0` (`src/audio/AudioStandard.ts`) distingue explícitamente tres niveles:

| Nivel | Estándar oficial | Implementación verificada en el código v1.0 |
| :--- | :--- | :--- |
| **Grabación y almacenamiento principal** | **PCM sin compresión, 48 kHz / 24 bits** (`PROJECT_SAMPLE_RATE = 48000`, `PROJECT_PCM_BIT_DEPTH = 24`) | `ImmutableSourceAsset` registra `projectSampleRate: 48000` y `bitDepth: 24`. **Nota de implementación v1.0:** `SparseTapeMedium` mantiene los chunks en memoria como `Float32Array` de trabajo a `48 kHz` y la persistencia actual en IndexedDB/JSON (`CassetteLibrary.ts` / `SessionPersistence.ts`) serializa directamente esos buffers en `base64Float32` sin cuantizarlos a 24 bits al guardar; la conversión explícita a entero PCM de 24 bits se ejecuta en la exportación WAV. |
| **Procesamiento DSP interno** | **`Float32`** (`PROJECT_INTERNAL_FORMAT = 'float32'`) | Toda la cadena (`Tascam244DspKernel`, `WorkletProcessorCore`, `OfflineRenderer`, `MagneticTapeStage` y efectos universales) opera en `Float32Array` a `48,000 Hz`. |
| **Exportación principal** | **PCM WAV, 48 kHz / 24 bits** | `encodePcmWav` (`src/audio/wavEncoder.ts`) codifica por defecto en entero lineal con signo de 24 bits (`3 bytes/muestra`) a `48,000 Hz` (usado por `renderStereoMixdown`). |

### 2.3 Aislamiento en `PortastudioCase` (`src/case/PortastudioCase.ts`)

Cada máquina registrada con estado `full-dsp` posee su propio `CaseMachineWorkspace`:
- `hardwareConfig` y `machine` (capacidades y validadores de ruteo).
- `cassette` (`CassetteState`) y `tape` (`SparseTapeMedium` independiente).
- `session` (`Tascam244Session`), `transportSnapshot`, `auxReturnGain`, `auxLoopback`, `phonesLevel`.
- `availablePhysicalInputs`, `externalSourceMode` y `immutableSources` (`48 kHz` de referencia).

Al cambiar de máquina (`AudioEngine.selectMachine`), `PortastudioCase` guarda el workspace saliente y restaura o crea el entrante limpiando buffers en el Worklet, telemetría y grabaciones activas, impidiendo contaminación cruzada entre CATE 144 y CATSAM 244.

### 2.4 Flujo de Señal por Etapa (Tiempo Real y Offline)

```text
Entrada Física / Stems (MIC / LINE) o Cinta (TAPE)
  │
  ▼
[Preamp por canal] ──(Preamp144 Clase A discreto o Preamp244 JFET dif. + OL LED)
  │                    (con intercambio opcional hardware PRE entre 144 y 244)
  ├─► [Inserto IN / Access Send-Return (Pre-EQ)]
  ├─► [Bifurcación AUX Pre-Fader (PRE / POST)]
  ▼
[EQ de Canal] ────────(BaxandallEq144 4.º orden acoplado o ParametricEq244 Wien 2 bandas)
  │                    (con intercambio opcional hardware EQ entre 144 y 244)
  ├─► [Inserto POST EQ 1 / POST EQ 2 + slots extra]
  ▼
[Fader + PAN + Asignación]
  ├──► Modo SYNC: BUS L (P1 o P3) / BUS R (P2 o P4) [máx. 2 pistas]
  └──► Modo 4 CH REC (solo 244): Directo CH 1..4 ──► Pista 1..4 [máx. 4 pistas, pre-borrado obligatorio]
  │
  ▼  (Ruta de Grabación Magnética)
[Print Channel Inserts? (según RoutingEngineOutputConfig)]
  │
  ▼
[NR Encode] ──(144: DolbyBEncoder ×2 en BUS L/R | 244: DbxTypeIIEncoder ×4 por pista)
  │
  ▼
[MagneticTapeStage] ──(MOL 315 Hz / SOL 10 kHz, oversampling 2×, histéresis, bias, ruido por pista)
  │
  ▼
[SparseTapeMedium] ──(4 pistas mono dispersas @ 48 kHz float32 de trabajo, sobrescritura destructiva por región)
  │
  ▼  (Ruta de Reproducción desde Cinta)
[PermalloyHeadStage + applyTrackCrosstalk] ──(Gap loss Wallace, spacing loss dinámico, azimuth, head bump)
  │
  ▼
[NR Decode] ──(144: DolbyBDecoder ×4 | 244: DbxTypeIIDecoder ×4)
  │
  ├──► TAPE OUT (P1..P4) / Retorno a canal (INPUT = TAPE)
  ├──► TAPE CUE (Mono en 144 / Estéreo GAIN+PAN ×4 en 244)
  └──► Envío a FX A / FX B paralelos ──► Retornos FX ──► Master L/R (+ Master Inserts) ──► MonitoringEngine (REMIX / CUE / AUX)
```

### 2.5 Reglas Históricas de Bounce Físico y Continuidad por Mixdown Externo

Para evitar la acumulación ilimitada de sobregrabaciones y *bounces* estilo DAW dentro de una misma sesión:
- **Bounce físico interno (`RecordingEngine.validateBouncePlan` / `executeMagneticBounce`)**: únicamente permitido en modo `SYNC` hacia una pista libre (`recordings.length === 0`), atravesando la cadena magnética completa (cabezal de reproducción → decoder NR → mezclador/bus → encoder NR → cabezal/etapa magnética → cinta) y registrando generación orgánica (`max(generacionesOrigen) + 1`). Se impone un **tope operativo máximo de 3 bounces por sesión** (`maxBouncesPerSession = 3`, `Spec 14.2`) como límite de seguridad para impedir ciclos ilimitados dentro de la misma sesión.
- **Continuidad de producción mediante Mixdown Estéreo Externo (`ExternalMixdown.ts` / `rerecordExternalMixdownToTrackPair`)**: cuando se alcanza el límite de 3 bounces en sesión (o cuando se desea consolidar una mezcla multipista para seguir grabando encima), el flujo oficial consiste en exportar un **mixdown estéreo externo** (`48 kHz / 24-bit PCM`) e importarlo/regrabarlo en una nueva sesión o casete sobre **dos pistas mono compatibles (`1+2` o `3+4`)**, liberando las otras dos pistas para nuevas tomas.

---

## 3. Comparativa Calibrada y Trazabilidad Documental (`VERIFIED`)

| Subsistema | CATE 144 (`teac-144`, 1979) | CATSAM 244 (`tascam-244`, 1982) | Estado `Spec 23` y Fuente Documental (`source` en `CalibratedParam<T>`) |
| :--- | :--- | :--- | :--- |
| **Velocidad nominal** | `3¾ ips` (`9,525 cm/s`; C-60 = 15 min, C-90 = 22,5 min) | `3¾ ips` (`9,525 cm/s`; C-60 = 15 min, C-90 = 22,5 min) | `VERIFIED` — 144: Manual TEAC 144 producción (`9,525 cm/s`, C-60 = 15 min, C-90 = 22,5 min); 244: `Spec 3`. |
| **Pitch / Vari-speed** | `±15 %` | `±15 %` | `VERIFIED` — 144: Manual TEAC 144 (control Pitch frontal ±15 %); 244: Manual de servicio TASCAM 244 / `Spec 3 & 12.2`. |
| **Transporte** | Teclas piano mecánicas, sin `Zero Return` | 3 motores (Capstan FG, Carretes DC, Control DC) + `Zero Return (000)` | `VERIFIED` (3 motores 244: `Spec 3`; W&F 244 `0,04 % WRMS / 0,06 % peak DIN`: `Spec 3`) / `APPROXIMATION` (rampas mecánicas 244/144 y W&F 144). |
| **Preamplificador** | Discreto Clase A (`Q101 2SK68A` + `Q102/Q103 2SA970`), Trim `50 dB`, nominal MIC `1 mV (-60 dBV)` / LINE `0,3 V (-10 dBV)`, máx. `+8 dBV` (`2,5 V RMS`), **sin LED OL**, polo Miller `C114` | Diferencial JFET (`Q101/Q102 2SK68AL`) + `U101 NJM072D`, Trim `50 dB`, nominal MIC `1 mV (-60 dB)` / LINE `0,3 V (-10 dB)`, máx. `+15 dBV` (`5,6 V RMS`), **LED OL `+22 dB`** (`R139/R140`) | `VERIFIED` (topología/techos/trim/OL) — 144: Manual TEAC 144 Fig. 3 y Sec. 14 / Esquemático MIX AMP (`Q101–Q103`, `R131=10kΩ`, `R111=30Ω`); 244: Manual servicio TASCAM 244 Sec. 3, 6 y 6-5-2 / Esquemático INPUT AMPL (`VR01=10kΩ C`, `R113=30Ω`, `R139=100kΩ/R140=12kΩ`). / `APPROXIMATION` (`harmonicColor` y pisos de ruido aislados). |
| **Ecualizador** | `BaxandallEq144` acoplado de 4.º orden (`U101 NJM4558DF`, Bass `100 Hz` / Treble `10 kHz`, `±10 dB` nominal / `±10,75` y `±10,02 dB` en red RC) | `ParametricEq244` doble Puente de Wien (`U102 NJM072D`, `62 Hz–1,5 kHz` / `1–8 kHz`, `±15 dB` panel / `±15,85` y `±16,08 dB` puente, Q proporcional `~0,44..0,64`) | `VERIFIED` — 144: Manual TEAC 144 Fig. 3 y Sec. 14 / Esquemático MIX AMP `U101` (`R119..R126`, `C109..C112`); 244: Manual servicio TASCAM 244 p. 6, Sec. 6-5-10 y 6-5-11 / Esquemático `U102` (`R119..R126`, `C110..C113`). |
| **Reducción de ruido** | **Dolby Type B** fijo sin bypass (`2 encoders` BUS L/R + `4 decoders` P1–P4, acción `±10 dB`) | **DBX Type II** conmutable (`4 encoders` + `4 decoders`, compansión `2:1 / 1:2`) | `VERIFIED` (arquitectura, conteo y razón `2:1` / `±10 dB`: `Spec 3 & 10` / arquitectura TEAC 144) / `PENDING` (curvas medidas en unidad física). |
| **Modos de grabación** | Únicamente `SYNC` (máx. 2 pistas simultáneas; 4 pistas en playback) | `SYNC` (máx. 2 pistas) + `4 CH REC` directo (1→1..4→4, pre-borrado 4 pistas) | `VERIFIED` — 144: Arquitectura histórica TEAC 144 (`Teac144Routing.ts`); 244: `Spec 7.1–7.2` (`Tascam244Routing.ts`). |
| **AUX y TAPE CUE** | `AUX` mono; monitoreo Cue mono | `AUX` estéreo (`LVL + PAN`); `TAPE CUE` estéreo dedicado | `VERIFIED` — Especificación de buses de panel/esquemático 144 vs 244 (`Teac144Profile.ts` / `Tascam244Config.ts`). |
| **Jacks `ACCESS`** | Ausentes en hardware (inserción disponible como parche virtual) | Físicos en `CH 1–4` (`post-preamp` / `ACCESS SEND-RETURN`) | `VERIFIED` — Panel/esquemático 144 vs 244 (`Spec 9.1`). |
| **Cintas y EQ de cinta** | Deck fijo `70 µs` (`playbackEqCornerHz = 2274 Hz`); 7 cintas seleccionables (4 Type II + 3 Type I `120→70 µs`) | Deck fijo `70 µs` (`playbackEqCornerHz = 2274 Hz`); 7 cintas seleccionables (4 Type II + 3 Type I `120→70 µs`) | `VERIFIED` (`70 µs` Type II CrO₂: `Spec 3`, constante `1/(2π×70µs) ≈ 2274 Hz`) / `APPROXIMATION` (curvas de las 7 formulaciones). |

---

## 4. Estado Actual de Implementación y Clasificación de Verificación

### 4.1 Estado por Subsistema

| Subsistema | Estado | Detalle verificado en código |
| :--- | :--- | :--- |
| **Núcleo DSP & Estándar de Audio** | Completo (v1.0) | `AudioWorklet` primario (`tascam244Worklet.ts` + `WorkletProcessorCore`), fallback `ScriptProcessorNode`, remuestreo cúbico en streaming y `windowed-sinc` offline (`44.1 / 48 / 96 kHz`), exportación WAV `48 kHz / 24 bits`. |
| **Transporte (13 estados)** | Completo (v1.0) | FSM completa (`STOP` a `SETTLING`), integración física de metros, `Zero Return`, bucle A/B, física de carretes y wow/flutter correlacionado. |
| **Operaciones de Grabación** | Completo (v1.0) | Modos `SYNC` y `4 CH REC`, confirmación destructiva de pre-borrado en 4 pistas, sobrescritura física en `RecordingRegion`, Punch-in/out por geometría Erase→R/P + pedal, Bounce físico (tope 3/sesión) y Mixdown externo. |
| **Preamplificadores y EQs** | Completo (v1.0) | Reconstrucción nodal/esquemática de `Preamp144`, `Preamp244`, `BaxandallEq144` (MZT) y `ParametricEq244` (Wien con Q proporcional), además de intercambiabilidad por canal en `HardwareModuleCatalog`. |
| **Reducción de Ruido** | Funcional (prototipo calibrable) | `DbxTypeII` (4 encoders / 4 decoders, detector RMS filtrado, pre/deénfasis, `referenceTrimDb`) y `DolbyB` (2 encoders / 4 decoders, banda deslizante complementaria). Curvas medidas en hardware físico permanecen `PENDING`. |
| **Cinta, Cabezales y Envejecimiento** | Funcional (prototipo calibrable) | `MagneticTapeStage` (MOL/SOL, Δbias, histéresis, ruido por pista), `PermalloyHeadStage` (Wallace gap loss, spacing loss, azimuth, crosstalk), 7 cintas + alias `maxell-xlii`, 7 defectos por posición y envejecimiento en 3 escalas. |
| **Motor Universal de Efectos** | Completo (v1.0) | **52 procesadores ejecutables** (**51 procesadores DSP activos** + **1 procesador `bypass`**), más **16 descriptores ocultos de compatibilidad heredada** (incluyendo `tape-saturator`). Incluye **CASE Reel Tape Machines** (`case-reel-tape`: Studer A827 2" 16T / Studer A80 RC-2-1/2" ½" 2T, FG456/FG9, 15/30 ips, NAB/CCIR, 4× FIR OS con PDC exacto `177` muestras @ 48 kHz y enlace VTM de 8 Grupos). Cadenas multi-slot sincronizadas en UI y `RoutingEngineOutputConfig` completo. |
| **Contenedor `CASE` y UI** | Completo (v1.0) | Inicio directo en `CATE 144`, cambio limpio a `CATSAM 244` con aislamiento total de workspace, chasis diferenciados, VU balístico con `prefers-reduced-motion`, `UniversalFxDock`, `ReelTapeMachinesEditor` y `TechnicalAuditDialog`. |
| **Persistencia e Importación** | Completo (v1.0) | IndexedDB (`cassettes`, `sessions`, `externalMixdowns`), exportación/importación portátil JSON, decodificación de WAV/FLAC/MP3 a estándar `48 kHz` con assets fuente inmutables y migración de sesiones heredadas (`1⅞ ips`, `44.1 / 96 kHz`). |

### 4.2 Verificación Automatizada, Inspección y Mediciones Pendientes

La batería actual en Vitest (`npx vitest run`) ejecuta **38 archivos de prueba y más de 225 tests** (`tsc --noEmit`, `eslint` y `vite build` limpios). Para no confundir cobertura de pruebas unitarias/harness con benchmarks en navegador real, cada afirmación técnica se clasifica así:

| Afirmación técnica / de rendimiento | Clasificación de verificación | Evidencia concreta o pendiente |
| :--- | :--- | :--- |
| **Ejecución de `tascam244Worklet.ts` en entorno de pruebas** (`64/128/256/384/512`, `44.1/48/96 kHz`, `tapeSync` transferible) | **Verificada mediante prueba automatizada (`VERIFIED` en harness)** | `AudioWorkletRuntime.test.ts` y `AudioWorkletAndStandard.test.ts` ejecutan `tascam244Worklet.ts` y `WorkletProcessorCore` con un harness que simula `AudioWorkletProcessor`, `registerProcessor`, `MessagePort` y `AudioContext`. |
| **Ejecución en `AudioWorkletGlobalScope` real de Chromium/navegador y dispositivo físico** | **`PENDING` (integración en navegador real)** | Pendiente prueba E2E/medición en navegador Chromium real con `AudioContext` nativo, hilo `AudioWorkletGlobalScope` real y dispositivo físico de audio. |
| **Procesamiento de buffers variables sin clics ni saltos** | **Verificada mediante prueba automatizada** | `AudioWorkletRuntime.test.ts` (`[64, 128, 384, 512, ...]`) y `LegacyResampling.test.ts` (`>384,000` muestras continuas en `44.1 / 96 → 48 kHz`). |
| **Continuidad de estado y reinicio limpio (`reset()`)** | **Verificada mediante prueba automatizada** | `SaturationFidelityAndBounds.test.ts`, `UniversalEngineCompleteness.test.ts` (paridad tras `reset()` en todo el catálogo) y `CaseArchitecture.test.ts`. |
| **Compensación de latencia paralela (PDC) y reporte `getLatencySamples()`** | **Verificada mediante prueba automatizada** | `UniversalProcessorLibrary.test.ts`, `UniversalEngineCompleteness.test.ts`, `UniversalRoutingAcceptance.test.ts` y `AudioWorkletAndStandard.test.ts`. |
| **Paridad funcional Tiempo Real ↔ `OfflineRenderer`** | **Verificada mediante prueba automatizada** | `UniversalEngineCompleteness.test.ts` (`RoutingEngineOutputConfig`), `TapeCoreKernel.test.ts` y `TapePhysicsAndDefects.test.ts`. |
| **Cero asignaciones en telemetría y desactivación de buffers `ScriptProcessor` bajo Worklet** | **Verificada mediante prueba automatizada** | `AudioWorkletAndStandard.test.ts` verifica reutilización de referencias en `getLiveTelemetry()` (doble buffer A/B) y `0` buffers de fallback asignados cuando `AudioWorklet` está activo. |
| **Cero asignaciones de heap en bucle de muestra (`processStereo` / `processMono` / `Tascam244DspKernel`)** | **Verificada por inspección de implementación** | `UniversalProcessorCatalog.ts`, `UniversalRoutingEngine.ts` y `TapeCoreKernel.ts` preasignan buffers (`pdcScratch`, `scratchWet`, etc.); pendiente perfilado de asignaciones/GC con profiler V8. |
| **Rendimiento sostenido y latencia real en navegador** | **`PENDING` (benchmark en navegador)** | `UniversalProcessorLibrary.test.ts` mide `>10×` tiempo real en Node/Vitest, pero falta benchmark de CPU, GC/jitter y latencia round-trip en navegador Chromium real. |

---

## 5. Registro Oficial de Pendientes de Calibración (`PENDING` y `APPROXIMATION`)

Antes de declarar calibración de laboratorio o certificar nuevos chasis con fidelidad documental equivalente, los siguientes puntos constituyen la deuda técnica explícita heredada de `Spec 23`:

### 5.1 Parámetros `PENDING` (Sin dato de servicio o medición física)

| Parámetro / Archivo | Valor actual en runtime | Qué falta para cerrarlo |
| :--- | :--- | :--- |
| **`TASCAM_244_CONFIG.heads.effectiveGapMeters`** (`src/machines/tascam244/Tascam244Config.ts`) | `null` (el motor cae al prototipo `HEAD_CALIBRATION.prototypeEffectiveGapMeters = 3.2 µm`) | Confirmar longitud efectiva exacta de gap magnético $g$ del cabezal Permalloy del 244 (manual de servicio / medición directa de caída Wallace). |
| **`oscillatorFrequencyHz`** (`Tascam244Config.ts` y `Teac144Config.ts`) | `null` en ambas máquinas | Confirmar frecuencia exacta del oscilador de bias/borrado en esquemáticos/manuales de servicio de 144 y 244. |
| **`DBX_TYPE_II_CONFIG.measured244Curve`** (`src/dsp/noise-reduction/DbxTypeII.ts`) y `TASCAM_244_CONFIG.dbx.measuredCurveCalibration` | `null` (usa prototipo `45 Hz–9.5 kHz`, preénfasis `1.8 kHz / +9.5 dB`, `12 ms / 75 ms`) | Medición en banco físico del lazo DBX Type II del 244 (umbrales RMS, tracking en frecuencia y tiempos exactos de ataque/recuperación). |
| **`DOLBY_B_CONFIG.measured144Curve`** (`src/dsp/noise-reduction/DolbyB.ts`) y `TEAC_144_CONFIG.noiseReduction.measuredCurveCalibration` | `null` (usa banda deslizante `1.5–15.5 kHz`, `3.5 ms / 45 ms`) | Medición del punto de referencia Dolby Level y seguimiento de banda deslizante en unidad física TEAC 144. |
| **Perfil `maxell-xlii`** (`src/dsp/tape/TapeProfiles.ts`) | 10 parámetros heredados marcados `PENDING` (`sensitivityDb`, `optimalBias`, `mol`, `sol`, `thdDriveCoeff`, ruido, etc.) | Caracterización completa frente a cinta física Maxell XLII o consolidación definitiva como alias de compatibilidad. |
| **Integración y benchmark en `AudioWorkletGlobalScope` real** | Verificado en harness Node/Vitest | Prueba de integración y perfilado de GC/latencia en navegador Chromium real con `AudioContext` y dispositivo de audio físico. |
| **Banco físico `Studer A827 (2" 16T)` & `Studer A80 RC-2-1/2"` (`FG456` vs `FG9`)** | `REEL_TAPE_EVIDENCE_TABLE` (`src/dsp/effects/ReelTapeMachinesProcessor.ts`) | Mediciones directas de histéresis B-H y barridos en hardware NRG/Mastering con lotes reales de Quantegy 456 (variación histórica 12,7–14,0 µm) y GP9 permanecen `PENDING`. |

### 5.2 Aproximaciones Calibrables Clave (`APPROXIMATION`)

| Área | Archivo(s) | Qué representa hoy y cómo debe calibrarse |
| :--- | :--- | :--- |
| **7 formulaciones de cinta seleccionables** (`tdk-sa`, `maxell-udxl-ii`, `ampex-grand-master-ii`, `scotch-master-ii`, `sony-chf`, `tdk-d`, `maxell-ul-ur`) | `src/dsp/tape/TapeProfiles.ts` | Curvas iniciales diferenciadas de MOL @ 315 Hz, SOL @ 10 kHz, `optimalBias`, THD @ 0 VU, contorno HF y piso de ruido (incluyendo comportamiento Type I `120 µs` en deck fijo `70 µs`). Pendiente contraste espectral en banco con cintas reales. |
| **Etapa magnética por máquina** (`hfSplitterHz`, `playbackEqShelfDb`, `solDriveScale`, `noiseScale`, `hysteresisMemory`, `imModulationDepth`) | `Tascam244Config.ts`, `Teac144Config.ts`, `MagneticTapeStage.ts` | Parámetros calibrados por percepción y metas globales; requieren barridos reales de distorsión IM, retención de histéresis y respuesta a `+3 / +6 VU`. |
| **Cabezales y transporte del CATE 144** | `Teac144Config.ts` | `effectiveGapMeters` provisional (`2.2 µm`), `crosstalkFloorDb` (`65 dB`), `headBumpFreqHz/GainDb`, `wowFlutter` (`0.07 % RMS / 0.10 % peak`), `motorCount`, rampas mecánicas y `validationTargets` (`40 Hz–10 kHz`, THD `1.8 %`, SNR `61 dB`). Pendiente hoja de servicio/medición TEAC 144. |
| **Pisos de ruido y color armónico de preamps** | `Preamp144.ts`, `Preamp244.ts`, `Tascam244Config.ts`, `Teac144Config.ts` | `harmonicColor`, `electronicNoiseInternal` e `inputReferredNoiseInternal` fueron estimados matemáticamente a partir del S/N y THD globales del mezclador, no medidos de forma aislada en la etapa de entrada / `ACCESS SEND`. |
| **Dinámica mecánica compartida y geometría de cabezales** | `Tascam244Config.ts`, `HeadStage.ts`, `CassetteFormat.ts` | `capstanRampSeconds` (`0.18 s`), `shuttleMaxSpeedMultiplier` (`14×`), `headActuationSeconds` (`0.14 s`), `eraseToRecGapMeters` (`0.012 m`), espesor de cinta (`15 µm`) y radio de núcleo (`11 mm`). |
| **Detalle de vínculo `Master → AUX Out`** | `Tascam244Config.ts` / `TapeCoreKernel.ts` | Verificar en esquemático completo del 244 cualquier interacción residual entre bus Master/Monitor y salida `AUX` (marcado históricamente en `Spec 23`). |
| **Modelado electroacústico `CASE Reel Tape Machines`** (`A827`, `A80 RC-2-1/2"`, `FG456`, `FG9`) | `ReelTapeMachinesProcessor.ts` | Voicing de etapas Record/Repro, head bump/Q, pérdida por espaciado/espesor $\lambda = v/f$, histéresis Jiles-Atherton reducida, auto-borrado por bias (sin portadora ultrasónica de 150 kHz), `Bass Alignment` ±6 dB, densidad espectral de ruido y escala perceptiva Wow/Flutter 0–100% clasificados explícitamente como `APPROXIMATION`. |

---

## 6. Protocolo Oficial para Nuevas Funciones y Nuevas Máquinas (Post-v1.0)

Para mantener intacta la arquitectura de `C.A.S.E.` al incorporar futuras máquinas (p. ej. TASCAM 246, Fostex X-15/280, etc.) o nuevas funciones:

1. **Preservación obligatoria del aislamiento `PortastudioCase`**:
   - Ninguna máquina nueva podrá contaminar el `CaseMachineWorkspace`, los circuitos propios (`PRE`, `EQ`, NR, buses, modos) ni los estados de sesión/casete/transporte de `CATE 144` o `CATSAM 244`.
   - El catálogo universal de **52 procesadores ejecutables** (`51 DSP activos + 1 bypass`) permanece compartido e independiente del modelo activo, y los módulos `PRE`/`EQ` de cada máquina deben poder seguir intercambiándose por separado vía `HardwareModuleCatalog`.
2. **Checklist obligatorio para incorporar una nueva máquina**:
   - Crear `src/machines/<modelo>/<Modelo>Config.ts` y `<Modelo>Routing.ts` implementando `PortastudioHardwareConfig` al 100 %.
   - Clasificar cada parámetro con `param(valor, certainty, source, note?)` documentando fuente exacta en `source`, sin constantes sueltas dentro de `src/dsp/`.
   - Definir explícitamente `MachineBusDescriptor[]`, `MachineInsertionPointDescriptor[]`, formato de casete (`CassetteFormatSpec`) y reglas de grabación/binauralidad/velocidad.
   - Si la máquina introduce una topología nueva de preamp, EQ, reducción de ruido o velocidad de cinta (p. ej. `1⅞ ips`, EQ 3 bandas, Dolby C o dbx conmutable), implementarla como módulo desacoplado en `src/dsp/` e integrarla en `HardwareModuleCatalog.ts` y `Tascam244DspKernel`.
   - Registrarla en `MachineRegistry.ts` (o vía `PortastudioCase.registerFutureMachine`) respetando el orden cronológico en `formatChronologicalMachineMenuLabel`.
   - Añadir pruebas obligatorias de aislamiento en `CaseArchitecture.test.ts`, validación funcional en `MultiModelFunctionalValidation.test.ts` y pruebas de cambio de chasis en DOM.
3. **Protocolo para cerrar calibraciones `PENDING` / `APPROXIMATION`**:
   - Actualizar únicamente el perfil correspondiente (`Tascam244Config.ts`, `Teac144Config.ts`, `TapeProfiles.ts`, `DbxTypeII.ts`, `DolbyB.ts` o `HeadStage.ts`), elevando `certainty` a `'VERIFIED'` con su referencia documental en `source` y ajustando aserciones en `SonicFidelityCalibration.test.ts`, `PreampEqPhysicalReconstruction.test.ts` y `Teac144Dsp.test.ts` sin reescribir el motor DSP.
4. **Regla para nuevas funciones de estudio**:
   - Todo procesador creativo nuevo pertenece a `src/dsp/effects/` (cumpliendo cero asignaciones en `processStereo`/`processMono`, límite de DC y estado reiniciable vía `reset()`), nunca al circuito interno de un chasis histórico salvo que forme parte verificada del hardware original.
