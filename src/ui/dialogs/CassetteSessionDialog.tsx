import React, { useEffect, useRef, useState } from 'react';
import { CassetteState, TransferProvenanceRecord } from '../../cassette/Cassette';
import { CassetteLengthCode } from '../../cassette/CassetteFormat';
import { parsePortableCassettePackage, StoredCassetteBundle } from '../../cassette/CassetteLibrary';
import type {
  ExperimentalLabConfig,
  TapeCompatibilityAnalysis,
  TransferProcedureAvailability,
  TransferProcedureId,
} from '../../cassette/TapeCompatibility';
import type { PhysicalHeadCouplerSnapshot } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import {
  SELECTABLE_TAPE_FORMULATIONS,
  TAPE_PROFILES,
  TapeFormulationId,
} from '../../dsp/tape/TapeProfiles';
import type { Clarion5500SystemSessionExtension } from '../../machines/clarion5500/Clarion5500Types';
import type { MachineId, SignalArchitectureSpec } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { sanitizeCaseAutomationState } from '../../session/CaseAutomation';
import { Tascam244Session } from '../../session/Session';
import {
  deleteCassetteFromLibrary,
  deleteSessionFromDb,
  exportPortableSessionPackage,
  getCassetteFromLibrary,
  listLibraryCassettes,
  listMixdownVersionsFromDb,
  listSessionsFromDb,
  parsePortableSessionPackage,
  saveCassetteToLibrary,
  saveMixdownVersionToDb,
  saveSessionToDb,
} from '../../session/SessionPersistence';
import { CompatibilityLabPanel } from './CompatibilityLabPanel';

export type CassetteSessionDialogTab = 'cassettes' | 'sessions' | 'compat-lab';

interface CassetteSessionDialogProps {
  open: boolean;
  initialTab?: CassetteSessionDialogTab;
  currentSession: Tascam244Session;
  currentCassette: CassetteState;
  currentSecondaryCassette?: CassetteState | null;
  hardwareConfig?: PortastudioHardwareConfig;
  signalArchitecture?: SignalArchitectureSpec;
  compatibility?: TapeCompatibilityAnalysis;
  transferAvailability?: readonly TransferProcedureAvailability[];
  experimentalLabConfig?: ExperimentalLabConfig;
  headCouplerSnapshot?: PhysicalHeadCouplerSnapshot | null;
  getCurrentCassetteBundle: () => StoredCassetteBundle;
  getCurrentSecondaryCassetteBundle?: () => StoredCassetteBundle | undefined;
  getCanonicalPermanentReferenceBundle?: () => StoredCassetteBundle;
  exportCurrentCassetteJson: () => string;
  onClose: () => void;
  onInsertNewBlankCassette: (params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }) => void;
  onInsertCassetteBundle: (bundle: StoredCassetteBundle) => { ok: boolean; error?: string };
  onSetCassetteWriteProtected?: (protectedFlag: boolean) => { ok: boolean; error?: string };
  onSetSecondaryCassetteWriteProtected?: (protectedFlag: boolean) => { ok: boolean; error?: string };
  onLoadFullSession: (
    session: Tascam244Session,
    bundle?: StoredCassetteBundle,
    secondaryBundle?: StoredCassetteBundle
  ) => void;
  onResetToDemo: () => void;
  onRecallPermanentReference?: (sourceMachineId?: MachineId) => {
    ok: boolean;
    error?: string;
    compatibility?: TapeCompatibilityAnalysis;
  };
  onDuplicatePermanentReference?: (newLabel?: string) => {
    ok: boolean;
    error?: string;
  };
  onExecuteTransfer?: (
    procedure: TransferProcedureId,
    options?: {
      targetMachineId?: MachineId;
      label?: string;
      mountResult?: boolean;
    }
  ) => {
    ok: boolean;
    error?: string;
    provenance?: TransferProvenanceRecord;
  };
  onUpdateExperimentalLab?: (patch: Partial<ExperimentalLabConfig>) => void;
  onAnalyzeExternalBundle?: (bundle: StoredCassetteBundle) => TapeCompatibilityAnalysis;
  onDuplicateSession?: (title?: string) => Promise<Tascam244Session>;
}

