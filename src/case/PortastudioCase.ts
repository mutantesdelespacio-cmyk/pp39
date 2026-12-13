import { ImmutableSourceAsset, PROJECT_SAMPLE_RATE } from '../audio/AudioStandard';
import { CassetteState, createCassetteState, SparseTapeMedium } from '../cassette/Cassette';
import type { StoredCassetteBundle } from '../cassette/CassetteLibrary';
import { Machine, MachineId } from '../machines/Machine';
import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import {
  MachineRegistry,
  RegisteredMachineEntry,
  ResolvedMachineConfigResult,
  defaultMachineRegistry,
} from '../machines/MachineRegistry';
import {
  createInitialSessionForMachine,
  Tascam244Session,
  TransportSnapshot,
} from '../session/Session';

/**
 * Isolated per-machine workspace held inside the CASE container.
 * Ensures switching models or opening/closing sessions never leaks mixer,
 * tape, cassette, FX routing, or monitor settings between portastudio models.
 */
export interface CaseMachineWorkspace {
  machineId: MachineId;
  hardwareConfig: PortastudioHardwareConfig;
  machine: Machine;
  cassette: CassetteState;
  tape: SparseTapeMedium;
  secondaryCassette?: CassetteState;
  secondaryTape?: SparseTapeMedium;
  session: Tascam244Session;
  transportSnapshot: TransportSnapshot;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  availablePhysicalInputs: number;
  externalSourceMode: 'microphone' | 'test-synth';
  immutableSources: Map<string, ImmutableSourceAsset>;
}

/**
 * CASE — Main Portastudio Container Architecture.
 *
 * Responsibilities:
 * - Hosts registered portastudio modules (currently strictly TASCAM 244 & TEAC 144)
 *   using `MachineRegistry` without coupling CASE internals to model specifics.
 * - Maintains isolated `CaseMachineWorkspace` slots keyed by resolved `machineId`.
 * - Enforces clean state boundaries across model switches, cassette swaps, and
 *   unified project/session imports.
 */
export class PortastudioCase {
  private readonly registry: MachineRegistry;
  private readonly workspaces = new Map<MachineId, CaseMachineWorkspace>();
  private activeMachineId: MachineId;
  private permanentReferenceBundle: StoredCassetteBundle | null = null;

  constructor(initialMachineId?: MachineId, registry: MachineRegistry = defaultMachineRegistry) {
    this.registry = registry;
    const resolved = this.registry.resolveHardwareConfig(initialMachineId);
    this.activeMachineId = resolved.resolvedMachineId;
  }

  public getActiveMachineId(): MachineId {
    return this.activeMachineId;
  }

  public getPermanentReferenceBundle(): StoredCassetteBundle | null {
    return this.permanentReferenceBundle;
  }

  public setPermanentReferenceBundle(bundle: StoredCassetteBundle): void {
    this.permanentReferenceBundle = bundle;
  }

  public listAvailableMachines(): RegisteredMachineEntry[] {
    return this.registry.listDspImplemented();
  }

  public resolveMachine(machineId?: MachineId | null): ResolvedMachineConfigResult {
    return this.registry.resolveHardwareConfig(machineId);
  }

  public registerFutureMachine(hardwareConfig: PortastudioHardwareConfig): void {
    this.registry.registerHardwareConfig(hardwareConfig);
  }

  public hasWorkspace(machineId: MachineId): boolean {
    const resolvedId = this.registry.resolveHardwareConfig(machineId).resolvedMachineId;
    return this.workspaces.has(resolvedId);
  }

  public getWorkspace(machineId: MachineId): CaseMachineWorkspace | undefined {
    const resolvedId = this.registry.resolveHardwareConfig(machineId).resolvedMachineId;
    return this.workspaces.get(resolvedId);
  }

  public saveWorkspace(workspace: CaseMachineWorkspace): void {
    this.workspaces.set(workspace.machineId, {
      ...workspace,
      immutableSources: new Map(workspace.immutableSources),
    });
    this.activeMachineId = workspace.machineId;
  }

  public createBlankWorkspace(
    machineId?: MachineId | null,
    sampleRate: number = PROJECT_SAMPLE_RATE
  ): { workspace: CaseMachineWorkspace; resolved: ResolvedMachineConfigResult } {
    const resolved = this.registry.resolveHardwareConfig(machineId);
    const hw = resolved.hardwareConfig;
    const nowId = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const cassette = createCassetteState({
      id: `cas-${hw.identity.machineId}-${nowId}`,
      label: `SESIÓN · ${hw.identity.shortName}`,
      formulationId: hw.cassette.recommendedFormulations[0] ?? 'tdk-sa',
      lengthCode: hw.cassette.defaultLengthCode,
      hardwareConfig: hw,
    });

    const tape = new SparseTapeMedium(
      cassette.totalLengthMeters,
      hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      sampleRate,
      hw.controls.trackCount
    );

    const session = createInitialSessionForMachine({
      id: `sess-${hw.identity.machineId}-${nowId}`,
      cassetteId: cassette.id,
      machineId: hw.identity.machineId,
      sampleRate,
    });

    let secondaryCassette: CassetteState | undefined;
    let secondaryTape: SparseTapeMedium | undefined;
    if (hw.controls.hasSecondaryStereoDeck) {
      secondaryCassette = createCassetteState({
        id: `cas-sec-${hw.identity.machineId}-${nowId}`,
        label: `MASTER ESTÉREO · XA-5500`,
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      secondaryCassette = {
        ...secondaryCassette,
        format: 'conventional-stereo-cassette',
        durationMinutes: 30,
        totalLengthMeters: 85.725,
      };
      secondaryTape = new SparseTapeMedium(85.725, 0.047625, sampleRate, 2);
    }

    const workspace: CaseMachineWorkspace = {
      machineId: resolved.resolvedMachineId,
      hardwareConfig: hw,
      machine: resolved.machine,
      cassette,
      tape,
      ...(secondaryCassette && secondaryTape ? { secondaryCassette, secondaryTape } : {}),
      session,
      transportSnapshot: { ...session.transport },
      auxReturnGain: session.auxReturnGain ?? 0,
      auxLoopback: Boolean(session.auxLoopback),
      phonesLevel: session.phonesLevel ?? 0,
      availablePhysicalInputs: 2,
      externalSourceMode: 'microphone',
      immutableSources: new Map(),
    };

    this.workspaces.set(resolved.resolvedMachineId, workspace);
    this.activeMachineId = resolved.resolvedMachineId;
    return { workspace, resolved };
  }

  public activateMachine(
    targetMachineId: MachineId,
    options: { preserveExisting?: boolean; sampleRate?: number } = {}
  ): {
    workspace: CaseMachineWorkspace;
    resolved: ResolvedMachineConfigResult;
    restoredExisting: boolean;
  } {
    const resolved = this.registry.resolveHardwareConfig(targetMachineId);
    const preserve = options.preserveExisting !== false;
    const existing = preserve ? this.workspaces.get(resolved.resolvedMachineId) : undefined;

    if (existing) {
      this.activeMachineId = resolved.resolvedMachineId;
      return {
        workspace: existing,
        resolved,
        restoredExisting: true,
      };
    }

    const created = this.createBlankWorkspace(resolved.resolvedMachineId, options.sampleRate);
    return {
      workspace: created.workspace,
      resolved: created.resolved,
      restoredExisting: false,
    };
  }

  public clearWorkspace(machineId: MachineId): void {
    const resolvedId = this.registry.resolveHardwareConfig(machineId).resolvedMachineId;
    this.workspaces.delete(resolvedId);
  }
}
