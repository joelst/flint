import type { SidecarCommandName } from './ipc-contracts';

/**
 * Transport deadlines apply only to finite read-only control-plane queries.
 *
 * Long-running or effectful operations remain unbounded here: timing one out after dispatch
 * would not stop the native work, and the caller could not know whether it took effect.
 */
export const IPC_COMMAND_DEADLINES_MS: Record<SidecarCommandName, number | null> = {
  getStatus: 10_000,
  getEndpoint: 10_000,
  getAccessLog: 10_000,
  getHealthRing: 10_000,
  getCacheInventory: 30_000,
  // Automatic pool telemetry skips the catalog entirely until a queued `getModels()` read has
  // confirmed the snapshot. Afterwards it uses the gate's telemetry lane, which bypasses
  // accelerator registration but waits for an actively running local catalog mutation. It stays
  // bounded because `refreshModels` awaits it, so an unbounded stalled probe would leave an
  // otherwise successful catalog refresh pending forever.
  poolStatus: 20_000,
  // Provider discovery is ordered behind an active provider installation, which is intentionally
  // unbounded. Timing this query out would discard a valid late snapshot while setup continues.
  getEps: null,
  // WSL version discovery may use a 15-second subprocess timeout.
  wslStatus: 20_000,
  // These catalog readers can wait behind accelerator registration. That work may download
  // execution providers and is intentionally unbounded, so an outer query deadline would only
  // discard a valid late reply while the native work continues.
  listModels: null,
  getVisionModels: null,
  getSTTModels: null,
  inspectModelFolder: 30_000,
  getModelTemplate: 30_000,

  download: null,
  cancelDownload: null,
  deleteModel: null,
  importModelFolder: null,
  linkModelFolder: null,
  setModelTemplate: null,
  init: null,
  setLogLevel: null,
  startService: null,
  stopService: null,
  stopAndUnload: null,
  shutdownRuntime: null,
  load: null,
  unload: null,
  ensureAccelerators: null,
  setEvictionConfig: null,
  setModelPriorities: null,
  applyMemorySettings: null,
  setBenchmarkExclusive: null,
  wslEnableMirrored: null,
  wslShutdown: null,
  chatCompletion: null,
  transcribeAudio: null,
  embedTexts: null,
  rankCandidates: null,
  decide: null,
  cancelChatRequest: null,
};

export function deadlineForCommand(cmd: string): number | null {
  return (IPC_COMMAND_DEADLINES_MS as Record<string, number | null | undefined>)[cmd] ?? null;
}