export const CassetteSessionDialog: React.FC<CassetteSessionDialogProps> = ({
  open,
  initialTab = 'cassettes',
  currentSession,
  currentCassette,
  currentSecondaryCassette = null,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  signalArchitecture,
  compatibility,
  transferAvailability = [],
  experimentalLabConfig,
  headCouplerSnapshot = null,
  getCurrentCassetteBundle,
  getCurrentSecondaryCassetteBundle,
  getCanonicalPermanentReferenceBundle,
  exportCurrentCassetteJson,
  onClose,
  onInsertNewBlankCassette,
  onInsertCassetteBundle,
  onSetCassetteWriteProtected,
  onSetSecondaryCassetteWriteProtected,
  onLoadFullSession,
  onResetToDemo,
  onRecallPermanentReference,
  onDuplicatePermanentReference,
  onExecuteTransfer,
  onUpdateExperimentalLab,
  onAnalyzeExternalBundle,
  onDuplicateSession,
}) => {
  const [tab, setTab] = useState<CassetteSessionDialogTab>(initialTab);
  const [cassettes, setCassettes] = useState<StoredCassetteBundle[]>([]);
  const [sessions, setSessions] = useState<Tascam244Session[]>([]);
  const [newLabel, setNewLabel] = useState('Cinta Nueva');
  const [newFormulation, setNewFormulation] = useState<TapeFormulationId>('tdk-sa');
  const [newLength, setNewLength] = useState<CassetteLengthCode>('C-60');
  const [sessionTitle, setSessionTitle] = useState(currentSession.productionMetadata.title);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const cassetteImportRef = useRef<HTMLInputElement>(null);
  const sessionImportRef = useRef<HTMLInputElement>(null);

  const refreshLists = async () => {
    if (typeof indexedDB === 'undefined') return;
    try {
      let [casList, sessList, existingRef] = await Promise.all([
        listLibraryCassettes(),
        listSessionsFromDb(),
        getCassetteFromLibrary('cas-ref-permanent-1982-tascam-246'),
      ]);
      if (
        getCanonicalPermanentReferenceBundle &&
        !existingRef &&
        !casList.some((c) => c.state.isPermanentReference && c.state.originMachineId === 'tascam-246')
      ) {
        const canonical = getCanonicalPermanentReferenceBundle();
        await saveCassetteToLibrary(canonical);
        casList = await listLibraryCassettes();
      }
      setCassettes(casList);
      setSessions(sessList);
    } catch {
      // ignore IndexedDB unavailability in private/sandbox contexts
    }
  };

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setSessionTitle(currentSession.productionMetadata.title);
    void refreshLists();
  }, [open, initialTab, currentSession.productionMetadata.title]);

  if (!open) return null;

  const triggerDownload = (filename: string, json: string) => {
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSaveCurrentCassette = async () => {
    const bundle = getCurrentCassetteBundle();
    await saveCassetteToLibrary(bundle);
    await refreshLists();
    setStatusMsg(`Cassette "${bundle.state.shellState.label}" guardado en la biblioteca local.`);
  };

  const handleSaveCurrentSession = async () => {
    const bundle = getCurrentCassetteBundle();
    await saveCassetteToLibrary(bundle);
    const secondaryBundle = hardwareConfig.controls.hasSecondaryStereoDeck
      ? getCurrentSecondaryCassetteBundle?.()
      : undefined;
    if (secondaryBundle) {
      await saveCassetteToLibrary(secondaryBundle);
    }
    const existingClarionExt = currentSession.machineExtensions?.['clarion-5500'] as
      | Clarion5500SystemSessionExtension
      | undefined;
    const copy: Tascam244Session = {
      ...currentSession,
      machineExtensions:
        secondaryBundle && existingClarionExt
          ? {
              ...currentSession.machineExtensions,
              'clarion-5500': {
                ...existingClarionExt,
                secondaryCassetteId: secondaryBundle.state.id,
              },
            }
          : currentSession.machineExtensions,
      productionMetadata: {
        ...currentSession.productionMetadata,
        title: sessionTitle.trim() || `Sesión ${hardwareConfig.identity.shortName}`,
      },
    };
    await saveSessionToDb(copy);
    await refreshLists();
    setStatusMsg(
      secondaryBundle
        ? `Sesión "${copy.productionMetadata.title}" guardada junto a los cassettes de XD-5500 y XA-5500.`
        : `Sesión "${copy.productionMetadata.title}" guardada junto a su cassette.`
    );
  };

  const handleDuplicateSession = async () => {
    if (!onDuplicateSession) return;
    const base = sessionTitle.trim() || currentSession.productionMetadata.title || 'Sesión';
    const dupTitle = `${base} (Mezcla alt.)`;
    const dup = await onDuplicateSession(dupTitle);
    setSessionTitle(dup.productionMetadata.title);
    await refreshLists();
    setStatusMsg(
      `Sesión alternativa "${dup.productionMetadata.title}" creada conservando intacto el cassette "${currentCassette.shellState.label}".`
    );
  };

  const handleLoadSession = async (sess: Tascam244Session) => {
    const targetMachineId = resolveMachineHardwareConfig(sess.machineId).resolvedMachineId;
    if (targetMachineId !== hardwareConfig.identity.machineId) {
      const targetName = resolveMachineHardwareConfig(targetMachineId).hardwareConfig.identity.shortName;
      setStatusMsg(
        `Esta sesión pertenece a ${targetName}. Usá "Cambiar portaestudio" en la barra superior para cambiar a ese modelo.`
      );
      return;
    }
    const matching =
      cassettes.find((c) => c.state.id === sess.cassetteId) ??
      ((await getCassetteFromLibrary(sess.cassetteId).catch(() => null)) ?? undefined);
    const secondaryId = (
      sess.machineExtensions?.['clarion-5500'] as Clarion5500SystemSessionExtension | undefined
    )?.secondaryCassetteId;
    const matchingSecondary = secondaryId
      ? cassettes.find((c) => c.state.id === secondaryId) ??
        ((await getCassetteFromLibrary(secondaryId).catch(() => null)) ?? undefined)
      : undefined;
    onLoadFullSession(sess, matching, matchingSecondary);
    setStatusMsg(`Sesión "${sess.productionMetadata.title}" cargada.`);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cas-sess-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-3xl p-5 max-h-[90vh] overflow-y-auto"
      >
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex items-center justify-between pb-3 border-b"
        >
          <h2 id="cas-sess-title" className="text-base font-display font-bold">
            Cassettes, Compatibilidad y Sesiones
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
          >
            Cerrar
          </button>
        </div>

        {/* Independent Tabs */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div className="case-well flex flex-wrap items-center gap-1 p-1">
            <button
              type="button"
              onClick={() => setTab('cassettes')}
              style={
                tab === 'cassettes'
                  ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                  : { color: 'var(--case-well-muted)' }
              }
              className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
            >
              Biblioteca de Cassettes
            </button>
            <button
              type="button"
              onClick={() => setTab('sessions')}
              style={
                tab === 'sessions'
                  ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                  : { color: 'var(--case-well-muted)' }
              }
              className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
            >
              Sesiones de Producción
            </button>
            {compatibility && signalArchitecture && experimentalLabConfig && (
              <button
                type="button"
                data-testid="tab-compat-lab"
                onClick={() => setTab('compat-lab')}
                style={
                  tab === 'compat-lab'
                    ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                    : { color: 'var(--case-well-muted)' }
                }
                className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer whitespace-nowrap"
              >
                Compatibilidad y Lab
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              onResetToDemo();
              setStatusMsg('Cassette Demo 1982 (TDK SA C-60) cargado.');
            }}
            className="case-drawn-btn px-3 py-1.5 text-xs font-mono font-semibold cursor-pointer"
          >
            Restaurar Demo 1982
          </button>
        </div>

        {tab === 'compat-lab' &&
        compatibility &&
        signalArchitecture &&
        experimentalLabConfig &&
        onRecallPermanentReference &&
        onDuplicatePermanentReference &&
        onExecuteTransfer &&
        onUpdateExperimentalLab ? (
          <CompatibilityLabPanel
            hardwareConfig={hardwareConfig}
            currentCassette={currentCassette}
            signalArchitecture={signalArchitecture}
            compatibility={compatibility}
            transferAvailability={transferAvailability}
            experimentalLabConfig={experimentalLabConfig}
            headCouplerSnapshot={headCouplerSnapshot}
            onRecallPermanentReference={onRecallPermanentReference}
            onDuplicatePermanentReference={onDuplicatePermanentReference}
            onExecuteTransfer={onExecuteTransfer}
            onUpdateExperimentalLab={onUpdateExperimentalLab}
            onAnalyzeExternalBundle={onAnalyzeExternalBundle}
            onStatusMessage={setStatusMsg}
          />
        ) : tab === 'cassettes' ? (
          <div className="mt-4 flex flex-col gap-4">
            {/* Permanent Reference Quick Strip */}
            {(onRecallPermanentReference || onDuplicatePermanentReference) && (
              <div
                style={{
                  borderColor: currentCassette.isPermanentReference
                    ? 'var(--case-accent-2)'
                    : 'var(--case-border-muted)',
                }}
                className="case-panel p-3 border flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <div className="text-xs font-display font-bold">
                    {currentCassette.isPermanentReference
                      ? 'Referencia Permanente (~20 s) Activa — Protegida contra escritura'
                      : 'Referencia Multitrack Permanente (~20 s)'}
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px]">
                    {currentCassette.isPermanentReference
                      ? 'La cinta maestra original no se puede borrar ni regrabar. Duplicala para editar.'
                      : 'Montá la grabación de referencia maestra para comparar máquinas y mezclar sin riesgo.'}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {onRecallPermanentReference && (
                    <button
                      type="button"
                      data-testid="quick-recall-permanent-ref-btn"
                      onClick={() => {
                        const res = onRecallPermanentReference();
                        setStatusMsg(
                          res.ok
                            ? 'Referencia permanente (~20 s) montada en modo solo lectura.'
                            : res.error ?? 'Error al montar referencia.'
                        );
                      }}
                      className="case-drawn-btn px-2.5 py-1 text-xs font-mono font-semibold cursor-pointer"
                    >
                      Montar Referencia
                    </button>
                  )}
                  {currentCassette.isPermanentReference && onDuplicatePermanentReference && (
                    <button
                      type="button"
                      data-testid="quick-duplicate-permanent-ref-btn"
                      onClick={() => {
                        const res = onDuplicatePermanentReference();
                        setStatusMsg(
                          res.ok
                            ? 'Copia editable creada en bandeja.'
                            : res.error ?? 'Error al duplicar referencia.'
                        );
                      }}
                      className="case-drawn-btn-accent px-2.5 py-1 text-xs font-mono font-bold cursor-pointer"
                    >
                      Duplicar como Copia Editable
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Active Cassette Actions */}
            <div className="case-panel p-3 flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold flex flex-wrap items-center gap-2">
                    <span>En bandeja: {currentCassette.shellState.label}</span>
                    {(currentCassette.shellState.writeProtected || currentCassette.isPermanentReference) && (
                      <span
                        data-testid="primary-write-protected-badge"
                        style={{ color: 'var(--case-warn)', borderColor: 'var(--case-border-muted)' }}
                        className="px-1.5 py-0.5 text-[10px] font-mono border rounded-[2px]"
                      >
                        Sólo lectura
                      </span>
                    )}
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="text-[11px] font-mono">
                    {TAPE_PROFILES[currentCassette.formulationId]?.shortName ?? currentCassette.formulationId.toUpperCase()} (Type {TAPE_PROFILES[currentCassette.formulationId]?.tapeType ?? 'II'}) · {currentCassette.lengthCode} · {hardwareConfig.identity.shortName} ({hardwareConfig.controls.channelCount} ch · {hardwareConfig.controls.trackCount} pistas)
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {onSetCassetteWriteProtected && !currentCassette.isPermanentReference && (
                    <button
                      type="button"
                      data-testid="toggle-primary-write-protect-btn"
                      onClick={() => {
                        const next = !Boolean(currentCassette.shellState.writeProtected);
                        const res = onSetCassetteWriteProtected(next);
                        setStatusMsg(
                          res.ok
                            ? next
                              ? 'Lengüeta de protección activada: cinta en modo sólo lectura.'
                              : 'Lengüeta restaurada: cinta habilitada para grabación.'
                            : res.error ?? 'No se pudo cambiar protección.'
                        );
                      }}
                      className="case-drawn-btn px-2.5 py-1.5 text-xs font-mono cursor-pointer"
                    >
                      {currentCassette.shellState.writeProtected ? 'Habilitar Grabación' : 'Proteger Lengüeta'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSaveCurrentCassette}
                    style={{
                      backgroundColor: 'var(--case-ok)',
                      color: 'var(--case-ok-ink)',
                      borderColor: 'var(--case-border)',
                    }}
                    className="px-3 py-1.5 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
                  >
                    Guardar en Biblioteca
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      triggerDownload(
                        `${currentCassette.id}.t244-cassette.json`,
                        exportCurrentCassetteJson()
                      )
                    }
                    className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                  >
                    Exportar .json
                  </button>
                  <input
                    ref={cassetteImportRef}
                    type="file"
                    accept=".json"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      try {
                        const bundle = parsePortableCassettePackage(await file.text());
                        const res = onInsertCassetteBundle(bundle);
                        setStatusMsg(
                          res.ok
                            ? `Cassette "${bundle.state.shellState.label}" insertado.`
                            : res.error ?? 'Formato incompatible.'
                        );
                      } catch (err) {
                        setStatusMsg(err instanceof Error ? err.message : 'Error al importar cassette.');
                      }
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => cassetteImportRef.current?.click()}
                    className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                  >
                    Importar .json
                  </button>
                </div>
              </div>
              {currentSecondaryCassette && (
                <div
                  data-testid="secondary-cassette-status-row"
                  style={{ borderColor: 'var(--case-border-muted)' }}
                  className="pt-2 border-t flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono"
                >
                  <div>
                    <span className="font-semibold">Deck Estéreo XA-5500 (medio independiente): </span>
                    <span>{currentSecondaryCassette.shellState.label}</span>
                    <span style={{ color: 'var(--case-ink-muted)' }}>
                      {' '}· {TAPE_PROFILES[currentSecondaryCassette.formulationId]?.shortName ?? currentSecondaryCassette.formulationId.toUpperCase()} · {currentSecondaryCassette.lengthCode}
                    </span>
                    {currentSecondaryCassette.shellState.writeProtected && (
                      <span
                        style={{ color: 'var(--case-warn)', borderColor: 'var(--case-border-muted)' }}
                        className="ml-2 px-1.5 py-0.5 text-[10px] border rounded-[2px]"
                      >
                        Sólo lectura
                      </span>
                    )}
                  </div>
                  {onSetSecondaryCassetteWriteProtected && !currentSecondaryCassette.isPermanentReference && (
                    <button
                      type="button"
                      data-testid="toggle-secondary-write-protect-btn"
                      onClick={() => {
                        const next = !Boolean(currentSecondaryCassette.shellState.writeProtected);
                        const res = onSetSecondaryCassetteWriteProtected(next);
                        setStatusMsg(
                          res.ok
                            ? next
                              ? 'Deck XA-5500 protegido contra escritura.'
                              : 'Deck XA-5500 habilitado para grabación.'
                            : res.error ?? 'No se pudo cambiar protección del deck XA-5500.'
                        );
                      }}
                      className="case-drawn-btn px-2 py-1 text-[11px] font-mono cursor-pointer"
                    >
                      {currentSecondaryCassette.shellState.writeProtected ? 'Habilitar Deck XA' : 'Proteger Deck XA'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Insert Blank Cassette */}
            <div className="case-panel p-3">
              <div className="text-xs font-display font-bold mb-2">
                Insertar Cassette Virgen (Type II / Type I)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="sm:col-span-2 text-[11px] font-mono"
                >
                  Etiqueta
                  <input
                    type="text"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    className="case-input mt-1 w-full px-2 py-1.5 text-xs"
                  />
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Formulación
                  <select
                    data-testid="new-cassette-formulation-select"
                    value={newFormulation}
                    onChange={(e) => setNewFormulation(e.target.value as TapeFormulationId)}
                    className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                  >
                    <optgroup label="Type II High Bias (70 µs)">
                      {SELECTABLE_TAPE_FORMULATIONS.filter(
                        (id) => TAPE_PROFILES[id].tapeType === 'II'
                      ).map((id) => (
                        <option key={id} value={id}>
                          {TAPE_PROFILES[id].shortName} (70 µs)
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="Type I Normal Bias (120 µs)">
                      {SELECTABLE_TAPE_FORMULATIONS.filter(
                        (id) => TAPE_PROFILES[id].tapeType === 'I'
                      ).map((id) => (
                        <option key={id} value={id}>
                          {TAPE_PROFILES[id].shortName} (120 µs)
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Duración
                  <select
                    value={newLength}
                    onChange={(e) => setNewLength(e.target.value as CassetteLengthCode)}
                    className="case-select mt-1 w-full px-2 py-1.5 text-xs"
                  >
                    {hardwareConfig.controls.hasDualTapeSpeed ? (
                      <>
                        <option value="C-60">C-60 (30m @ 1⅞ / 15m @ 3¾)</option>
                        <option value="C-90">C-90 (45m @ 1⅞ / 22.5m @ 3¾)</option>
                      </>
                    ) : Math.abs(hardwareConfig.tapeSpeed.nominalSpeedIps - 1.875) < 0.05 ? (
                      <>
                        <option value="C-60">C-60 (30 min @ 1⅞ ips)</option>
                        <option value="C-90">C-90 (45 min @ 1⅞ ips)</option>
                      </>
                    ) : (
                      <>
                        <option value="C-60">C-60 (15 min @ 3¾ ips)</option>
                        <option value="C-90">C-90 (22.5 min @ 3¾ ips)</option>
                      </>
                    )}
                  </select>
                </label>
              </div>
              <button
                type="button"
                onClick={() => {
                  onInsertNewBlankCassette({
                    label: newLabel.trim() || 'Cinta Virgen CrO₂',
                    formulationId: newFormulation,
                    lengthCode: newLength,
                  });
                  setStatusMsg(`Cassette virgen "${newLabel}" insertado.`);
                }}
                className="case-drawn-btn-accent mt-2.5 px-3 py-1.5 text-xs font-bold cursor-pointer"
              >
                Insertar Cassette Virgen
              </button>
            </div>

            {/* Saved Cassettes List */}
            <div>
              <div className="text-xs font-display font-bold mb-2">
                Cassettes Guardados ({cassettes.length})
              </div>
              {cassettes.length === 0 ? (
                <p style={{ color: 'var(--case-ink-muted)' }} className="text-xs">
                  No hay cassettes guardados en IndexedDB aún.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {cassettes.map((c) => (
                    <div
                      key={c.state.id}
                      className="case-panel p-2.5 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-semibold">{c.state.shellState.label}</div>
                        <div
                          style={{ color: 'var(--case-ink-muted)' }}
                          className="text-[11px] font-mono tabular-nums"
                        >
                          {c.state.formulationId.toUpperCase()} · {c.state.lengthCode} · {c.chunks.length} bloques de cinta
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const res = onInsertCassetteBundle(c);
                            setStatusMsg(res.ok ? `Cassette "${c.state.shellState.label}" insertado.` : res.error ?? 'Error');
                          }}
                          className="case-drawn-btn-accent px-2.5 py-1 text-xs font-mono font-bold cursor-pointer"
                        >
                          Insertar
                        </button>
                        {c.state.isPermanentReference ? (
                          <span
                            style={{ color: 'var(--case-ink-muted)' }}
                            className="px-2 py-1 text-[10px] font-mono"
                          >
                            Protegida
                          </span>
                        ) : (
                          <>
                            {c.state.shellState.writeProtected && (
                              <span
                                style={{ color: 'var(--case-warn)' }}
                                className="px-2 py-1 text-[10px] font-mono"
                              >
                                Sólo lectura
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteCassetteFromLibrary(c.state.id);
                                await refreshLists();
                              }}
                              style={{ color: 'var(--case-danger)' }}
                              className="case-drawn-btn px-2 py-1 text-xs font-mono cursor-pointer"
                            >
                              Borrar
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            <div className="case-panel p-3 flex flex-wrap items-end justify-between gap-2">
              <label
                style={{ color: 'var(--case-ink-muted)' }}
                className="flex-1 min-w-[200px] text-[11px] font-mono"
              >
                Nombre de la sesión
                <input
                  type="text"
                  value={sessionTitle}
                  onChange={(e) => setSessionTitle(e.target.value)}
                  className="case-input mt-1 w-full px-2.5 py-1.5 text-xs"
                />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSaveCurrentSession}
                  style={{
                    backgroundColor: 'var(--case-ok)',
                    color: 'var(--case-ok-ink)',
                    borderColor: 'var(--case-border)',
                  }}
                  className="px-3 py-1.5 text-xs font-bold border-[1.5px] rounded-[3px] cursor-pointer"
                >
                  Guardar Sesión
                </button>
                {onDuplicateSession && (
                  <button
                    type="button"
                    data-testid="duplicate-session-alt-mix-btn"
                    onClick={handleDuplicateSession}
                    className="case-drawn-btn-accent px-3 py-1.5 text-xs font-mono font-bold cursor-pointer"
                    title="Crea una nueva mezcla (consola + ruteo + automatización) compartiendo exactamente la misma cinta física"
                  >
                    Duplicar Sesión (Mezcla Alt.)
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    const versions = await listMixdownVersionsFromDb({
                      sessionId: currentSession.id,
                      cassetteId: currentCassette.id,
                    }).catch(() => []);
                    triggerDownload(
                      `${currentSession.id}.t244-session.json`,
                      exportPortableSessionPackage(
                        currentSession,
                        getCurrentCassetteBundle(),
                        getCurrentSecondaryCassetteBundle?.(),
                        versions
                      )
                    );
                    setStatusMsg(
                      versions.length > 0
                        ? `Sesión exportada con ${versions.length} versión(es) de mixdown asociadas.`
                        : 'Sesión exportada.'
                    );
                  }}
                  className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                >
                  Exportar Sesión .json
                </button>
                <input
                  ref={sessionImportRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const pkg = parsePortableSessionPackage(await file.text());
                      const targetMachineId = resolveMachineHardwareConfig(pkg.session.machineId).resolvedMachineId;
                      if (targetMachineId !== hardwareConfig.identity.machineId) {
                        const targetName =
                          resolveMachineHardwareConfig(targetMachineId).hardwareConfig.identity.shortName;
                        setStatusMsg(
                          `La sesión importada pertenece a ${targetName}. Usá "Cambiar portaestudio" en la barra superior para cambiar a ese modelo.`
                        );
                      } else {
                        if (pkg.mixdownVersions && pkg.mixdownVersions.length > 0) {
                          for (const ver of pkg.mixdownVersions) {
                            await saveMixdownVersionToDb(ver).catch(() => {});
                          }
                        }
                        onLoadFullSession(pkg.session, pkg.cassette, pkg.secondaryCassette);
                        setStatusMsg(
                          pkg.mixdownVersions && pkg.mixdownVersions.length > 0
                            ? `Sesión "${pkg.session.productionMetadata.title}" importada con ${pkg.mixdownVersions.length} versión(es) de mixdown.`
                            : `Sesión "${pkg.session.productionMetadata.title}" importada.`
                        );
                      }
                    } catch (err) {
                      setStatusMsg(err instanceof Error ? err.message : 'Error al importar sesión.');
                    }
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => sessionImportRef.current?.click()}
                  className="case-drawn-btn px-3 py-1.5 text-xs font-mono cursor-pointer"
                >
                  Importar Sesión
                </button>
              </div>
            </div>

            {/* 4-Layer C.A.S.E. Storage Separation Overview */}
            <div
              data-testid="session-storage-layers-card"
              className="case-panel p-3 flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-display font-bold">
                  Separación de Capas C.A.S.E. (Audio de Cinta No Destructivo)
                </span>
                <span style={{ color: 'var(--case-ink-muted)' }} className="text-[10px] font-mono">
                  4 capas independientes
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[10.5px] font-mono">
                <div className="case-panel-soft p-2">
                  <div className="font-bold">1. Tape Data (Cinta)</div>
                  <div style={{ color: 'var(--case-ink-muted)' }} className="truncate">
                    {currentCassette.shellState.label} · {currentCassette.lengthCode}
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    {currentSession.tracks.reduce((acc, t) => acc + t.recordings.length, 0)} tomas físicas (intactas)
                  </div>
                </div>
                <div className="case-panel-soft p-2">
                  <div className="font-bold">2. Machine State (Consola)</div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    {hardwareConfig.identity.shortName} · {hardwareConfig.controls.channelCount} ch
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    {currentSession.universalRouting?.processorSlots.length ?? 0} ranuras FX / ruteo
                  </div>
                </div>
                <div className="case-panel-soft p-2">
                  <div className="font-bold">3. Mix Automation</div>
                  {(() => {
                    const activeAuto = sanitizeCaseAutomationState(currentSession.automation);
                    return (
                      <>
                        <div style={{ color: 'var(--case-ink-muted)' }}>
                          {activeAuto.enabled
                            ? `ACTIVA (${activeAuto.globalMode.toUpperCase()})`
                            : 'INACTIVA'}
                        </div>
                        <div style={{ color: 'var(--case-ink-muted)' }}>
                          {activeAuto.lanes.length} pistas ·{' '}
                          {activeAuto.lanes.reduce((acc, l) => acc + l.points.length, 0)} puntos
                        </div>
                      </>
                    );
                  })()}
                </div>
                <div className="case-panel-soft p-2">
                  <div className="font-bold">4. Mixdown Output</div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    Paridad vivo &amp; offline WAV
                  </div>
                  <div style={{ color: 'var(--case-ink-muted)' }}>
                    {currentSession.sampleRate} Hz · Master independiente
                  </div>
                </div>
              </div>
            </div>

            <div>
              <div className="text-xs font-display font-bold mb-2">
                Sesiones Guardadas ({sessions.length})
              </div>
              {sessions.length === 0 ? (
                <p style={{ color: 'var(--case-ink-muted)' }} className="text-xs">
                  No hay sesiones guardadas todavía.
                </p>
              ) : (
                <div className="flex flex-col gap-2">
                  {sessions.map((s) => (
                    <div
                      key={s.id}
                      className="case-panel p-2.5 flex items-center justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-semibold">{s.productionMetadata.title}</div>
                        <div
                          style={{ color: 'var(--case-ink-muted)' }}
                          className="text-[11px] font-mono tabular-nums"
                        >
                          {resolveMachineHardwareConfig(s.machineId).hardwareConfig.identity.shortName} · Modo {s.recordingMode.toUpperCase()} · {sanitizeCaseAutomationState(s.automation).lanes.length} auto · {s.history.length} ops
                          {s.universalRouting
                            ? ` · Ruteo: ${s.universalRouting.buses.length} buses, ${s.universalRouting.returns.length} rtn, ${s.universalRouting.processorSlots.length} FX`
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleLoadSession(s)}
                          className="case-drawn-btn-accent px-2.5 py-1 text-xs font-mono font-bold cursor-pointer"
                        >
                          Cargar
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteSessionFromDb(s.id);
                            await refreshLists();
                          }}
                          style={{ color: 'var(--case-danger)' }}
                          className="case-drawn-btn px-2 py-1 text-xs font-mono cursor-pointer"
                        >
                          Borrar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {statusMsg && (
          <p
            style={{ color: 'var(--case-accent)' }}
            className="case-panel mt-4 text-xs font-mono px-3 py-2"
          >
            {statusMsg}
          </p>
        )}
      </div>
    </div>
  );
};
