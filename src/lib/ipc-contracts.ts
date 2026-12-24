export type LaneName = 'chat' | 'audio';

export interface ChatToolDefinition {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface ChatTextContentPart {
  type: 'text';
  text: string;
}

export interface ChatImageContentPart {
  type: 'image_url';
  image_url: {
    url: string;
    detail?: 'auto' | 'low' | 'high';
  };
}

export type ChatContent = string | Array<ChatTextContentPart | ChatImageContentPart>;

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export type ChatAssistantMessage = {
  role: 'assistant';
  name?: string;
} & (
  | { content: ChatContent; tool_calls?: ChatToolCall[] }
  | { content?: null; tool_calls: ChatToolCall[] }
);

export type ChatRequestMessage =
  | { role: 'system'; content: ChatContent; name?: string }
  | { role: 'user'; content: ChatContent; name?: string }
  | ChatAssistantMessage
  | { role: 'tool'; content: ChatContent; tool_call_id: string; name?: string };

export type ChatToolChoice =
  | 'none'
  | 'auto'
  | 'required'
  | { type: 'function'; function: { name: string } };

export type ChatResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | {
      type: 'json_schema';
      json_schema: {
        name: string;
        description?: string;
        schema: Record<string, unknown>;
        strict?: boolean;
      };
    };

/** Version of the JSON-lines transport handshake shared with the sidecar. */
export const SIDECAR_PROTOCOL_VERSION = 1;

export type SidecarCommand =
  | { cmd: 'init'; appName: string; logLevel: string; useSharedHost?: boolean }
  | { cmd: 'setLogLevel'; level: string }
  | { cmd: 'startService'; port: number; alias?: string; preferredEp?: string; bindAddress?: string; gateway?: boolean; deferCatalogRead?: boolean }
  | { cmd: 'stopService' }
  | { cmd: 'stopAndUnload'; drainTimeoutMs?: number }
  | { cmd: 'shutdownRuntime'; drainTimeoutMs?: number }
  | { cmd: 'getStatus' }
  | { cmd: 'listModels' }
  | { cmd: 'download'; alias: string; variantId?: string }
  | { cmd: 'cancelDownload'; requestId: number }
  | { cmd: 'load'; alias: string; lane?: LaneName; variantId?: string }
  | { cmd: 'unload'; alias: string; lane?: LaneName; ifIdle?: boolean }
  | { cmd: 'deleteModel'; alias: string; variantId?: string }
  | { cmd: 'getEndpoint' }
  | {
      cmd: 'chatCompletion';
      model: string;
      messages: ChatRequestMessage[];
      maxTokens?: number;
      temperature?: number;
      preferredEp?: string;
      stream?: boolean;
      tools?: ChatToolDefinition[];
      toolChoice?: ChatToolChoice;
      responseFormat?: ChatResponseFormat;
      topP?: number;
      topK?: number;
      frequencyPenalty?: number;
      presencePenalty?: number;
      randomSeed?: number;
    }
  | { cmd: 'cancelChatRequest'; requestId: number }
  | { cmd: 'transcribeAudio'; audioBase64: string; mimeType: string; fileName: string; model: string; language: string; temperature?: number; preferredEp?: string }
  | { cmd: 'embedTexts'; model: string; inputs: string[] }
  | { cmd: 'rankCandidates'; model: string; variantId?: string; answers: string[]; question?: string; context?: unknown; temperature?: number }
  | { cmd: 'decide'; model: string; variantId?: string; questions: Record<string, unknown>; state?: unknown; temperature?: number }
  | { cmd: 'getEps' }
  | { cmd: 'ensureAccelerators'; rebuildBroken?: boolean }
  | { cmd: 'getVisionModels' }
  | { cmd: 'getSTTModels' }
  | { cmd: 'poolStatus' }
  | { cmd: 'getAccessLog' }
  | { cmd: 'getHealthRing' }
  | { cmd: 'getCacheInventory' }
  | { cmd: 'inspectModelFolder'; folderPath: string }
  | { cmd: 'importModelFolder'; folderPath: string; name: string; publisher?: string; version?: number; promptTemplate?: PromptTemplate }
  | { cmd: 'linkModelFolder'; folderPath: string; name: string; publisher?: string }
  | { cmd: 'getModelTemplate'; name: string }
  | { cmd: 'setModelTemplate'; name: string; promptTemplate: PromptTemplate }
  | { cmd: 'setEvictionConfig'; idleUnloadEnabled?: boolean; idleTimeoutMs?: number; maxResidentEnabled?: boolean; maxResident?: number }
  | { cmd: 'setModelPriorities'; priorities: ModelPriorityEntry[] }
  | { cmd: 'applyMemorySettings'; priorities: ModelPriorityEntry[]; eviction?: Partial<EvictionConfig>; seq?: number }
  | { cmd: 'setBenchmarkExclusive'; exclusive: boolean }
  | { cmd: 'wslStatus' }
  | { cmd: 'wslEnableMirrored' }
  | { cmd: 'wslShutdown' };

/**
 * How keen Flint is to unload a model when the pool needs to shrink.
 * `pinned` is exempt from eviction entirely; `low` is unloaded before anything else.
 */
export type ModelPriority = 'pinned' | 'normal' | 'low';

export interface ModelPriorityEntry {
  alias: string;
  priority: ModelPriority;
}

/** Bounds how many models stay resident. Both rules are off unless the user turns them on. */
export interface EvictionConfig {
  idleUnloadEnabled: boolean;
  idleTimeoutMs: number;
  maxResidentEnabled: boolean;
  maxResident: number;
}

/** A discoverable execution provider and whether the native runtime can currently use it. */
export interface EpInfo {
  name: string;
  isRegistered: boolean;
}

/** The native result of attempting to register every discoverable accelerator provider. */
export interface EpDownloadResult {
  success: boolean;
  status: string;
  registeredEps: string[];
  failedEps: string[];
  /** Provider setup ran after the immutable catalog snapshot was committed. */
  catalogRefreshRequiresRestart?: boolean;
  /** Provider setup was not started because a listener may be taking the first catalog snapshot. */
  registrationDeferredUntilRestart?: boolean;
  /** Provider names Flint asked Foundry to rebuild during a provider recheck. */
  attemptedProviderRebuilds?: string[];
  /** Provider names whose on-disk cache was removed before a rebuild. */
  removedProviderCaches?: string[];
  /** Provider names left in place because a file in the cache was still loaded. */
  busyProviderCaches?: string[];
  /** Provider names whose runtime-managed (hash-verified) cache was kept rather than deleted. */
  keptProviderCaches?: string[];
}

/** The four turn wrappers Foundry substitutes `{Content}` into when building a prompt. */
export interface PromptTemplate {
  system: string;
  user: string;
  assistant: string;
  prompt: string;
}

export type SidecarCommandName = SidecarCommand['cmd'];

export const KNOWN_COMMANDS = new Set<SidecarCommandName>([
  'init', 'setLogLevel', 'startService', 'stopService', 'stopAndUnload', 'shutdownRuntime', 'getStatus',
  'listModels', 'download', 'load', 'unload', 'deleteModel', 'getEndpoint',
  'chatCompletion', 'cancelDownload', 'cancelChatRequest', 'transcribeAudio', 'embedTexts',
  'rankCandidates', 'decide',
  'getEps', 'ensureAccelerators', 'getVisionModels', 'getSTTModels',
  'poolStatus', 'getAccessLog', 'getHealthRing',
  'getCacheInventory',
  'inspectModelFolder', 'importModelFolder', 'linkModelFolder',
  'getModelTemplate', 'setModelTemplate',
  'setEvictionConfig', 'setModelPriorities', 'applyMemorySettings',
  'setBenchmarkExclusive',
  'wslStatus', 'wslEnableMirrored', 'wslShutdown',
]);

/**
 * An endpoint profile represents a configured inference endpoint.
 * Auth credentials are intentionally excluded — they must be stored separately
 * in secure storage (OS keychain) and must never be persisted alongside profile metadata.
 */
export interface EndpointProfile {
  id: string;
  name: string;
  type: 'foundry-local' | 'openai-compatible';
  baseUrl: string;
  routingRole: LaneName | 'both';
}
