<script lang="ts">
  // @ts-nocheck  // runes ($state etc.) are handled by Svelte compiler, not raw TS
  import { onMount, tick, untrack } from "svelte";
  import { isPoolEntryResident } from "$lib/pool-residency";
  import { providerRecheckStatus } from "$lib/provider-recheck-status";
  import {
    providerInstallIssueSummary,
    withProviderInstallIssue,
  } from "$lib/provider-install-diagnostics";
  import MessageRenderer from "$lib/MessageRenderer.svelte";
  import ConversationSidebar from "$lib/ConversationSidebar.svelte";
  import Icon from "$lib/Icon.svelte";
  import TranscriptViewToggle from "$lib/TranscriptViewToggle.svelte";
  import TranscriptSegmentTime from "$lib/TranscriptSegmentTime.svelte";
  import NonGenerativeTryIt from "$lib/NonGenerativeTryIt.svelte";
  import { cachedTryItVariantIds, runTryItWithPoolFence, tryItAvailability } from "$lib/non-generative-try-it";
  import { unsupportedFrequencyPenaltyMessage } from "../../sidecar/chat-parameter-policy.js";
  import type { Conversation } from "$lib/ConversationSidebar.svelte";
  import {
    initializeSDK,
    setAutomaticCatalogRefreshEnabled,
    getSDKState,
    getEps,
    refreshModels as sdkRefreshModels,
    ensureAccelerators,
    isAcceleratorReadinessCurrent,
    getRecommendedStarterModels,
    getSTTModels,
    startService,
    ensureServiceRunning as sdkEnsureServiceRunning,
    stopService,
    stopAndUnload,
    quitRuntime,
    quitDesktopApp,
    relaunchApp,
    openDevTools,
    subscribeQuitFlush,
    withServiceTransition,
    downloadModel,
    cancelDownload,
    loadModel as sdkLoadModel,
    getSidecarGeneration,
    unloadModel as sdkUnloadModel,
    unloadModelIfIdle as sdkUnloadModelIfIdle,
    deleteModel as sdkDeleteModel,
    chatCompletion,
    chatCompletionStream,
    cancelChatRequest,
    transcribeAudio,
    fetchUrl,
    executeWebTool,
    appendAppLog,
    getAccessLog,
    getHealthRing,
    getCacheInventory,
    pollPoolStatus,
    ensureNodeRuntime,
    formatNodeVersion,
    MIN_NODE_VERSION,
    inspectModelFolder,
    importModelFolder,
    linkModelFolder,
    getModelTemplate,
    setModelTemplate,
    validatePromptTemplate,
    TEMPLATE_ROLES,
    TEMPLATE_PRESETS,
    setEvictionConfig as sdkSetEvictionConfig,
    applyMemorySettings as sdkApplyMemorySettings,
    setBenchmarkExclusive as sdkSetBenchmarkExclusive,
    reconcileBenchmarkExclusive,
    getLastAppliedMemorySettingsSeq,
    refreshFoundryRuntimeAbout,
    rememberSharedHostPreference,
    getWslStatus,
    enableWslMirroredNetworking,
    shutdownWsl,
    isUncertainOutcome,
    cancelBeforeDispatch,
    isServiceStartUncertain,
    SidecarOperationError,
    type WslStatusInfo,
    type ModelInfo,
    type EpInfo,
    type AcceleratorReadiness,
    type LogEntry,
    type CacheInventory,
    rankCandidates,
    decide,
  } from "$lib/sdk";
  import { evaluateStartupPreload, publishedAccelerationKind, publishedAccelerationLabels } from "$lib/accelerator-readiness";
  import { byomAddMessage, failureLogLine, failureNotice, summarizeFailure, type FailureNotice } from "$lib/status-message";
  import { foundrySdkAboutLine } from "$lib/foundry-about";
  import {
    evaluate as evaluateWatch,
    emptyWatchState,
    normalizeWatchConfig,
    dismissAll as dismissAllWatch,
    formatAlertSummary,
    formatAlertAdvice,
    toWatchSample,
    DEFAULT_WATCH_CONFIG,
  } from "$lib/memory-watchdog";
  import {
    createSingleFlight,
    createStartupAuthorization,
    prepareHydratedRuntime,
    resolveAcceleratorRestartGuidance,
    resolveCatalogCheckPresentation,
    resolveStartupAudioAlias,
  } from "$lib/startup-sequence";
  import packageJson from "../../package.json";

  import {
    PREDEFINED_PERSONAS,
    loadCustomPersonas,
    saveCustomPersonas,
    getAllPersonas,
    scorePersonaForModel,
    getModelTags,
    type Persona,
  } from "$lib/personas";

  import {
    SNIPPET_LANGUAGES,
    SNIPPET_REPLAY_LIMITATION,
    buildRequestSnippet,
    snippetCopyNotice,
    snippetModelName,
    snippetThread,
    snippetUnavailableReason,
    snippetWithDisclaimer,
    type SnippetLanguage,
  } from "$lib/request-snippets";

  import {
    integrations,
    renderSnippet,
    detectPlatform,
    type Integration,
    type IntegrationStatus,
  } from "$lib/integrations";

  import { enable as autostartEnable, disable as autostartDisable, isEnabled as autostartIsEnabled } from '$lib/autostart';
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
  import { check as checkForUpdate, type Update } from "@tauri-apps/plugin-updater";
  import {
    sortModels,
    isModelSortMode,
    modelFamilyLabel,
    modelMatchesSearch,
    type ModelSortMode,
  } from '$lib/model-sort';
  import {
    buildFlintAwareSystemPrompt,
    contentToPlainText,
  } from "$lib/flint-context";
  import {
    parsePersistedState,
    readPersistedTheme,
    mayEnableAutosave,
  } from "$lib/chat-persistence";
  import {
    ARCHIVE_KEY,
    openConversationArchive,
    saveConversationArchive,
    serializeArchive,
  } from "$lib/conversation-repository";
  import {
    MAX_ATTACHED_IMAGES,
    clipboardAttachmentFiles,
    compactImageAttachment,
    imageAttachmentFitsArchive,
    partitionAttachmentFiles,
    prepareImageBatch,
    preparedImageStillOwned,
    rejectedAttachmentNotice,
    withVisionCapability,
    storageCharsExcluding,
  } from "$lib/image-attachments";
  import {
    MAX_ATTACHED_TEXT_FILES,
    mergePreparedTextAttachments,
    prepareTextAttachmentBatch,
    requestCarriesTextAttachment,
  } from "$lib/text-attachments";
  import {
    collectStoredArchive,
    collectPreservedPayloads,
    emptyCollection,
    hasRecoveryCopies,
    classifyDestination,
    buildExportDocument,
    serializeExportDocument,
    exportFileName,
  } from "$lib/conversation-export";
  import {
    applyMessagePatch,
    captureThread,
    createConversation as createSessionConversation,
    deleteConversation as deleteSessionConversation,
    ensureMessageIds,
    createTimestampedMessage,
    findConversation,
    selectConversation as selectSessionConversation,
    snapshotMessages,
    summarizeConversations,
  } from "$lib/conversation-session";
  import {
    createEmptyArchive,
    readConversationSettings,
    type ConversationArchive,
    type TextFilePart,
  } from "$lib/conversation-store";
  import {
    DEFAULT_APP_SETTINGS,
    MAX_TOKENS_DEFAULT_GENERATION,
    appSettingDefaultsToPersisted,
    migrateRetiredMaxTokens,
    persistedMaxTokensGeneration,
    readAppSettingDefaults,
    resolveConversationSettings,
    seedSettingsFor,
    startupWebToolsPatch,
    type AppSettingDefaults,
  } from "$lib/conversation-settings";
  import { readRuntimeGpu, writeRuntimeGpu, runtimeGpuChoices, runtimeGpuPanelVisible, runtimeGpuRestartRequired, cudaVisibleAccelerators, isCudaVariant, planVramAdmission, vramBudgetOf } from "$lib/runtime-gpu";
  import { readSharedHost, writeSharedHost } from "$lib/shared-host";
  import { decideChipFetchHop, detectFetchableUrls, isFetchableUrl } from "$lib/url-chips";
  import {
    conversationImagePreviewPartIndexes,
    millisecondsUntilNextLocalDay,
    assistantStoredText,
    modelPrefillsThink,
    replyUsesPrefilledThink,
  } from "$lib/message-rendering";
  import { estimateTokens, estimateTokensForMessages } from "$lib/token-estimate";
  import { formatErrorDetail, formatUncaughtError } from "$lib/error-detail";
  import {
    normalizeForAlternatingChat,
    isEmptyAssistantPlaceholder,
    selectPinnedAndRecentMessages,
  } from "$lib/chat-request";
  import {
    consentKeyGate,
    consentPointerAllows,
    dialogFocusable,
    dialogTabTrap,
    latchConsentPointer,
    releaseConsentKey,
    restoreDialogFocus,
  } from "$lib/dialog-focus";
  import {
    WEB_SOURCE_INDEX_NOTE,
    buildWebAudit,
    chipTextIsReadable,
    fenceWebSourceIndex,
    prependTextToLatestUser,
    sourcesWithOwnBudgetShortened,
    urlChipRetrievalAudit,
    webSourceIndex,
  } from "$lib/web-audit";
  import {
    allUrlsGrantTarget,
    allUrlsGranted,
    domainGranted,
    emptySessionWebConsent,
    emptyStoredWebConsent,
    grantDomain,
    grantSearch,
    hostnameOf,
    loadStoredWebConsent,
    rememberResultUrls,
    resultUrlsForConversation,
    saveStoredWebConsent,
    searchGranted,
    splitCoveredConsentPrompts,
    type DomainChoice,
    type SearchChoice,
    type SessionWebConsent,
    type StoredWebConsent,
  } from "$lib/web-consent";
  import {
    MAX_CROSS_ORIGIN_REDIRECTS,
    WEB_TOOL_DEFINITIONS,
    WEB_TOOLS_UPSTREAM_NOTE,
    webToolSchemaTokens,
    canonicalFetchUrl,
    collectCurrentWebFetchUrls,
    contentWebToolCalls,
    offerAnotherWebToolRound,
    usedToolCallIds,
    executeWebImage,
    executeWebToolCalls,
    messagesContainImages,
    modelCannotUseWebTools,
    searchScrubCorpus,
    webContentSystemInstruction,
    webToolSystemInstruction,
    webToolTemplateCrash,
  } from "$lib/web-tools";
  import {
    buildWebEnvelope,
    createWebCloser,
    localRetrievalDate,
    messageContentWithFence,
    toolContentsWithCloser,
    webCloserInstruction,
    withVisionImage,
  } from "$lib/web-envelope";
  import { mergeBlocklists, parseBlocklistText, hostBlocked, BUILT_IN_WEB_BLOCKLIST } from "$lib/web-blocklist";
  import { packContextMessages, plannedWebFit, repackToolRequest } from "$lib/context-packer";
  import {
    beginScopedPreparation,
    preparationScopeIsCurrent,
    resetScopedPreparations,
    selectPlaygroundChatTransport,
    settleScopedPreparation,
    settlePreparationCount,
  } from "$lib/playground-chat-policy";
  import {
    catalogModelForEndpointId,
    flintVerifiedFromReport,
    groupSelfTestChecks,
    runEndpointSelfTest,
    type FlintVerified,
    type SelfTestReport,
  } from "$lib/endpoint-self-test";
  import { buildEndpointModelClassifier, endpointModelKind } from "$lib/endpoint-model-classification";
  import { buildKnownUncachedEndpointModelFilter, endpointLoadTarget } from "$lib/endpoint-load-target";
  import { decodeWavPcmYielding, getWavDurationSeconds, yieldToMainThread } from "$lib/audio-pcm-decode";
  import { planSegmentationAsync } from "$lib/audio-segmentation";
  import {
    assembleLongAudioTranscript,
    buildLongAudioCompletionStatus,
    formatTranscriptionProgress,
    processTranscriptionWindows,
    transcriptionWindowSampleRange,
    type TranscriptGap,
    type TranscriptRange,
  } from "$lib/long-audio-transcript";
  import {
    buildCaptionArtifact,
    buildTimestampedText,
    buildTimingDisclaimer,
    formatClockTime,
    type TranscriptExportState,
    type TranscriptSegment,
  } from "$lib/transcript-format";
  import { downloadCaptionArtifact } from "$lib/caption-download";
  import { sniffAudioFormat } from "../../sidecar/audio-format.js";
  import { looksLikeSpeech } from "../../sidecar/model-classification.js";
  import { recommendedMaxTurns as recommendedMaxTurnsFor, clampContextTurns, MIN_CONTEXT_TURNS, MAX_CONTEXT_TURNS } from "$lib/context-turns";
  import {
    createSelfTestResidencyController,
    preferredResidentChatAlias,
  } from "$lib/endpoint-self-test-residency";
  import {
    COMPARE_HISTORY_MAX,
    COMPARE_MAX_SLOTS,
    compareSlotKey,
    cloneCompareResults,
    loadComparisonHistory,
    saveComparisonHistory,
    renderComparisonMarkdown,
    type CompareSlot,
    type CompareResult,
    type SavedComparison,
  } from "$lib/comparison-history";
  import {
    buildFailedCompareResult,
    buildSettledCompareResult,
    buildStoppedPreDispatchResult,
    classifyCompareSlotError,
  } from "$lib/compare-slot-outcome";
  import BenchmarkPreview from "$lib/BenchmarkPreview.svelte";
  import { type StopController } from "$lib/benchmark-runner";
  import {
    startBenchmarkSession,
    resumeBenchmarkSession,
    type BenchmarkLifecycleHost,
  } from "$lib/benchmark-lifecycle";
  import {
    acquirePriorityLease,
    releasePriorityLease,
    overlayPinnedPriorities,
    overlayResidentCapFloor,
    computeResidentCapFloor,
  } from "$lib/benchmark-priority-lease";
  import { assertBenchmarkGeneration } from "$lib/benchmark-generation-guard";
  import { createPendingCallTracker } from "$lib/pending-call-tracker";
  import { createExclusiveReleaseRetrier, type ExclusiveReleaseRetrier } from "$lib/benchmark-exclusive-retry";
  import type { BenchmarkSuite } from "$lib/benchmark-suite";

  // Integrations tab state
  let integrationsOS = $state<'windows' | 'unix'>(detectPlatform());
  let expandedIntegrationId = $state<string | null>(null);
  let copiedSnippetKey = $state<string | null>(null);

  function copyIntegrationSnippet(key: string, body: string) {
    navigator.clipboard?.writeText(body);
    copiedSnippetKey = key;
    setTimeout(() => {
      if (copiedSnippetKey === key) copiedSnippetKey = null;
    }, 1500);
  }

  function statusBadgeLabel(status: IntegrationStatus): string {
    if (status === 'verified') return 'Verified';
    if (status === 'community') return 'Community-reported';
    return 'Unverified';
  }

  function formatCatalogRefreshTime(value: number | null): string {
    if (!Number.isFinite(value)) return "not yet";
    return new Date(value as number).toLocaleString();
  }

  // Simple client-side navigation
  type View = "models" | "chat" | "audio" | "monitor" | "diagnostics" | "integrations" | "help" | "settings" | "compare" | "benchmark";
  let currentView = $state<View>("models");

  // Keep last Chat/Voice view in sync with every currentView assignment (shortcuts, model-load, CTAs), not only the toggle.
  let playgroundLastView = $state<"chat" | "audio">("chat");
  $effect(() => {
    if (currentView === "chat" || currentView === "audio") playgroundLastView = currentView;
  });

  /**
   * Surface a view's render failure instead of leaving a blank pane.
   *
   * Without a boundary, one thrown expression anywhere in a view's markup or derived reads
   * unmounts the whole pane: the user clicks a nav item and nothing appears, with the cause
   * visible only in devtools. The boundary keeps the rest of the app alive and gives the user
   * something they can report and retry.
   */
  function reportViewRenderFailure(view: string, error: unknown): void {
    console.error(`[Flint] ${view} failed to render`, error);
    recordUncaughtError(`${view} failed to render`, error);
  }

  /**
   * Record a single message that failed to render.
   *
   * Deliberately quieter than a view failure: the per-message boundary already shows the
   * problem in place, the rest of the thread still works, and one malformed message in a long
   * conversation is not a reason to raise an app-level banner.
   */
  function reportMessageRenderFailure(messageKey: unknown, error: unknown): void {
    console.error(`[Flint] message ${String(messageKey)} failed to render`, error);
    logQuietly(`Message failed to render: ${formatErrorDetail(error)}`, 'warn');
  }

  /**
   * Append to the app log without letting logging fail the error path.
   *
   * Every caller here is already handling a failure, so a throw from the log itself would
   * replace a reported problem with an unreported one.
   */
  function logQuietly(message: string, level: 'warn' | 'error'): void {
    try {
      appendAppLog(message, level);
    } catch (logError) {
      // Reported rather than swallowed: a silent catch here would make a broken app log
      // indistinguishable from a working one, and the app log is where users are asked to
      // look when something goes wrong. The console is the only remaining sink.
      console.error('[Flint] failed to append to the app log', logError);
    }
  }

  /**
   * Last uncaught frontend error, shown as a banner.
   *
   * An exception thrown while Svelte renders or flushes effects is otherwise invisible unless
   * the user has opened the inspector: the symptom is a nav click that appears to do nothing.
   * Keeping the first one on screen is the only way a user can report what actually broke.
   */
  let uncaughtError = $state<string | null>(null);

  function recordUncaughtError(context: string, error: unknown): void {
    // Only the first is kept: a render failure usually repeats on every flush, and replacing
    // the message each time would churn the banner and bury the original cause.
    if (uncaughtError) return;
    // Formatting is delegated so a hostile thrown value cannot throw again here, on the one
    // path that has nowhere left to report to. See src/lib/error-detail.ts.
    uncaughtError = formatUncaughtError(context, error);
    // The banner is dismissible and in-memory, so without this the only durable record of a
    // crash would be a console the user cannot open in a packaged build.
    logQuietly(uncaughtError, 'error');
  }

  function handleWindowError(event: ErrorEvent): void {
    const where = event.filename ? ` (${event.filename}:${event.lineno})` : "";
    recordUncaughtError(`Unexpected error${where}`, event.error ?? event.message);
  }

  function handleUnhandledRejection(event: PromiseRejectionEvent): void {
    recordUncaughtError("Unhandled background failure", event.reason);
  }

  // Disabling the preview flag while the Benchmark view is open must navigate away immediately
  // — an ungated route must never stay reachable just because it was already open.
  $effect(() => {
    if (currentView === "benchmark" && !benchmarkPreviewEnabled) currentView = "models";
  });

  const FIRST_RUN_KEY = "flint-first-run-dismissed-v1";
  let showFirstRunCoach = $state(false);

  async function refreshCatalogModels() {
    let catalogProgressMessage = "";
    try {
      await sdkRefreshModels(
        (epName, pct) => {
          catalogProgressMessage = `Catalog accelerator ${epName}: ${pct.toFixed(0)}%`;
          statusMessage = catalogProgressMessage;
        },
        () => {
          catalogProgressMessage = "Catalog refresh: no progress reported for 60 seconds. Still awaiting the runtime; Flint has not cancelled this request.";
          statusMessage = catalogProgressMessage;
        },
      );
      setAutomaticCatalogRefreshEnabled(autoRefreshCatalogOnStartup);
    } finally {
      if (statusMessage === catalogProgressMessage) statusMessage = "";
    }
    if (
      selectedModelAlias &&
      selectedModelAlias !== activeConversationModelAlias() &&
      state.models.length > 0 &&
      !state.models.some((m: ModelInfo) => m.alias === selectedModelAlias)
    ) {
      appendAppLog(`Previously selected model "${selectedModelAlias}" is no longer available`, 'warn');
      selectedModelAlias = "";
      selectedModel = null;
    }
  }

  /** About strip — app + Node + Foundry SDK + service (Help + Settings). */
  const appVersion = String(
    import.meta.env.VITE_FLINT_BUILD_VERSION || (packageJson as { version?: string }).version || "0.0.0",
  );
  let nodeVersionLabel = $state<string>("Checking…");
  let nodeVersionOk = $state<boolean | null>(null);
  let availableUpdate = $state<Update | null>(null);
  let updateCheckAt = $state<number | null>(null);
  let updateCheckError = $state<string | null>(null);
  let updateCheckState = $state<"idle" | "checking" | "current" | "available" | "error">("idle");
  let updateCheckBusy = $state(false);
  let updateInstallState = $state<"idle" | "downloading" | "ready" | "deferred" | "error">("idle");
  let updateInstallError = $state<string | null>(null);
  let updateDownloadPercent = $state<number | null>(null);
  let endpointSelfTestBusy = $state(false);
  let endpointSelfTestReport = $state<SelfTestReport | null>(null);
  let lastFlintVerified = $state<FlintVerified | null>(null);

  async function installAvailableUpdate() {
    if (!availableUpdate || updateInstallState === "downloading") return;
    updateInstallState = "downloading";
    updateInstallError = null;
    updateDownloadPercent = 0;
    let received = 0;
    let total = 0;
    try {
      await availableUpdate.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? 0;
        } else if (event.event === "Progress") {
          received += event.data.chunkLength;
          updateDownloadPercent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null;
        } else if (event.event === "Finished") {
          updateDownloadPercent = 100;
        }
      });
      updateInstallState = "ready";
    } catch (error) {
      updateInstallState = "error";
      updateInstallError = error instanceof Error ? error.message : String(error);
    }
  }

  async function restartToApplyUpdate() {
    flushConversations();
    await relaunchApp();
  }

  function deferAvailableUpdate() {
    updateInstallState = "deferred";
  }

  async function runGatewaySelfTest() {
    if (endpointSelfTestBusy) return;
    if (state.models.length === 0) {
      statusMessage = "Refresh the catalog before testing the endpoint.";
      return;
    }
    if (benchmarkRunInFlight) {
      statusMessage = "A benchmark run is active — stop it before changing loaded models.";
      return;
    }
    // The Arena loads and unloads compare slots against the same pool; see runComparison.
    if (isComparing || comparePreparing) {
      statusMessage = "An Arena run is active — wait for it before testing the endpoint.";
      return;
    }
    // The run snapshots the pool and later puts it back. A load or unload already in flight
    // would land after that snapshot and be mistaken for the run's own work.
    if (poolMutationsInFlight > 0) {
      statusMessage = "A model is still loading or unloading — wait for it before testing the endpoint.";
      return;
    }
    endpointSelfTestBusy = true;
    try {
      await pollPoolStatus();
      const catalogModels = [...state.models];
      const initialPool = [...loadedPoolEntries];
      const classifyModel = buildEndpointModelClassifier(catalogModels);
      const residency = createSelfTestResidencyController({
        models: catalogModels,
        initialPool,
        currentPool: async () => {
          await pollPoolStatus();
          return [...loadedPoolEntries];
        },
        load: async (model, variantId) => {
          await sdkLoadModel(model, undefined, variantId);
        },
        unload: async (alias) => {
          await sdkUnloadModelIfIdle({ alias });
        },
      });
      endpointSelfTestReport = await runEndpointSelfTest({
        fetch,
        endpoint: state.endpoint || null,
        classifyModel,
        disconnectModelId: preferredResidentChatAlias(initialPool, classifyModel),
        // SDK 2.5.0 lists every catalog build, downloaded or not; the gateway only loads
        // downloaded ones, so probing the rest would report refusals as failures.
        skipModel: buildKnownUncachedEndpointModelFilter(catalogModels),
        supportsToolCalling: (modelId: string) =>
          catalogModelForEndpointId(catalogModels, modelId)?.supportsToolCalling ?? null,
        prepareSpeechModel: async (modelId: string) => {
          // The same cached build the gateway routes this id to: highest cached version for
          // a versionless id, never an uncached one.
          const target = endpointLoadTarget(catalogModels, modelId);
          if (!target) throw new Error(`Cached speech model ${modelId} is unavailable.`);
          const loaded = await sdkLoadModel(target.model, undefined, target.variantId ?? undefined);
          if (typeof loaded?.variantId !== "string" || !loaded.variantId) {
            throw new Error(`Cached speech model ${modelId} did not report a loaded variant.`);
          }
          return loaded.variantId;
        },
        beforeModelProbe: residency.observe,
        afterModelProbe: residency.restore,
        onProgress: (event) => {
          statusMessage = `Testing ${event.modelId} (${event.index + 1} of ${event.total})…`;
        },
      });
      lastFlintVerified = flintVerifiedFromReport(endpointSelfTestReport);
    } catch (error) {
      // The run said nothing about the endpoint, so an earlier run's badge must not stand in
      // for it: the details view would show models as verified beside a failed run.
      lastFlintVerified = null;
      endpointSelfTestReport = {
        ranAt: new Date().toISOString(),
        endpoint: state.endpoint || null,
        modelId: selectedModelAlias || null,
        modelIds: [],
        embeddingModelId: null,
        embeddingModelIds: [],
        speechModelIds: [],
        checks: [{
          id: "run",
          title: "Self-test runner",
          status: "fail",
          detail: error instanceof Error ? error.message : String(error),
        }],
      };
    } finally {
      // The run loaded and unloaded models on its way through; show the pool as it is now
      // rather than as the last poll before the run saw it.
      await pollPoolStatus().catch(() => {});
      endpointSelfTestBusy = false;
    }
  }

  async function refreshUpdateStatus() {
    if (updateCheckBusy) return;
    updateCheckBusy = true;
    updateCheckState = "checking";
    updateCheckError = null;
    try {
      availableUpdate = await checkForUpdate();
      updateCheckAt = Date.now();
      updateCheckState = availableUpdate ? "available" : "current";
    } catch (error) {
      availableUpdate = null;
      updateCheckAt = Date.now();
      updateCheckError = error instanceof Error ? error.message : String(error);
      updateCheckState = "error";
    } finally {
      updateCheckBusy = false;
    }
  }

  async function refreshNodeAboutLine() {
    try {
      const r = await ensureNodeRuntime();
      if (r.ok) {
        const mode = r.mode === "bundled" ? "bundled" : r.mode === "path" ? "PATH" : "";
        nodeVersionLabel = mode ? `${r.version.raw} (${mode})` : r.version.raw;
        nodeVersionOk = true;
      } else {
        nodeVersionLabel = r.found?.raw
          ? `${r.found.raw} (need ${formatNodeVersion(MIN_NODE_VERSION)}+)`
          : `Not found (need ${formatNodeVersion(MIN_NODE_VERSION)}+; bundled or PATH)`;
        nodeVersionOk = false;
      }
    } catch {
      nodeVersionLabel = "Unknown";
      nodeVersionOk = null;
    }
  }

  async function refreshFoundryAboutLine() {
    try {
      await refreshFoundryRuntimeAbout();
    } catch {
      // The connection row already says when the sidecar is down.
    }
  }

  let foundryAbout = $derived(foundrySdkAboutLine(state.foundryRuntimeReported ? {
    sdkVersion: state.foundrySdkVersion,
    coreVersion: state.foundryCoreVersion,
    sdkPin: state.foundrySdkPin,
    corePin: state.foundryCorePin,
  } : null));

  function dismissFirstRunCoach() {
    showFirstRunCoach = false;
    try {
      localStorage.setItem(FIRST_RUN_KEY, "1");
    } catch {}
  }

  function openFirstRunCoach() {
    showFirstRunCoach = true;
  }

  const firstRunHasModel = $derived(state.models.some((m: ModelInfo) => m.isCached || m.isLoaded));
  const firstRunHasChatReady = $derived(
    !!selectedModelAlias && state.models.some((m: ModelInfo) => m.alias === selectedModelAlias && m.isLoaded),
  );
  const firstRunServiceOn = $derived(!!state.serviceRunning && !!state.endpoint);

  // Model capability helpers (based on catalog task/capabilities/family/alias)
  function modelSupportsChat(m: any): boolean {
    if (!m) return false;
    // Unknown stays available for chat. Speech, embed, rank and decision are the only
    // exclusions, and they include variant ids and capability markers that an alias-only
    // check misses. Ranking and decision models are one-shot sessions, not chat models.
    const kind = endpointModelKind(m);
    return kind !== "speech" && kind !== "embed" && kind !== "rank" && kind !== "decision";
  }

  function detectHostPlatform(): "windows" | "macos" | "linux" | "unknown" {
    const platformRaw =
      String((navigator as any)?.userAgentData?.platform || navigator.platform || navigator.userAgent || "").toLowerCase();
    if (platformRaw.includes("mac")) return "macos";
    if (platformRaw.includes("win")) return "windows";
    if (platformRaw.includes("linux")) return "linux";
    return "unknown";
  }

  /** Apple Silicon = unified memory (CPU/GPU/ANE share one pool). */
  function isAppleSiliconHost(host?: { platform?: string; arch?: string } | null): boolean {
    const platform = String(host?.platform || "").toLowerCase();
    const arch = String(host?.arch || "").toLowerCase();
    return platform === "darwin" && (arch === "arm64" || arch === "aarch64");
  }

  function systemMemoryLabel(host?: { platform?: string; arch?: string } | null): string {
    return isAppleSiliconHost(host) ? "Unified Memory" : "System RAM";
  }

  function systemMemoryNote(host?: { platform?: string; arch?: string } | null): string {
    if (isAppleSiliconHost(host)) {
      return "Apple Silicon unified memory shared by CPU, GPU, and Neural Engine.";
    }
    return "Host memory across all processes.";
  }

  function classifyExecutionProvider(epName: string): "cpu" | "gpu" | "npu" | "other" {
    const n = String(epName || "").toLowerCase();
    if (n.includes("cpu")) return "cpu";
    if (n.includes("qnn") || n.includes("npu")) return "npu";
    if (
      n.includes("cuda") ||
      n.includes("directml") ||
      n.includes("dml") ||
      n.includes("coreml") ||
      n.includes("metal") ||
      n.includes("gpu")
    ) {
      return "gpu";
    }
    return "other";
  }

  function parseModelSizeMb(model: any): number | null {
    const direct = Number(
      model?.info?.fileSizeMb ??
      model?.info?.size ??
      model?.size ??
      model?.info?.info?.fileSizeMb ??
      0,
    );
    if (Number.isFinite(direct) && direct > 0) return direct;
    const raw = String(model?.size || model?.info?.size || "").trim().toLowerCase();
    if (!raw) return null;
    const match = raw.match(/([\d.]+)\s*(kb|mb|gb|tb)/);
    if (!match) return null;
    const value = Number(match[1]);
    const unit = match[2];
    if (!Number.isFinite(value) || value <= 0) return null;
    if (unit === "kb") return value / 1024;
    if (unit === "mb") return value;
    if (unit === "gb") return value * 1024;
    if (unit === "tb") return value * 1024 * 1024;
    return null;
  }

  function formatSizeLabel(model: any): string {
    const sizeMb = parseModelSizeMb(model);
    if (!sizeMb) return "Unknown";
    if (sizeMb >= 1024) return `${(sizeMb / 1024).toFixed(1)} GB`;
    return `${Math.round(sizeMb)} MB`;
  }

  function estimateMemoryRequirement(model: any): string {
    const sizeMb = parseModelSizeMb(model);
    if (!sizeMb) return "Unknown";
    // Approximate runtime footprint for local inference (weights + kv/cache/overhead).
    const lowGb = (sizeMb * 1.25) / 1024;
    const highGb = (sizeMb * 2.0) / 1024;
    if (highGb < 1) return `${Math.max(256, Math.round(lowGb * 1024))}-${Math.round(highGb * 1024)} MB`;
    return `${lowGb.toFixed(1)}-${highGb.toFixed(1)} GB`;
  }

  function formatContextLength(model: any): string {
    const info = model?.info || {};
    const value = info.contextLength ?? info.maxContext ?? null;
    return typeof value === "number" && value > 0 ? `${value} tokens (~${Math.round(value / 1024)}k)` : "Unknown";
  }

  function normalizeCapabilities(model: any): string[] {
    const raw = String(model?.info?.capabilities || model?.capabilities || "").trim();
    if (!raw) return [];
    return raw
      .split(/[,\n|]/)
      .map((v) => v.trim())
      .filter(Boolean)
      .slice(0, 8);
  }

  function getShortModelDescription(model: any): string {
    const info = model?.info || {};
    const explicit = String(info.description || info.summary || "").trim();
    if (explicit) {
      return explicit.length > 140 ? `${explicit.slice(0, 137)}...` : explicit;
    }
    const task = String(info.task || "general-purpose");
    const caps = normalizeCapabilities(model);
    if (caps.length) return `${task} model with ${caps.slice(0, 2).join(" + ")} support.`;
    return `${task} model for local inference.`;
  }

  function getFamilyLabel(model: any): string | null {
    const family = String(model?.info?.family || model?.family || "").trim();
    return family || null;
  }

  function formatMetaTimestamp(value?: string): string {
    if (!value) return "Unknown";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Unknown";
    return date.toLocaleString();
  }

  /** Catalog publish/update time from Foundry model info (createdAt unix seconds). */
  function formatModelUpdated(model: any): string {
    const raw =
      model?.createdAt ??
      model?.createdAtUnix ??
      model?.info?.createdAt ??
      model?.info?.createdAtUnix ??
      model?.info?.info?.createdAt ??
      model?.info?.info?.createdAtUnix ??
      null;
    const unix = Number(raw);
    if (!Number.isFinite(unix) || unix <= 0) return "Unknown";
    // Foundry reports seconds; tolerate ms values just in case.
    const ms = unix > 1e12 ? unix : unix * 1000;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return "Unknown";
    return date.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  function describeAccelerationFit(model: any, preference: string): string {
    const published = publishedAccelerationLabels(model?.variants);
    if (!published.length) {
      return "Flint could not determine which device builds are published for this model.";
    }
    const publishedText = published.join(", ");
    if (preference === "auto") {
      return `Auto uses a published build (${publishedText}).`;
    }
    const kind = classifyExecutionProvider(preference);
    const wants = kind === "gpu" ? "GPU" : kind === "npu" ? "NPU" : kind === "cpu" ? "CPU" : null;
    if (wants && !published.includes(wants)) {
      return `No ${wants} build to download. Published: ${publishedText}.`;
    }
    if (wants === "cpu") {
      return "Will run on CPU; lower memory pressure but generally slower generation.";
    }
    if (wants) return `A ${wants} build is published. Loading it still depends on that provider being installed.`;
    return "Provider selected. Runtime compatibility depends on model format and installed kernels.";
  }

  async function refreshExecutionProviders(
    options?: { throwOnError?: boolean; refreshRecommendations?: boolean },
  ) {
    if (!state.ready) return;
    try {
      await getEps();
      statusMessage = `${state.eps.length} execution providers detected`;
      if (options?.refreshRecommendations !== false) {
        await loadRecommendations();
      }
    } catch (e: any) {
      statusMessage = `Provider check failed: ${e?.message || e}`;
      if (options?.throwOnError) throw e;
    }
  }

  let providerRecheckBusy = $state(false);

  async function recheckProviders() {
    if (!state.ready || providerRecheckBusy) return;
    providerRecheckBusy = true;
    statusMessage = "Rechecking execution providers...";
    try {
      const readiness = await ensureAccelerators(
        (epName, pct) => {
          statusMessage = `Provider ${epName}: ${pct.toFixed(0)}%`;
        },
        () => {
          statusMessage = "Provider rebuild: no progress reported for 60 seconds. Still awaiting the runtime; Flint has not cancelled this request.";
        },
        { rebuildBroken: true },
      );
      await refreshExecutionProviders({
        throwOnError: true,
        refreshRecommendations: false,
      });
      if (!isAcceleratorReadinessCurrent(readiness)) {
        throw new Error("Runtime changed while rechecking execution providers");
      }
      const outcome = providerRecheckStatus(readiness.registration, state.eps);
      // The refreshed provider list above arrived after the registration reply, so
      // the core's stderr for that attempt is already in the Diagnostic Log.
      const installIssue = providerInstallIssueSummary(sidecarLogs, state.eps);
      statusMessage = withProviderInstallIssue(outcome.message, installIssue.message);
      if (outcome.failed || installIssue.message) appendAppLog(statusMessage, "warn");
    } catch (e: any) {
      statusMessage = `Provider recheck failed: ${e?.message || e}`;
      appendAppLog(statusMessage, "warn");
    } finally {
      providerRecheckBusy = false;
    }
  }

  async function setAccelerationPreference(nextPreference: string) {
    selectedAccelerationPreference = nextPreference || "auto";
    persistChat();
    statusMessage =
      selectedAccelerationPreference === "auto"
        ? "Acceleration preference set to Auto (runtime chooses)."
        : `Acceleration preference set to ${selectedAccelerationPreference}.`;
    await loadRecommendations();
  }

  function modelSupportsAudio(m: any): boolean {
    if (!m) return false;
    const alias = String(m.alias || '').toLowerCase();
    let task = '';
    let caps = '';
    const info = m.info || m;
    if (info) {
      task = String(info.task || '').toLowerCase();
      caps = String(info.capabilities || '').toLowerCase();
    }
    return task.includes('automatic-speech-recognition') || task.includes('stt') || caps.includes('automatic-speech-recognition') || looksLikeSpeech(alias);
  }

  const sdkStateStore = getSDKState();

  // Local UI state (runes)
  let isLoadingModels = $state(false);
  let searchTerm = $state("");
  let statusMessage = $state("");

  /** Every model-load failure goes through here: the full native text (stack included)
   * to the app log, one sentence to the header, which CSS truncates to the bar width
   * while the hover title still shows the whole sentence.
   *
   * A rethrown failure is logged once — the outer catch re-reports it under its own
   * prefix without repeating the stack in the log. */
  const loggedFailures = new WeakSet<object>();
  function reportFailure(prefix: string, error: unknown): string {
    const tracked = error !== null && (typeof error === "object" || typeof error === "function");
    if (!tracked || !loggedFailures.has(error as object)) {
      appendAppLog(failureLogLine(prefix, error), "error");
      if (tracked) loggedFailures.add(error as object);
    }
    statusMessage = summarizeFailure(prefix, error);
    const notice = failureNotice(prefix, error);
    if (notice) loadFailureNotice = notice;
    return statusMessage;
  }

  let loadFailureNotice = $state<FailureNotice | null>(null);

  // Mirror of SDK store for easy template access
  let state = $state({
    runtime: {
      process: "stopped",
      manager: "unknown",
      service: "unknown",
      models: "unknown",
      generation: 0,
    },
    ready: false,
    error: null as string | null,
    catalogStatus: "not-checked" as "not-checked" | "loading" | "ready" | "failed",
    catalogError: null as string | null,
    catalogRefreshedAt: null as number | null,
    models: [] as ModelInfo[],
    endpoint: undefined as string | undefined,
    eps: [] as EpInfo[],
    acceleratorsReady: false,
    serviceRunning: false,
    chatLaneModel: undefined as string | undefined,
    audioLaneModel: undefined as string | undefined,
    pool: [] as any[],
    poolStats: null as any,
    foundrySdkVersion: null as string | null,
    foundryCoreVersion: null as string | null,
    foundrySdkPin: null as string | null,
    foundryCorePin: null as string | null,
    foundryRuntimeReported: false,
    runtimeGpuApplied: null as string | null,
    runtimeGpuAppliedSource: null as "configured" | "inherited" | "unrestricted" | null,
  });

  // Recommended starters
  let recommendedStarters = $state([] as ModelInfo[]);
  let isLoadingRecommendations = $state(false);
  let selectedAccelerationPreference = $state<string>("auto");
  // The selector the live runtime child was actually spawned with (published by the SDK per
  // spawn, including crash recovery). Before any child exists, the saved value is what a start
  // would use.
  const savedRuntimeGpuAtLoad = readRuntimeGpu(localStorage);
  const runtimeGpuApplied = $derived(state.runtimeGpuApplied ?? savedRuntimeGpuAtLoad);
  const runtimeGpuAppliedSource = $derived(
    state.runtimeGpuAppliedSource ?? (savedRuntimeGpuAtLoad ? "configured" : null),
  );
  let runtimeGpu = $state<string>(savedRuntimeGpuAtLoad);
  let runtimeGpuSaveFailed = $state(false);
  const runtimeGpuOptions = $derived(runtimeGpuChoices(state.poolStats?.accelerators));

  function setRuntimeGpu(value: string) {
    runtimeGpu = value;
    runtimeGpuSaveFailed = !writeRuntimeGpu(localStorage, value);
  }
  const savedSharedHostAtLoad = readSharedHost(localStorage);
  let sharedHost = $state(savedSharedHostAtLoad);
  let sharedHostApplied = $state(savedSharedHostAtLoad);
  let sharedHostSaveFailed = $state(false);

  function setSharedHost(enabled: boolean) {
    sharedHost = enabled;
    sharedHostSaveFailed = !writeSharedHost(localStorage, enabled);
    rememberSharedHostPreference(enabled);
  }
  let cacheInventory = $state<CacheInventory | null>(null);
  let cacheInventoryLoading = $state(false);
  let hostPlatform = $state<"windows" | "macos" | "linux" | "unknown">("unknown");
  let isMac = $derived(hostPlatform === 'macos');
  const isDev = import.meta.env.DEV;
  let modelDetailsAlias = $state<string | null>(null);
  let modelRuntimeMeta = $state<Record<string, { downloadedAt?: string; lastUsedAcceleration?: string }>>({});
  let variantPanelOpen = $state<Record<string, boolean>>({});
  let startupModels = $state<Record<string, string | null>>({});
  let downloadingModelAliases = $state<Record<string, boolean>>({});
  let downloadingVariantIds = $state<Record<string, boolean>>({});
  let downloadingModelRequestIds = $state<Record<string, number>>({});
  let downloadingVariantRequestIds = $state<Record<string, number>>({});
  let monitorLog = $state<any[]>([]);
  let monitorLogPaused = $state(false);

  // Compare (bake-off): pick models/variants, prepare (download+load), run, save.
  // Types, slot identity, storage, and export live in $lib/comparison-history.ts.

  let compareSlots: CompareSlot[] = $state([]);
  let comparePrompt = $state("");
  let compareResults: Record<string, CompareResult> = $state({});
  let isComparing = $state(false);
  let comparePreparing = $state(false);
  let comparePrepStatus = $state("");
  let comparePickerOpen = $state(false);
  let comparePickerSearch = $state("");
  let compareExpandedAliases: Record<string, boolean> = $state({});
  let compareHistory: SavedComparison[] = $state([]);
  /** False when unread/unparked bytes must not be overwritten this session. */
  let compareHistoryWritable = $state(true);
  let compareHistoryOpen = $state(false);
  let compareReviewId: string | null = $state(null);
  /** true = load → run → unload each slot (peak RAM ≈ largest model). false = try to keep all loaded. */
  let compareOneAtATime = $state(true);
  /** True once Stop has been requested for the run in progress; UI-only, cleared at run start. */
  let compareStopRequested = $state(false);
  /**
   * The in-flight slot's stream handle, if any. Not reactive: read/written only from
   * runComparison/stopComparison, never bound directly in the template.
   */
  let compareActiveStream: { controller: AbortController; requestId: number | null } | null = null;
  /** Slot key currently receiving deltas, for MessageRenderer's streaming-reasoning buffer. */
  let compareStreamingSlotKey = $state<string | null>(null);
  /** Incremented once per run; also used (with slot.key) as MessageRenderer's messageKey so a
   * re-run reusing the same slots is treated as a new logical message, not an update to the
   * previous run's. Must be $state — the template reads it to build that key. */
  let compareRunGeneration = $state(0);
  let compareStopAckError: string | null = null;
  let compareStopAckWaits: Promise<void>[] = [];
  let comparePreDispatchCancelled = false;

  // Settings: startup behaviour
  let autoStartService = $state(true);
  // Listing/refreshing the model catalog (Foundry Local's `catalog.getModels()`) contacts
  // Microsoft's remote Foundry model registry over the network to fetch the model list and
  // check for updates -- distinct from inference, which stays local. Default on to preserve
  // existing behavior; turning it off skips startup catalog access. Manual refresh and later
  // model-management actions may still refresh the catalog when the user asks them to.
  let autoRefreshCatalogOnStartup = $state(true);
  let defaultChatAlias = $state('');
  let defaultAudioAlias = $state('');
  const catalogCheckPresentation = $derived(resolveCatalogCheckPresentation({
    automaticCheckEnabled: autoRefreshCatalogOnStartup,
    status: state.catalogStatus,
  }));
  let osAutoStartEnabled = $state<boolean | null>(null);

  // Settings: network (draft UI values — Apply restarts service to take effect)
  let networkPort = $state(5272);
  let networkBindAddress = $state('127.0.0.1');
  /** Last values successfully applied to a running/started service (or saved for next start). */
  let appliedNetworkPort = $state(5272);
  let appliedNetworkBindAddress = $state('127.0.0.1');
  let networkApplyBusy = $state(false);
  /** Custom radio is open. The text field edits this draft; Start keeps `networkBindAddress` until a value is accepted. */
  let customBindOpen = $state(false);
  let customBindDraft = $state('');
  /** Custom-field confirm already in flight. Apply awaits it; the button stays enabled so the queued click is not swallowed. */
  let customBindCommitTask: Promise<boolean> | null = null;
  /** Preset, custom commit, and Discard each take a turn so an older expose confirm cannot overwrite them. */
  let bindSelectionGeneration = 0;

  // Settings: WSL clients (Windows host only). Status is fetched on demand —
  // checking spawns wsl.exe, so it never runs unprompted at startup.
  const isWindowsHost = detectPlatform() === 'windows';
  let wslStatus = $state<WslStatusInfo | null>(null);
  let wslBusy = $state(false);
  let wslMessage = $state('');
  let wslNatHelpOpen = $state(false);
  /** Set after a config write so the "Restart WSL" step is offered. */
  let wslRestartPending = $state(false);

  // Settings: keep the local service alive when the window is closed. While the service is
  // running, closing the window hides Flint to the system tray instead of quitting (the
  // sidecar is a child process, so quitting the app would kill the endpoint).
  let keepServiceInBackground = $state(true);
  let trayHideNotified = false;

  // Settings: preview features, disabled by default. Benchmark Preview is a headless-tested
  // feature (Arena PR4A) getting its first UI surface here — gated so it never appears for
  // users who haven't opted in.
  let benchmarkPreviewEnabled = $state(false);

  // Settings: exposes the Open developer tools action and its shortcut. Release builds
  // compile the inspector in, so the platform inspector shortcut keeps working regardless;
  // this only controls Flint's own entry points, it does not disable the inspector.
  let devToolsEnabled = $state(false);
  let devToolsError = $state<string | null>(null);

  async function openDeveloperTools() {
    devToolsError = null;
    try {
      await openDevTools();
    } catch (e) {
      devToolsError = e instanceof Error ? e.message : String(e);
    }
  }

  // Benchmark Preview: run lifecycle state, kept at this top level (not inside
  // BenchmarkPreview.svelte) so an in-progress run keeps executing if the user navigates to
  // another view — mirrors how Quick Compare's isComparing/compareSlots state already survives
  // view switches by living here rather than in a child component.
  /** Set synchronously (before any await) at the top of start/resume, so a second click cannot
   * race past the check — this is the global single-active-run guard the plan requires; it is
   * distinct from the runner's own per-run-id `activeRunIds` guard, which cannot prevent a
   * second *different* run from starting. */
  let benchmarkRunInFlight = $state(false);
  /** The run currently executing, set as soon as `prepareBenchmarkRun` commits the row. */
  let benchmarkActiveRunId = $state<string | null>(null);
  let benchmarkKnownAttemptIds = $state<ReadonlySet<string> | null>(null);
  let benchmarkStopController: StopController | null = null;
  /** Aliases pinned for the duration of the active run; restored to 'normal' in a finally once
   * the run halts, so a benchmark never permanently changes a model's eviction priority. */
  let benchmarkPinnedAliases: string[] = [];
  /** True once a `setBenchmarkExclusive(false)` release has failed and every automatic retry so
   * far has also failed. The sidecar's `benchmarkExclusive` flag has no failure branch of its
   * own for the release direction (it is a synchronous, unconditional assignment) — a rejected
   * release call means the *round trip* did not confirm, not that the flag is known to still be
   * set, but the safe assumption is that it may still be blocking every external OpenAI-shaped
   * gateway client with 503s. Surfaced globally (not just in the Benchmark view) since it affects
   * clients outside the app entirely. Driven purely from the retrier's `onStuckChange` callback
   * (see `benchmarkExclusiveRetrier`); never set directly. */
  let benchmarkExclusiveStuck = $state(false);
  /** Non-null while a background retry loop for a stuck exclusive-release is running, so a
   * second stuck run cannot spawn a duplicate loop racing the first — the retry/backoff logic
   * itself lives in the pure, tested `benchmark-exclusive-retry` module. */
  let benchmarkExclusiveRetrier: ExclusiveReleaseRetrier | null = null;
  /** Bumped by every start/resume attempt right before it ever touches `setBenchmarkExclusive`
   * (whether or not that acquire ultimately succeeds — a rejected acquire call can still have
   * landed server-side), so cleanup and any retrier it spawns can tell "am I still the run
   * responsible for releasing this?" See `finishBenchmarkExecution`'s docstring. Plain variable,
   * not `$state`: nothing reads it reactively, only compares it inside cleanup/retry closures. */
  let benchmarkExclusiveGeneration = 0;
  /** Set when a detached run/resume execution settles with anything the UI needs to surface:
   * a hard `!outcome.ok` failure, or an `ok: true` outcome whose `result.status ===
   * 'recovery_required'` — a durability write failed mid-run and the run is now stuck needing a
   * manual Resume. Neither case is visible from `startBenchmarkPreviewRun`/
   * `resumeBenchmarkPreviewRun`'s own return value, since both return as soon as the run is
   * confirmed under way, before the run itself has finished. Cleared at the start of the next
   * start/resume attempt so a stale error doesn't linger across an unrelated later run. */
  let benchmarkRunError = $state<string | null>(null);

  /** Thin wrapper around the pure `computeResidentCapFloor`, supplying this page's live
   * filtered resident pool entries and `modelPriorities`. See that function's docstring for why
   * it must be called fresh on every push rather than cached. */
  function residentCapFloorFor(ownAliases: readonly string[]): number {
    return computeResidentCapFloor(loadedPoolEntries, modelPriorities, ownAliases);
  }

  /** Pins each target alias so pool eviction cannot unload it mid-run. Overlays onto the user's
   * *actual* configured priorities (`modelPriorities`, the source of truth `pushMemorySettings`
   * already sends) rather than `state.models[*].priority`, which does not exist on `ModelInfo` —
   * reading it would silently treat every model as 'normal' and could clobber a user's real
   * 'low'/'pinned' choices for models outside the benchmark.
   *
   * The lease mechanics (record-before-ack, retry-once restore) live in the pure, tested
   * `benchmark-priority-lease` module; this function only wires it to `pushMemorySettings`. */
  async function pinBenchmarkTargets(aliases: string[]): Promise<{ ok: true } | { ok: false; error: string }> {
    // Must not overlap a still-in-flight restore from a prior run's unpin (fire-and-forget from
    // `finishBenchmarkExecution`) -- see `pendingPriorityRestore`'s docstring for why a stale
    // restore landing after this push would silently clear this run's own pins. Bounded, not
    // `join()`: that restore's own `applyMemorySettings` call has no IPC deadline (timing out
    // after dispatch would not stop the native work), so an unconditional wait here could hang
    // forever -- and by the time this runs, `benchmarkExclusive` is already held and this run's
    // slot already reserved, leaving Stop/recovery fenced and every external gateway client
    // 503ing with no way out. Giving up and failing this attempt (which releases what it already
    // took, via the normal `!ok` cleanup path below) is far better than hanging alongside it.
    const restored = await pendingPriorityRestore.joinWithTimeout(BENCHMARK_PRIORITY_RESTORE_JOIN_TIMEOUT_MS);
    if (!restored) {
      return {
        ok: false,
        error: 'A previous run\'s priority restore has not confirmed yet; refusing to start a new run until it settles.',
      };
    }
    // Set before acquiring the lease: `acquirePriorityLease` invokes `push` (and therefore
    // `pushMemorySettings`) synchronously, so the floor must already be in place for that very
    // first push, not only for later ones. Sized to the exact headroom this run needs: the
    // suite's own distinct target aliases (which we are about to pin) *plus* any other alias
    // already resident and pinned to a priority other than this run's own — a model the user
    // separately chose to keep loaded via Monitor/Settings. Both sets are un-evictable once this
    // pin takes effect, so both must fit under the cap; anything else already resident is a
    // 'normal'/'low' entry the sweep can still reclaim to make room, so it is deliberately not
    // counted here. See `overlayResidentCapFloor`'s docstring for why merely covering the
    // suite's own count is not enough.
    // A fresh read, not the last poll's cache: `state.pool` can lag a gateway autoload that
    // pinned/loaded some other alias moments ago, which would otherwise undercount the floor
    // below and reproduce the very rejection this exists to prevent. This narrows, but cannot
    // close, that window — the sidecar's own admission check is still the last line of defense
    // for anything pinned between this read and the push below.
    try {
      await refreshCatalogModels();
    } catch (e) {
      appendAppLog(`Benchmark: could not refresh pool state before pinning (${(e as any)?.message || e})`, 'warn');
    }
    const floor = residentCapFloorFor(aliases);
    // The sidecar clamps `maxResident` to 1-32 (see `normalizeEvictionConfig` in
    // sidecar/pool-eviction.js). Pushing a floor above that would silently get clamped back down
    // server-side, so the cap would end up smaller than this run actually needs — surfacing much
    // later as an opaque "model limit reached" admission failure instead of here, where the real
    // cause (too many pinned-resident aliases for this run to fit) is known. This is only an
    // up-front sanity check against the floor as it stands right now; `pushMemorySettings`
    // recomputes it fresh on every later push, so a priority change made after this point that
    // pushes the *live* floor above 32 will still resolve, however it resolves, in the sidecar's
    // own clamped-cap behavior rather than here.
    if (floor > 32) {
      return {
        ok: false,
        error: `This run needs ${floor} resident models pinned at once (its own ${aliases.length} target${aliases.length === 1 ? '' : 's'} plus ${floor - aliases.length} already pinned elsewhere), which exceeds the 32-model limit the service supports.`,
      };
    }
    const lease = acquirePriorityLease(aliases, (pinnedAliases) =>
      pushMemorySettings({ throwOnError: true, pinnedAliasesOverride: pinnedAliases }),
    );
    // Adopted synchronously (not after awaiting `lease.ack`) so any *other* concurrent
    // pushMemorySettings call — from here or from an unrelated Settings/Monitor edit made while
    // the run is active — already overlays this pin. See pushMemorySettings' pinnedAliasesOverride.
    benchmarkPinnedAliases = lease.pinnedAliases;
    const result = await lease.ack;
    if (!result.ok) {
      appendAppLog(`Benchmark: could not pin target priorities: ${result.error}`, 'warn');
    }
    return result;
  }

  /** Restores the sidecar's priority map to exactly what the user has configured, once the
   * lease's retry-once restore also fails to settle within acceptable certainty. See
   * `pinBenchmarkTargets` for why the lease mechanics themselves live in a separate module. */
  async function unpinBenchmarkTargets(): Promise<void> {
    // Nothing to clear explicitly here: `releasePriorityLease` pushes `pinnedAliases: []`, and
    // `pushMemorySettings` (via `residentCapFloorFor([])`) resolves that to a floor of 0 for this
    // very push, mirroring the pin side's own restore-the-real-cap behavior.
    const lease = releasePriorityLease(benchmarkPinnedAliases, (pinnedAliases) =>
      pushMemorySettings({ throwOnError: true, pinnedAliasesOverride: pinnedAliases }),
    );
    if (!lease) return;
    benchmarkPinnedAliases = lease.pinnedAliases;
    pendingPriorityRestore.track(lease.ack);
    const result = await lease.ack;
    if (!result.ok) {
      appendAppLog(
        `Benchmark: could not restore model priorities after the run finished (${result.error}). A benchmark target may still be pinned — check Monitor.`,
        'warn',
      );
    }
  }

  /**
   * Constructed once per run, immediately after `setBenchmarkExclusive(true)` resolves (see
   * `startBenchmarkPreviewRun`/`resumeBenchmarkPreviewRun`), so `getSidecarGeneration()` here is
   * the exact generation that received this run's exclusive fence and (shortly after) its
   * priority pins. Every later host call is guarded against that generation having since changed
   * -- a crash/respawn at any point (between targets, mid-load, between attempts) is transparent
   * to `sdk.ts` callers (it silently re-inits and carries on against the new process), so without
   * this the run would keep going with none of its exclusivity/pin/loaded-target guarantees still
   * holding, and a load that happens to resolve the same variant on the new process would look
   * indistinguishable from a healthy run. `sdk.ts`'s own per-call generation checks (e.g.
   * `loadModel`) only prove no replacement happened *during* that one call; they say nothing about
   * a replacement that already happened before it started, which is exactly the gap here.
   */
  function benchmarkHost(): BenchmarkLifecycleHost {
    const boundGeneration = getSidecarGeneration();
    const assertBoundGeneration = () => assertBenchmarkGeneration(getSidecarGeneration(), boundGeneration);
    return {
      loadModel: async (alias, variantId) => {
        assertBoundGeneration();
        const result = await sdkLoadModel({ alias }, undefined, variantId ?? undefined);
        assertBoundGeneration();
        const loaded = result && typeof result === 'object' ? (result as { variantId?: unknown }).variantId : null;
        return typeof loaded === 'string' && loaded.length > 0 ? loaded : null;
      },
      pinAliases: async (aliases) => {
        assertBoundGeneration();
        const pinned = await pinBenchmarkTargets(aliases);
        if (!pinned.ok) throw new Error(pinned.error);
      },
      unpin: unpinBenchmarkTargets,
      chatCompletion: async (alias, messages, opts) => {
        assertBoundGeneration();
        const res = await chatCompletion(alias, messages, opts);
        assertBoundGeneration();
        return res;
      },
    };
  }

  /** Tracks whichever `setBenchmarkExclusive(false)` IPC call this module has in flight -- the
   * initial attempt in `attemptReleaseBenchmarkExclusive`, and every one of the background
   * retrier's own retry attempts. `startBenchmarkPreviewRun`/`resumeBenchmarkPreviewRun` join
   * this before ever acquiring a new generation: without it, a release that is still awaiting a
   * sidecar respawn/re-init (see `sdk.ts`'s `sendInternal`) can lose a race against a newer run's
   * `true` acquire dispatched moments later, reopening the gateway mid-benchmark -- see "Prevent
   * stale release from reopening gateway after a newer acquire". `benchmarkRunInFlight` already
   * keeps the *caller's own* first release attempt from ever overlapping a new run (it is awaited
   * before that flag clears), so in practice this only ever has something to join when the
   * caller's own attempt already failed and the background retrier's own release call is
   * mid-flight. See `pending-call-tracker.ts` for the (tested) tracking mechanics. */
  const pendingExclusiveRelease = createPendingCallTracker();

  /** Tracks whichever priority-restore acknowledgement (`releasePriorityLease`'s `ack`, sent by
   * `unpinBenchmarkTargets`) this module has in flight. `pinBenchmarkTargets` joins this before
   * ever sending a new run's priority-pin push: `unpinBenchmarkTargets` is now fire-and-forget
   * from `finishBenchmarkExecution` (see its docstring — `applyMemorySettings` has no IPC
   * deadline and must not block gateway release or `benchmarkRunInFlight`'s clearing), so without
   * this join a still in-flight restore for a *previous* run's targets could reach the sidecar
   * after a new run's pin push and silently clear it — the priority map is a full replace, not a
   * merge (see `installModelPriorities`), so a stale restore lands as an unconditional unpin of
   * whatever is currently pinned. This is the same race Round 26 closed for the exclusive-gateway
   * lease, applied here to the priority-lease side. */
  const pendingPriorityRestore = createPendingCallTracker();
  /** Bound for `pendingPriorityRestore.joinWithTimeout` in `pinBenchmarkTargets`. Generous enough
   * that a merely slow (but completing) sidecar reply never trips it, but finite so a genuinely
   * stuck restore fails this attempt instead of hanging it -- see that call site's comment. */
  const BENCHMARK_PRIORITY_RESTORE_JOIN_TIMEOUT_MS = 20_000;
  /** Bound for `pendingExclusiveRelease.joinWithTimeout` in `attemptReleaseBenchmarkExclusive`.
   * Kept above `BENCHMARK_EXCLUSIVE_DRAIN_MS` (the sidecar's own 10s drain deadline for this same
   * command), so a release that is merely waiting out that normal server-side drain never trips
   * this client-side giveup. */
  const BENCHMARK_EXCLUSIVE_RELEASE_TIMEOUT_MS = 20_000;

  /** Single attempt to release exclusive gateway admission. Returns whether it is now confirmed
   * released; a rejected call (transport dispatch/timeout, not a sidecar-side failure — the
   * release direction has no failure branch once it reaches the sidecar) leaves the prior state
   * unconfirmed, so callers must not assume it succeeded. Bounded, not a plain `await releaseCall`:
   * `setBenchmarkExclusive` has no IPC deadline (see `ipc-deadlines.ts`), so an unconditional wait
   * here could hang `finishBenchmarkExecution`'s whole cleanup forever if the sidecar never
   * replies -- stranding `benchmarkRunInFlight` (and every recovery control gated on it) exactly
   * like the priority-restore join above. Giving up early does not abandon the call: it stays
   * tracked in `pendingExclusiveRelease` (a still-pending release is exactly what that tracker
   * exists to let a *later* run's own acquire wait for), and a `false` return here already drives
   * the existing stuck-release retrier/banner below, the same path used for an outright rejection. */
  async function attemptReleaseBenchmarkExclusive(): Promise<boolean> {
    const releaseCall = sdkSetBenchmarkExclusive(false);
    pendingExclusiveRelease.track(releaseCall);
    const settled = await pendingExclusiveRelease.joinWithTimeout(BENCHMARK_EXCLUSIVE_RELEASE_TIMEOUT_MS);
    if (!settled) {
      appendAppLog(
        'Benchmark: exclusive gateway release has not confirmed yet; continuing without waiting further. External clients may still be blocked until it confirms.',
        'warn',
      );
      return false;
    }
    try {
      await releaseCall;
      return true;
    } catch (e: any) {
      appendAppLog(
        `Benchmark: could not release exclusive gateway admission (${e?.message || e}). External clients may still be blocked.`,
        'warn',
      );
      return false;
    }
  }

  /** Manual retry surfaced from the stuck-release banner: delegates to the retrier's own
   * immediate attempt (see `benchmark-exclusive-retry.ts`), since the user is actively watching
   * rather than waiting for the next scheduled background tick. */
  async function retryBenchmarkExclusiveRelease(): Promise<void> {
    await benchmarkExclusiveRetrier?.retryNow();
  }

  /** Common cleanup once a run's execution has fully halted (completed/stopped/recovery), shared
   * by both start and resume so neither path can forget a step the other remembers.
   *
   * `generation` is the exclusivity-claim id the caller captured for *its own* run (see
   * `benchmarkExclusiveGeneration` at the call sites) before ever attempting acquire. Under
   * today's admission guard (`benchmarkRunInFlight` blocks a new Start/Resume until this exact
   * call reaches its own `finally`), the top-level generation check below can never actually
   * trip — it is a fail-safe against this invariant changing, not the active defense. The
   * defense that matters is the *retrier's* own `release` callback re-checking this same
   * generation at send time: its scheduled retries persist in the background well past this
   * function returning, and can legitimately span across a newer run claiming a later
   * generation. Releasing on a stale generation there would tear down that newer run's active
   * lease instead of anything this call actually owns.
   *
   * Priority/eviction restore (`unpinBenchmarkTargets`, via `applyMemorySettings`) and exclusive
   * gateway release are independent operations with no ordering dependency on each other —
   * `unpinBenchmarkTargets` already clears `benchmarkPinnedAliases` synchronously before this
   * function is ever called back into, so a slow *acknowledgement* of that restore cannot leave
   * the pin state itself inconsistent. But `applyMemorySettings` has no IPC deadline (see
   * `ipc-deadlines.ts` — unbounded by design, since timing out after dispatch would not stop the
   * native work and the caller could not know whether it took effect), so a genuinely stuck
   * restore can hang indefinitely. Awaiting it before release would leave `benchmarkExclusive`
   * true (every gateway client 503s) for as long as it hangs; awaiting it before `finally` would
   * also leave `benchmarkRunInFlight` blocking every recovery control for the same duration. Fire
   * it and let it finish (and log any failure) in the background instead of serializing on it. */
  async function finishBenchmarkExecution(generation: number): Promise<void> {
    try {
      benchmarkStopController = null;
      benchmarkActiveRunId = null;
      benchmarkKnownAttemptIds = null;
      void unpinBenchmarkTargets();
      if (generation !== benchmarkExclusiveGeneration) return;
      const released = await attemptReleaseBenchmarkExclusive();
      if (!released) {
        // A prior retrier could still be running (e.g. this is a second run started while the
        // first one's release was never confirmed) -- cancel it so its schedule cannot race a
        // freshly created one that starts its own backoff from the beginning.
        benchmarkExclusiveRetrier?.cancel();
        benchmarkExclusiveRetrier = createExclusiveReleaseRetrier(
          async () => {
            // Re-checked at send time, not just at creation time: this retrier can still be
            // waiting on a scheduled backoff tick when a later run claims a new generation.
            if (generation !== benchmarkExclusiveGeneration) return;
            const releaseCall = sdkSetBenchmarkExclusive(false);
            pendingExclusiveRelease.track(releaseCall);
            await releaseCall;
          },
          (stuck) => { benchmarkExclusiveStuck = stuck; },
        );
      }
    } finally {
      benchmarkRunInFlight = false;
    }
  }

  /** Shared classifier for a settled `startBenchmarkRun`/`resumeBenchmarkRun` outcome: surfaces
   * both a hard failure and a soft `recovery_required` halt (a durability write failed, but the
   * runner itself returned normally) to `benchmarkRunError` so the UI isn't limited to the app
   * log for either case. A `stopped` outcome carrying a `haltedError` means the runtime itself
   * cancelled or was lost — not that the user pressed Stop, which halts with no message — so
   * that case is surfaced too; a plain user-requested stop stays silent. */
  function recordBenchmarkOutcome(outcome: { ok: boolean; error?: string; result?: { status: string; haltedError?: string } }): void {
    if (!outcome.ok) {
      benchmarkRunError = outcome.error || 'Benchmark run failed';
      appendAppLog(`Benchmark run failed: ${outcome.error}`, 'error');
    } else if (outcome.result?.status === 'recovery_required') {
      benchmarkRunError = `Benchmark run needs recovery: ${outcome.result.haltedError || 'a durability write failed'}`;
      appendAppLog(`Benchmark run needs recovery: ${outcome.result.haltedError}`, 'error');
    } else if (outcome.result?.status === 'stopped' && outcome.result.haltedError) {
      benchmarkRunError = `Benchmark run halted unexpectedly: ${outcome.result.haltedError}`;
      appendAppLog(`Benchmark run halted unexpectedly: ${outcome.result.haltedError}`, 'error');
    }
  }

  type BenchmarkLifecycleOutcome = { ok: true; runId: string } | { ok: false; error: string };

  /** Best-effort reactive approximation of `otherInferenceInFlight()` for disabling the
   * Start/Resume controls proactively. Omits other-conversation streams (`streamsByConversation`
   * isn't a reactive rune) since this is UI feedback only — `otherInferenceInFlight()` at
   * admission time is the actual enforcement and does cover that case. */
  const otherInferenceActiveForUi = $derived(isStreaming || isDictating || dictationTranscribing || isTranscribing || isSummarizing || endpointSelfTestBusy);

  /** Counts explicit model-mutating operations (load/unload/delete/variant-switch/STT-load) and
   * model downloads in flight from Models/Monitor/chat-model-switch. `blockedByExclusivePoolRun()`
   * only blocks a
   * *new* mutation from starting once `benchmarkRunInFlight` is already true; it does nothing
   * about a mutation that started the instant before — e.g. the user clicks "Load" (admission
   * check passes, nothing is running yet), the load's IPC round-trip is still pending, and only
   * then does the user click Start. Benchmark admission checks this counter too, so a run that
   * would otherwise begin pinning/loading its own targets concurrently with that in-flight
   * mutation is rejected instead. Incremented synchronously (no `$state`, since every reader is
   * either this same synchronous admission check or another synchronous increment/decrement —
   * no rune-driven re-render needs to observe it). */
  let poolMutationsInFlight = 0;

  /** Wraps a model-mutating operation, or a model download, with the fence above: call at the
   * top of every Models/Monitor/chat-model-switch function that directly loads, unloads,
   * deletes, variant-switches, or downloads a pool entry, immediately after its own
   * `blockedByExclusivePoolRun()` check (that check keeps a *new* mutation from starting once a
   * benchmark is already running; this fence is what a benchmark's own admission check reads to
   * catch one already in flight). */
  function beginPoolMutation(): () => void {
    poolMutationsInFlight += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      poolMutationsInFlight -= 1;
    };
  }

  /** True while chat (any conversation, including ones navigated away from), dictation,
   * transcription, summarization, endpoint self-test, or an explicit model-mutating operation
   * (see `poolMutationsInFlight`) is actually dispatching against, or mutating, the shared
   * alias-keyed pool. Benchmark Start/Resume must check this — not just Arena — or a benchmark
   * can begin admission while other inference or a pool mutation is still in flight and contend
   * for the same pool mid-run. Checked once at admission time (mirrors the existing Arena check
   * below); the composer/editor controls also disable proactively via the `otherInferenceActive`
   * prop, but this function call is the actual enforcement. */
  function otherInferenceInFlight(): boolean {
    return streamsByConversation.size > 0 || isDictating || dictationTranscribing || isTranscribing || isSummarizing || poolMutationsInFlight > 0 || endpointSelfTestBusy;
  }

  /** Claimed before ever touching `setBenchmarkExclusive` -- see `finishBenchmarkExecution`'s
   * docstring for why even a rejected acquire call must still own this generation. Also retires
   * (cancels, clears the banner for) any still-running retrier from a *previous* run's failed
   * release: that release is now moot the instant a new run starts, since the new run's own
   * exclusivity claim supersedes it regardless of whether the old release itself ever gets
   * confirmed -- there is no reason to keep showing "could not release" once a newer run has
   * already re-claimed exclusivity. Without this, the stale retrier would eventually self-retire
   * on its own next tick and clear the banner anyway (see its generation check), but a user
   * starting a new run would see a stuck banner describing a run that no longer exists for up to
   * that whole delay in the meantime. */
  function claimNextBenchmarkExclusiveGeneration(): number {
    benchmarkExclusiveGeneration += 1;
    if (benchmarkExclusiveRetrier) {
      benchmarkExclusiveRetrier.cancel();
      benchmarkExclusiveRetrier = null;
      benchmarkExclusiveStuck = false;
    }
    return benchmarkExclusiveGeneration;
  }

  /**
   * Waits out a prior exclusive-gateway release before a new run may acquire one.
   *
   * `setBenchmarkExclusive` has no IPC deadline, so a plain `join()` can sit forever. The
   * in-flight flag is already set, which is what stops a second Start from acquiring during
   * the wait. On timeout this returns an error and resumes the same retrier instead of
   * claiming a generation: claiming here would cancel that retrier, and
   * `finishBenchmarkExecution` would send another release for a lease this attempt never took.
   *
   * Pause and `joinUntilIdle` exist because a scheduled retry, or the stuck-banner Retry now
   * button, can track a new `setBenchmarkExclusive(false)` during the wait. A snapshot
   * `joinWithTimeout` can then return while that newer release is still in flight.
   * `claimNextBenchmarkExclusiveGeneration` cancels future timers but not an IPC already
   * sent, so that `false` can reach the sidecar after this run's acquire and clear gateway
   * exclusivity. The retrier stays paused when the drain settles — the caller claims next,
   * and that `cancel()` retires it. Resuming on the settled path would reopen the race
   * before the claim. A timeout or a thrown join resumes the same instance so retries are
   * not left paused forever.
   */
  async function waitForPriorExclusiveRelease(): Promise<string | null> {
    const retrier = benchmarkExclusiveRetrier;
    retrier?.pause();
    let settled = false;
    try {
      settled = await pendingExclusiveRelease.joinUntilIdle(BENCHMARK_EXCLUSIVE_RELEASE_TIMEOUT_MS);
      if (settled) return null;
      retrier?.resume();
      const error = 'The previous benchmark has not confirmed it released exclusive gateway admission. Wait for that release before starting another run.';
      appendAppLog(`Benchmark: ${error}`, 'warn');
      return error;
    } finally {
      if (!settled) retrier?.resume();
    }
  }

  /**
   * Prepares the run row (so the id is known and Stop is live) then executes in a detached
   * promise. `startBenchmarkRun` does not resolve until the schedule halts; blocking the
   * caller on that would leave the progress UI with no Stop button until the run was over.
   */
  async function startBenchmarkPreviewRun(suite: BenchmarkSuite): Promise<BenchmarkLifecycleOutcome> {
    if (benchmarkRunInFlight) return { ok: false, error: 'A benchmark run is already active.' };
    // Model Arena (Quick Compare) explicitly loads/unloads pool entries for the same alias-keyed
    // pool a benchmark run pins and dispatches against — pinning only blocks eviction, not those
    // explicit operations. Admission must be mutually exclusive in both directions or the two
    // features can replace/unload each other's models mid-run. See runComparison's matching guard.
    if (isComparing || comparePreparing) return { ok: false, error: 'An Arena run is already active.' };
    if (otherInferenceInFlight()) {
      return { ok: false, error: 'Chat, dictation, transcription, summarization, or endpoint self-test is in progress — finish or stop it before starting a benchmark.' };
    }
    benchmarkRunInFlight = true;
    benchmarkRunError = null;
    const releasePending = await waitForPriorExclusiveRelease();
    if (releasePending) {
      benchmarkRunInFlight = false;
      return { ok: false, error: releasePending };
    }
    // Only after the prior release has settled. Claiming earlier cancels the retrier for a
    // release that has not confirmed.
    const myExclusiveGeneration = claimNextBenchmarkExclusiveGeneration();
    try {
      try {
        await sdkSetBenchmarkExclusive(true);
      } catch (e: any) {
        await finishBenchmarkExecution(myExclusiveGeneration);
        return { ok: false, error: e?.message || 'Could not take exclusive gateway admission for the benchmark' };
      }
      const started = await startBenchmarkSession(suite, benchmarkHost());
      if (!started.ok) {
        await finishBenchmarkExecution(myExclusiveGeneration);
        return started;
      }
      benchmarkStopController = started.execution.stopController;
      benchmarkActiveRunId = started.execution.runId;
      benchmarkKnownAttemptIds = started.execution.knownAttemptIds;
      started.execution.done
        .then(recordBenchmarkOutcome)
        .catch((e: any) => recordBenchmarkOutcome({ ok: false, error: e?.message || String(e) }))
        .finally(() => { void finishBenchmarkExecution(myExclusiveGeneration); });
      return { ok: true, runId: started.execution.runId };
    } catch (e: any) {
      await finishBenchmarkExecution(myExclusiveGeneration);
      return { ok: false, error: e?.message || String(e) };
    }
  }

  /** Resume already knows its run id up front (the caller supplies it), so — unlike start —
   * there is no id-discovery step; it can return as soon as the run is confirmed under way. */
  async function resumeBenchmarkPreviewRun(runId: string): Promise<BenchmarkLifecycleOutcome> {
    if (benchmarkRunInFlight) return { ok: false, error: 'A benchmark run is already active.' };
    // See startBenchmarkPreviewRun: benchmark and Arena admission must be mutually exclusive.
    if (isComparing || comparePreparing) return { ok: false, error: 'An Arena run is already active.' };
    if (otherInferenceInFlight()) {
      return { ok: false, error: 'Chat, dictation, transcription, summarization, or endpoint self-test is in progress — finish or stop it before resuming a benchmark.' };
    }
    benchmarkRunInFlight = true;
    benchmarkRunError = null;
    const releasePending = await waitForPriorExclusiveRelease();
    if (releasePending) {
      benchmarkRunInFlight = false;
      return { ok: false, error: releasePending };
    }
    // See startBenchmarkPreviewRun: claim the generation only after the prior release settles.
    const myExclusiveGeneration = claimNextBenchmarkExclusiveGeneration();
    try {
      try {
        await sdkSetBenchmarkExclusive(true);
      } catch (e: any) {
        await finishBenchmarkExecution(myExclusiveGeneration);
        return { ok: false, error: e?.message || 'Could not take exclusive gateway admission for the benchmark' };
      }
      const started = await resumeBenchmarkSession(runId, benchmarkHost());
      if (!started.ok) {
        await finishBenchmarkExecution(myExclusiveGeneration);
        return started;
      }
      benchmarkStopController = started.execution.stopController;
      benchmarkActiveRunId = started.execution.runId;
      benchmarkKnownAttemptIds = started.execution.knownAttemptIds;
      started.execution.done
        .then(recordBenchmarkOutcome)
        .catch((e: any) => recordBenchmarkOutcome({ ok: false, error: e?.message || String(e) }))
        .finally(() => { void finishBenchmarkExecution(myExclusiveGeneration); });
      return { ok: true, runId: started.execution.runId };
    } catch (e: any) {
      await finishBenchmarkExecution(myExclusiveGeneration);
      return { ok: false, error: e?.message || String(e) };
    }
  }

  /** Stop is admission-only (see `createStopController`'s contract): it prevents the *next*
   * dispatch, not an in-flight one. Any attempt already dispatched when this is called may still
   * complete and be recorded — Flint never claims otherwise. */
  function stopBenchmarkPreviewRun(): void {
    benchmarkStopController?.stop();
  }

  // UI: keyboard shortcut help modal
  let showShortcutsHelp = $state(false);

  // Chat state
  let selectedModelAlias = $state("");
  let selectedModel: any = $state(null);
  let chatClient: any = $state(null);
  let chatMessages = $state<any[]>([]);
  let messageTimestampNow = $state(Date.now());
  let messageTimestampRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let chatInput = $state("");
  let isStreaming = $state(false);
  /** id of the assistant message currently receiving deltas for the visible thread, if any. */
  let activeStreamAssistantId = $state<string | null>(null);
  /** In-flight generations keyed by the conversation they belong to, not the visible thread. */
  const streamsByConversation = new Map();

  function syncVisibleStreaming() {
    const stream = threadLoadedFor ? streamsByConversation.get(threadLoadedFor) : undefined;
    isStreaming = !!stream;
    activeStreamAssistantId = stream?.assistantId ?? null;
  }

  function abortStreamFor(conversationId: string | null) {
    if (!conversationId) return;
    const stream = streamsByConversation.get(conversationId);
    if (!stream) return;
    stream.controller.abort();
    if (stream.requestId != null) {
      void cancelChatRequest(stream.requestId).catch(() => {});
    }
    streamsByConversation.delete(conversationId);
    if (abortController === stream.controller) {
      abortController = null;
      activeStreamRequestId = null;
    }
    syncVisibleStreaming();
  }
  let systemPrompt = $state("You are a helpful assistant.");

  // Context management (important for local models - controls token usage)
  // We keep *all* messages for display/history, but only send a sliding window to the model.
  let contextTurns = $state(12); // number of recent turns (user+assistant pairs) to include

  // Whether to show the complete uncondensed thread (for reading full history)
  let showFullHistory = $state(false);
  let webToolsEnabled = $state(false);

  // Generation parameters (Playground: learning how sampling settings affect model output).
  // Foundry Local's catalog reports no per-model defaults today, so these are Flint's own.
  let temperature = $state(0.7);
  let maxTokens = $state(DEFAULT_APP_SETTINGS.maxTokens);
  let topP = $state(1);
  let topK = $state(50);
  let frequencyPenalty = $state(0);
  let presencePenalty = $state(0);
  // `null` means "no seed" (non-deterministic generation) -- see conversation-settings.ts.
  let randomSeed: number | null = $state(null);

  /**
   * The application-level baseline a conversation inherits from when it stores no override.
   *
   * The four variables above are the *effective* values for the conversation currently loaded.
   * This is the separate record of the defaults they resolve against — without it an absent
   * conversation key would inherit whatever the previously selected conversation happened to
   * leave in those variables. It is what `persistChat` writes to the application settings blob,
   * under the same key names as before, so an older build rolls back to exactly these values.
   *
   * It is deliberately not updated when the user changes a setting inside a chat: that change
   * belongs to the chat. Moving the baseline under every inheriting conversation at the same
   * time is a different operation.
   */
  let appSettingDefaults = $state<AppSettingDefaults>({ ...DEFAULT_APP_SETTINGS });
  // The mark on the loaded blob. A newer build's integer stays; an unmarked blob writes this build's.
  let appMaxTokensGeneration = $state(MAX_TOKENS_DEFAULT_GENERATION);

  // Collapsible left sidebar
  let sidebarCollapsed = $state(false);
  // Absent from older settings, so existing installs start collapsed.
  let conversationListCollapsed = $state(true);

  // Theme: light or dark
  let theme = $state<'light' | 'dark'>('dark');

  let abortController: AbortController | null = $state(null);
  let activeStreamRequestId: number | null = $state(null);
  let attachedImages: string[] = $state([]); // array of base64 data urls for vision
  let attachedTextFiles: TextFilePart[] = $state([]);
  let imageProcessingCount = $state(0);
  let textAttachmentProcessingCount = $state(0);
  let attachmentNotice = $state("");
  // Bumped when the composer's attachments are cleared, so a notice from an admission that
  // started before the clear (or the send that cleared it) is never published afterwards.
  let attachmentNoticeEpoch = 0;
  let attachmentAdmissionsInFlight = 0;
  // Admissions still reading file heads; their files are not yet counted as preparing, so
  // send must wait for them too or it would clear the composer and discard them.
  let attachmentClassifications = $state({ generation: 0, count: 0 });
  let imageAttachmentEpoch = 0;
  // Bumped only by an explicit clear or send. Losing vision capability also bumps
  // imageAttachmentEpoch; admission must tell the two apart, because a capability change is
  // reported to the user while a clear is not.
  let imageClearEpoch = 0;
  let textAttachmentEpoch = 0;
  let textFileInput: HTMLInputElement | undefined = $state();

  // URL-fetch (Option A web fetch): pending URL chips and their fetched content
  const MAX_URL_CONTEXTS = 4;
  const MAX_URL_CONTEXT_CHARS = 20_000;
  let pendingUrlFetches: {
    url: string;
    attempt: number;
    status: 'pending' | 'fetching' | 'done' | 'error';
    finalUrl?: string;
    title?: string;
    text?: string;
    truncated?: boolean;
    imageUrl?: string;
    error?: string;
  }[] = $state([]);
  let isFetchingUrl = $state(false);

  let webToolsCallingUnsupported = $derived(
    catalogModelForEndpointId(state.models, selectedModelAlias || "")?.supportsToolCalling === false,
  );

  // Proper vision capability detection based on model metadata (not just alias name).
  // We gate multi-image UI on the *selected* model being vision-capable.
  // This follows the sprint plan: "only show attach controls when the selected model has vision capability".
  // We do NOT require the model to already be "loaded" in the pool — attaching images
  // is allowed for vision models; the send path will ensure it's loaded via the pool.
  let isVisionModel = $derived.by(() => {
    if (!selectedModelAlias) return false;
    const model = state.models.find((m: any) => m.alias === selectedModelAlias);
    if (!model) return false;
    const tags = getModelTags(selectedModelAlias, model.info);
    return tags.includes('vision');
  });

  // The file picker admits text and (with a vision model) images, so it is full only when
  // every category it could fill is.
  let composerAttachmentsFull = $derived(
    attachedTextFiles.length >= MAX_ATTACHED_TEXT_FILES
      && (!isVisionModel || attachedImages.length >= MAX_ATTACHED_IMAGES),
  );

  // Auto-clear images if user switches away from a vision model
  $effect(() => {
    if (!isVisionModel) {
      // Keep the effect dependent only on vision capability; resetting attachment state reads
      // and writes reactive values that must not trigger another run.
      untrack(() => {
        imageAttachmentEpoch += 1;
        imageProcessingCount = 0;
        if (attachedImages.length > 0) attachedImages = [];
      });
    }
  });

  // Personas (system prompt presets)
  let customPersonas = $state<Persona[]>([]);
  let showPersonaMenu = $state(false);
  let showPersonaManager = $state(false);
  let managerNewName = $state("");
  let managerNewPrompt = $state("");
  let editingPersona: Persona | null = $state(null);

  // Playground generation-parameters panel (temperature/maxTokens/topP/topK/penalties/seed), collapsed by default
  let showGenParamsPanel = $state(false);

  // For positioning the persona dropdown (fixed to escape scrollers)
  let personaBtnEl: HTMLButtonElement | null = $state(null);
  let personaMenuPos = $state({ top: 0, left: 0 });
  let personaMenuDirection = $state<'up' | 'down'>('down');

  // Derived list + current model context for recommendations
  const allPersonas = $derived(getAllPersonas(customPersonas));
  let currentModelTags = $derived(
    selectedModelAlias
      ? getModelTags(selectedModelAlias, state.models.find((m) => m.alias === selectedModelAlias)?.info)
      : ["general"]
  );

  // Sorted personas: highest match score first, then predefined/custom order
  const sortedPersonasForUI = $derived(
    [...allPersonas].sort((a, b) => {
      const sa = scorePersonaForModel(a, currentModelTags);
      const sb = scorePersonaForModel(b, currentModelTags);
      if (sb !== sa) return sb - sa;
      const ia = PREDEFINED_PERSONAS.findIndex((p) => p.id === a.id);
      const ib = PREDEFINED_PERSONAS.findIndex((p) => p.id === b.id);
      return ia - ib;
    })
  );

  const currentPersonaName = $derived(
    allPersonas.find((p) => p.prompt.trim() === systemPrompt.trim())?.name || ""
  );

  // Live context for inference (trimmed)
  const inferenceMessages = $derived(getMessagesForInference());
  const estimatedContextTokens = $derived(estimateTokensForMessages(inferenceMessages));

  const contextUsagePercent: number | null = $derived.by(() => {
    if (!currentModelContextLength || estimatedContextTokens <= 0) return null;
    return Math.min(100, Math.round((estimatedContextTokens / currentModelContextLength) * 100));
  });

  // === Step 1: Real context length from model metadata ===
  const currentModelInfo = $derived(
    state.models.find((m: ModelInfo) => m.alias === selectedModelAlias)?.info || null
  );
  const currentModelContextLength: number | null = $derived(
    currentModelInfo?.contextLength ?? currentModelInfo?.maxContext ?? null
  );
  const currentModelFamily: string | null = $derived(currentModelInfo?.family ?? null);

  // Rough recommended turns based on context length (very conservative); see
  // src/lib/context-turns.ts for the extracted, unit-tested math.
  const recommendedMaxTurns: number = $derived.by(() => recommendedMaxTurnsFor(currentModelContextLength));

  // === Step 4: Per-model defaults ===
  // When model changes, optionally suggest or apply a good default
  $effect(() => {
    if (!selectedModelAlias || !currentModelContextLength) return;

    // Only auto-apply reasonable default if user hasn't manually set a very high value
    // or on first selection for this chat
    const sensible = recommendedMaxTurns;
    if (sensible && contextTurns > sensible * 1.5) {
      // User had a high value from a previous larger model — don't aggressively lower it
    } else if (contextTurns !== sensible && Math.abs(contextTurns - sensible) > 2) {
      // Gently sync to recommended (only if quite different)
      // We keep this conservative: user can override with the dropdown
    }
  });

  // === Auto-summary on threshold (yellow/red area) ===
  // Trigger automatically when context usage enters the yellow-to-red zone (>= 75%)
  let lastAutoSummaryCount = 0;
  $effect(() => {
    const percent = contextUsagePercent;
    if (!percent || isStreaming || !state.ready) return;
    if (percent < 75) return;  // yellow/red threshold
    if (benchmarkRunInFlight) return;  // avoid contending with benchmark inference

    const currentLen = chatMessages.length;
    // Avoid repeating too soon
    if (currentLen - lastAutoSummaryCount < 6) return;

    const hasRecentSummary = chatMessages.slice(-8).some((m: any) => m.isSummary);
    if (hasRecentSummary) return;

    // Auto compact (preserves the full original thread)
    lastAutoSummaryCount = currentLen;
    statusMessage = "Context usage high — auto-summarizing older turns...";
    compactConversationWithSummary(Math.max(4, Math.floor(contextTurns / 2)))
      .catch(() => {})
      .finally(() => {
        if (statusMessage.includes('auto-summarizing')) {
          statusMessage = "Auto-compacted. Toggle 'Full thread' to read everything.";
        }
      });
  });

  function applyRecommendedContext() {
    if (recommendedMaxTurns) {
      // Committed, unlike the automatic clamp that uses the same value: the user pressed a
      // button, so this is a choice about this chat and must survive switching away from it.
      commitChatSettings({ contextTurns: recommendedMaxTurns });
      statusMessage = `Context set to recommended ${recommendedMaxTurns} turns for this model`;
    }
  }

  // Close persona menu when clicking elsewhere
  $effect(() => {
    if (!showPersonaMenu) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".persona-control")) {
        showPersonaMenu = false;
      }
    };
    document.addEventListener("click", handler, { capture: true });
    return () => document.removeEventListener("click", handler, { capture: true });
  });

  // Position persona menu (fixed) when opened, and close on scrolls to avoid stale positions vs scrollbars
  $effect(() => {
    if (!showPersonaMenu) return;

    queueMicrotask(positionPersonaMenu);

    const closeOnScroll = (e: Event) => {
      // Don't close when scrolling inside the menu's own item list
      if ((e.target as HTMLElement)?.closest?.('.persona-menu')) return;
      showPersonaMenu = false;
    };
    const repositionOnResize = () => {
      positionPersonaMenu();
    };

    // Capture phase to catch scrolling inside any child scroll containers (messages, content, etc.)
    document.addEventListener("scroll", closeOnScroll, true);
    window.addEventListener("resize", repositionOnResize);

    return () => {
      document.removeEventListener("scroll", closeOnScroll, true);
      window.removeEventListener("resize", repositionOnResize);
    };
  });

  let messagesContainer = $state<HTMLDivElement | null>(null);

  // Audio state
  let isRecording = $state(false);
  let audioBlob = $state<Blob | null>(null);
  let transcription = $state("");
  let transcriptionSegments = $state<TranscriptSegment[]>([]);
  let transcriptionGaps = $state<TranscriptGap[]>([]);
  let emptyRecognitionRanges = $state<TranscriptRange[]>([]);
  let overlapOnlyRanges = $state<TranscriptRange[]>([]);
  let showTimestampedTranscript = $state(true);
  let isTranscribing = $state(false);
  let transcriptionProgress = $state<{ current: number; total: number } | null>(null);
  let transcriptionLanguage = $state("auto");
  let mediaRecorder: MediaRecorder | null = null;
  let audioChunks: Blob[] = [];

  // Dictation state (push-to-talk into chat input)
  let isDictating = $state(false);
  let dictationInterim = $state('');
  let dictationChunks: Blob[] = [];
  let dictationMediaRecorder: MediaRecorder | null = null;
  let dictationStream: MediaStream | null = null;
  // Session that currently owns the rolling-transcription pass (0 = free). A session id rather
  // than a boolean so a stale pass cannot release the current session's lock.
  let rollingOwner = 0;
  // Monotonic id for the current dictation recording; see toggleDictation.
  let dictationSession = 0;
  // Count of rolling + final dictation transcription requests currently dispatched — a counter
  // rather than a boolean because the rolling pass and the final `onstop` transcription can
  // overlap (the final request doesn't wait for or cancel an in-flight rolling one), and either
  // could settle first; a shared boolean would clear while the other request is still in flight.
  // Distinct from `isDictating` (recording), since the final transcription fires *after*
  // `isDictating` is cleared in the recorder's `onstop` handler. Benchmark admission needs to
  // see this window too, or a benchmark could start while dictation's own STT call is in flight.
  let dictationTranscribingCount = $state(0);
  const dictationTranscribing = $derived(dictationTranscribingCount > 0);
  // True while `compactConversationWithSummary` has an actual chatCompletion request in flight
  // (not merely while its guard checks run) — same reason as `dictationTranscribing`. Guarded
  // against re-entrancy at the top of the function, so this can stay a plain boolean.
  let isSummarizing = $state(false);
  let sttModels = $state<ModelInfo[]>([]);
  let selectedSTTModelAlias = $state("");
  // Tracks the alias of a model explicitly loaded into the audio lane via
  // useSTTModelForAudio(). Used to prevent audio-lane loads from blocking chat.
  let audioLaneModelAlias = $state("");

  const selectedChatModel = $derived(state.models.find((m: any) => m.alias === selectedModelAlias));
  const canUseDirectChat = $derived(isDev && !!chatClient);
  const canDispatchChat = $derived(state.ready || canUseDirectChat);
  const selectedModelSupportsChat = $derived(
    !selectedModelAlias || (selectedChatModel ? modelSupportsChat(selectedChatModel) : true)
  );

  /** Loaded chat-capable models (pool), preferred for auto-select and picker. */
  const loadedChatModels = $derived(
    state.models.filter((m: any) => m.isLoaded && modelSupportsChat(m)),
  );

  /** All models currently in the runtime pool (alias + exact variant). */
  const loadedPoolEntries = $derived(
    (state.pool || []).filter((entry) => entry?.alias && isPoolEntryResident(entry)),
  );

  function shortPoolVariantLabel(variantId: string | null | undefined): string {
    if (!variantId) return "default";
    const base = String(variantId).split(":")[0] || String(variantId);
    const parts = base.split("-");
    // e.g. ...-cuda-gpu or ...-generic-cpu
    return parts.slice(-2).join("-") || base;
  }

  function poolEntryTooltip(entry: { alias: string; variantId?: string; isLoaded?: boolean | null }): string {
    const lines = [
      `Alias: ${entry.alias}`,
      `Variant: ${entry.variantId || "(default / unknown)"}`,
      `Status: ${entry.isLoaded === true ? "Loaded" : entry.isLoaded === false ? "Evicted" : "Active"}`,
      "Running locally via Foundry Local",
    ];
    const model = state.models.find((m: ModelInfo) => m.alias === entry.alias);
    if (model) {
      const v = entry.variantId
        ? ((model as any).variants || []).find((x: any) => x.id === entry.variantId)
        : null;
      const device = v?.deviceType || model.info?.runtime?.deviceType || model.info?.info?.runtime?.deviceType;
      const ep = v?.executionProvider || model.info?.runtime?.executionProvider || model.info?.info?.runtime?.executionProvider;
      const size = v?.fileSizeMb ?? parseModelSizeMb(model);
      if (device) lines.push(`Device: ${device}`);
      if (ep) lines.push(`EP: ${ep}`);
      if (size) lines.push(`Size: ~${Math.round(Number(size))} MB`);
    }
    if (selectedModelAlias === entry.alias) {
      lines.push("Selected for chat");
    }
    return lines.join("\n");
  }
  /** Cached or loaded chat models shown in the chat header picker. */
  const chatPickerModels = $derived(
    state.models
      .filter((m: any) => modelSupportsChat(m) && (m.isLoaded || m.isCached))
      .slice()
      .sort((a: any, b: any) => {
        if (!!a.isLoaded !== !!b.isLoaded) return a.isLoaded ? -1 : 1;
        return String(a.alias).localeCompare(String(b.alias));
      }),
  );

  /**
   * True when the chat names a model the catalog does not offer.
   *
   * A conversation stores the model it was using, so it can now name one that has since been
   * deleted, or that never existed on this machine because the archive came from another one.
   * The picker has no option for it, so without saying anything the header would silently show
   * a blank selection while the chat still claimed that model.
   */
  const chatModelUnavailable = $derived.by(() => {
    if (!selectedModelAlias) return false;
    // An empty catalog means "not listed yet" as often as "nothing installed", so stay quiet
    // until there is something to compare against rather than accuse a model that is fine.
    if (state.models.length === 0) return false;
    const known = state.models.find((m: any) => m.alias === selectedModelAlias);
    // Catalog membership is not installation: a model can be listed and downloadable while
    // having no local weights, and it cannot answer in that state either.
    return !known || !(known.isCached || known.isLoaded);
  });

  // If an STT model was loaded via the main UI / top bar / Models list,
  // the Audio page should inherit it automatically as the current STT model.
  const loadedAudioModel = $derived(
    state.models.find((m: any) => m.isLoaded && modelSupportsAudio(m))
  );

  // Prioritize the actually loaded STT model (so loading from top bar / Models
  // list / main UI immediately makes the Audio page inherit it).
  // Fall back to the last explicitly chosen STT when a chat model is loaded.
  // Transcribe loads that model without restarting a service that is already up.
  const effectiveSTTModelAlias = $derived(
    loadedAudioModel?.alias || selectedSTTModelAlias || ""
  );
  // Chat is blocked only when an audio-capable model is loaded in the chat lane
  // (i.e. it was not deliberately loaded via useSTTModelForAudio into the audio lane)
  // AND no chat-capable model is also loaded and selected.
  const chatBlockedByLoadedSTT = $derived(
    !!loadedAudioModel &&
    (!selectedModelAlias || loadedAudioModel.alias !== selectedModelAlias) &&
    loadedAudioModel.alias !== audioLaneModelAlias &&
    !state.models.some((m: any) => m.isLoaded && modelSupportsChat(m) && m.alias === selectedModelAlias)
  );

  // Keep selectedSTTModelAlias in sync with the loaded audio model so that
  // "Current STT model" in the Audio page reflects loads done elsewhere
  // (top bar, Models tab "Load", etc.) and so it gets persisted.
  // Also clear audioLaneModelAlias when the audio-lane model is no longer loaded.
  $effect(() => {
    if (loadedAudioModel?.alias && selectedSTTModelAlias !== loadedAudioModel.alias) {
      selectedSTTModelAlias = loadedAudioModel.alias;
    }
    if (audioLaneModelAlias && loadedAudioModel?.alias !== audioLaneModelAlias) {
      audioLaneModelAlias = '';
    }
  });

  // When chat has no selected model, assume the chat-lane / first loaded chat model.
  // User can still change it via the chat header picker.
  $effect(() => {
    if (selectedModelAlias) return;
    const lane = state.chatLaneModel;
    if (lane && state.models.some((m: any) => m.alias === lane && modelSupportsChat(m))) {
      selectedModelAlias = lane;
      selectedModel = { alias: lane };
      return;
    }
    const first = loadedChatModels[0];
    if (first?.alias) {
      selectedModelAlias = first.alias;
      selectedModel = { alias: first.alias };
    }
  });

  let sidecarLogs = $state<LogEntry[]>([]);
  let logListEl = $state<HTMLDivElement | null>(null);

  function autoScrollLog(node: HTMLElement) {
    const observer = new MutationObserver(() => {
      node.scrollTop = node.scrollHeight;
    });
    observer.observe(node, { childList: true });
    return { destroy() { observer.disconnect(); } };
  }

  // Conversation management
  //
  // Backed by the v2 archive (src/lib/conversation-*.ts). The pre-v2 scheme kept a single global
  // thread plus a title-only index, so selecting a conversation could not load anything — it
  // blanked the thread. The transitions live in `conversation-session.ts` because this file is
  // excluded from coverage and these are the paths that destroy history when they are wrong.
  let conversationArchive = $state<ConversationArchive>(createEmptyArchive());
  /**
   * Which conversation `chatMessages` was loaded from, or null when nothing is loaded.
   *
   * This is the guard that makes a save safe: an empty `chatMessages` means both "this
   * conversation is empty" and "nothing loaded yet", and only the first may be written back.
   */
  let threadLoadedFor = $state<string | null>(null);
  // `message?.content` is cheap defensiveness on a `$derived` the whole chat view reads, not
  // a fix for a reachable case: the archive loader drops a message it cannot normalize, so
  // `chatMessages` holds no null records. It costs nothing and removes one way this derived
  // could blank the Playground if that ever stops being true.
  let chatImagePreviewPartIndexes = $derived.by(() =>
    conversationImagePreviewPartIndexes(chatMessages.map((message: any) => message?.content)),
  );
  const currentConversationId = $derived(conversationArchive.activeId);
  const conversations = $derived(
    summarizeConversations(conversationArchive, {
      loadedFor: threadLoadedFor,
      messages: chatMessages as any,
    }),
  );
  // Cleared when the stored archive cannot be read or preserved; every conversation writer
  // honours it so unreadable data is never replaced by a fresh archive.
  //
  // Reactive because the risk bar reads it: a session that cannot save must keep saying so for as
  // long as it lasts, not only until the one-time notice is dismissed.
  let conversationsWritable = $state(true);
  /**
   * True when recovery copies are sitting in application storage.
   *
   * Derived from what is actually stored rather than from what this launch happened to do. A
   * lossy archive is backed up once and then saved in its normalized form, so every subsequent
   * launch opens cleanly — and the copy holding the parts that could not be read is still there,
   * still only inside application data, with nothing on screen to say so.
   */
  let conversationsBackedUp = $state(false);
  /**
   * True when saved settings could not be read this launch.
   *
   * Tracked separately from preservation succeeding: a corrupt settings blob can hold a pre-v2
   * chat thread, and when the copy could *not* be written the live value is the only record of it
   * — which is more urgent, not less.
   */
  let settingsUnreadable = $state(false);
  /** True when storage could not be listed, so unknown recovery copies may exist. */
  let storageInventoryUnknown = $state(false);
  /**
   * Set when the in-memory archive is ahead of storage, cleared only by a confirmed save.
   *
   * A change flag derived from the archive alone cannot survive a failed write: the next capture
   * would compare against the already-updated in-memory copy, report no change, and never retry.
   * The unsaved turns would then be lost at exit.
   */
  let conversationsDirty = false;

  // Monotonic id for the visible chat thread. Anything that replaces the thread bumps it, so an
  // in-flight completion or summarization can tell that its output no longer belongs anywhere.
  // Deliberately a plain `let`: it is only read from async continuations, never rendered.
  let chatThreadEpoch = 0;

  /**
   * Replace the visible thread, invalidating any in-flight work that targets it.
   *
   * Clearing `threadLoadedFor` is load-bearing. Several callers blank the thread without
   * changing conversation (starting a chat from a model card, for example); leaving the thread
   * attributed to the previous conversation would let the next save store this empty array over
   * that conversation's real history.
   */
  function beginNewChatThread() {
    chatThreadEpoch += 1;
    chatMessages = [];
    chatInput = "";
    lastAutoSummaryCount = 0;
    threadLoadedFor = null;
  }

  /** Install a thread loaded from the archive, so it may be written back to that conversation. */
  /**
   * Make a thread the live one.
   *
   * Snapshots unconditionally rather than trusting the caller. The UI mutates message objects
   * in place — `msg.pinned = !msg.pinned`, `m.condensed = true` — so a thread sharing objects
   * with the archive would write those edits straight into it, bypassing `captureThread` and
   * defeating its change detection at the same time: the stored copy is already mutated, so
   * the edit looks like no change and is never saved. The pin then vanishes on restart.
   *
   * Doing it here rather than at each call site means a new one cannot reintroduce the bug. The
   * session transitions already snapshot, so this is a cheap second copy on those paths.
   */
  function adoptThread(id: string | null, messages: any[]) {
    chatThreadEpoch += 1;
    chatInput = "";
    lastAutoSummaryCount = 0;
    chatMessages = snapshotMessages(messages as any) as any;
    threadLoadedFor = id;
    syncVisibleStreaming();
  }

  // Guards the async "load this model, then open chat with it" flows. Each captures a token
  // before its first await; a later flow — or a manual conversation switch — invalidates
  // whatever is still loading, so a slow load cannot wipe a thread the user has moved on to.
  let chatNavigationToken = 0;

  function beginChatNavigation(): { token: number; epoch: number } {
    chatNavigationToken += 1;
    return { token: chatNavigationToken, epoch: chatThreadEpoch };
  }

  /**
   * Observe the current navigation without claiming it.
   *
   * `beginChatNavigation()` takes ownership, which is right for a flow the user just started and
   * wrong for startup: incrementing the token there would invalidate a Load & Chat the user
   * kicked off first. Startup only needs to notice that it has been superseded.
   */
  function currentChatNavigation(): { token: number; epoch: number } {
    return { token: chatNavigationToken, epoch: chatThreadEpoch };
  }

  /** True while this navigation is still the one the user is waiting for. */
  function chatNavigationCurrent(nav: { token: number; epoch: number }): boolean {
    return nav.token === chatNavigationToken && nav.epoch === chatThreadEpoch;
  }

  function generateConversationId(): string {
    return `chat-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }

  /**
   * Give every loaded turn an id, in place.
   *
   * Must run before *any* transition, not just before a save: create/select/delete each capture
   * the outgoing thread themselves, so a turn that reached the archive without an id would make
   * the whole archive fail validation — and keep failing until that conversation was revisited.
   */
  function stampThreadIds() {
    const stamped = ensureMessageIds(chatMessages as any, (i) => `msg-${Date.now()}-${i}`);
    if (stamped.changed) chatMessages = stamped.messages as any;
    return stamped.messages;
  }

  function sessionState() {
    return {
      archive: conversationArchive,
      thread: { loadedFor: threadLoadedFor, messages: stampThreadIds() as any },
    };
  }

  /**
   * Begin a fresh thread that has somewhere to be saved.
   *
   * `beginNewChatThread()` alone leaves the thread unattributed, so nothing the user then types
   * is ever persisted. Reuses the current conversation when it is already empty, so repeatedly
   * starting a chat from a model card does not fill the sidebar with blank entries.
   *
   * Callers set the model they want *before* calling this, so the live values are already the
   * configuration the fresh chat should have. Creation seeds from them; the reuse branch has to
   * stamp them itself, because reusing a conversation is not a transition and would otherwise
   * leave the chosen model unrecorded on the conversation the user is about to type into.
   */
  function startFreshConversation() {
    const active = findConversation(conversationArchive, conversationArchive.activeId);
    if (active && active.messages.length === 0 && chatMessages.length === 0 && threadLoadedFor === active.id) {
      chatThreadEpoch += 1;
      chatInput = "";
      lastAutoSummaryCount = 0;
      clearComposerAttachments();
      clearUrlFetches();
      // Only the model, and only when one was chosen. This conversation already exists and may
      // hold settings the user configured or that this build cannot use; stamping every
      // effective value onto it would overwrite them, and would persist the automatic context
      // clamp that the commit rules deliberately keep out of storage.
      if (hydrated && selectedModelAlias) commitChatSettings({ modelAlias: selectedModelAlias });
      return;
    }
    createNewConversation();
  }

  function createNewConversation(seedOverrides: Record<string, any> = {}) {
    const result = createSessionConversation(sessionState(), {
      id: generateConversationId(),
      now: Date.now(),
      // Stamped explicitly rather than left to inherit, so the baseline only ever governs
      // conversations that predate this feature. `seedOverrides` carries a choice the user made
      // before the conversation existed — picking a model from a model card, for instance —
      // which must win over the settings of the chat being left.
      //
      // Before hydration the live values are not a chat's configuration, they are the
      // component's initial state: `loadConversations` reaches here on an empty archive, and
      // stamping those onto the very first conversation would fabricate overrides for settings
      // the user has not chosen and `restoreChat` has not yet read.
      settings: (hydrated
        ? seedSettingsFor(currentChatSettings(), seedOverrides, { webToolsForNewChats })
        : seedOverrides) as any,
    });
    conversationArchive = result.archive;
    adoptThread(result.conversation.id, []);
    applyConversationSettings(result.conversation.settings);
    clearComposerAttachments();
    clearUrlFetches();
    conversationsDirty = true;
    saveConversations();
  }

  function selectConversation(id: string) {
    const result = selectSessionConversation(sessionState(), id, { now: Date.now() });
    if (!result.conversation) return;
    conversationArchive = result.archive;
    if (result.thread.loadedFor !== threadLoadedFor) {
      adoptThread(result.thread.loadedFor, result.thread.messages as any);
      clearComposerAttachments();
      clearUrlFetches();
      // The raw bag, not `result.settings`: that is a filtered typed view, and resolving from it
      // would silently drop the report of any stored value this build cannot use.
      applyConversationSettings(result.conversation.settings);
    }
    if (result.changed) conversationsDirty = true;
    saveConversations();
  }

  /**
   * The model the conversation restored at startup asked for, or empty if it named none.
   *
   * Read once by init(). Not reactive state: it exists to order two startup steps, and a later
   * conversation switch must not retroactively change what was prewarmed.
   */
  let startupConversationAlias = "";

  /** Set by loadConversations() before the archive is adopted; applied once hydration finishes. */
  let pendingConversationSettings: unknown = undefined;
  /**
   * Whether a pending bag was recorded at all.
   *
   * `undefined` is a real value here — a conversation that stores no settings must still be
   * resolved against the baseline, because the live values at that moment are whatever the
   * previous session's blob happened to seed.
   */
  let pendingConversationSettingsSet = false;
  /** The empty-archive chat this launch created, before Remember for new chats was loaded. */
  let startupCreatedConversationId: string | null = null;

  /**
   * The model the loaded conversation stores, if any.
   *
   * Distinguishes an explicit stored choice from an inherited or leftover global selection, so
   * cleanup that exists to unpin a stale fallback cannot discard a conversation's own model.
   */
  function activeConversationModelAlias(): string {
    const active = findConversation(conversationArchive, threadLoadedFor);
    return readConversationSettings(active?.settings).settings.modelAlias || "";
  }

  /** The settings as they currently apply to the loaded chat. */
  function currentChatSettings(): AppSettingDefaults {
    return {
      modelAlias: selectedModelAlias,
      systemPrompt,
      contextTurns,
      showFullHistory,
      temperature,
      maxTokens,
      topP,
      topK,
      frequencyPenalty,
      presencePenalty,
      randomSeed,
      webToolsEnabled,
    };
  }

  /**
   * Load a conversation's settings into the live chat.
   *
   * Read-only by design. Resolving a conversation for display must not write anything back:
   * materialising the inherited values as explicit overrides would freeze today's baseline into
   * a record that had chosen to inherit it, and would replace any stored value this build
   * rejects but is obliged to preserve. Writes happen only through `commitChatSettings`, one
   * explicit patch at a time.
   */
  function applyConversationSettings(raw: unknown) {
    const { effective } = resolveConversationSettings(raw, appSettingDefaults);
    systemPrompt = effective.systemPrompt;
    // Clamped: a stored value can be any positive integer (conversation-store.ts only rejects
    // non-integers and values <= 0), but the live/effective context window must stay within what
    // the Context slider and downstream trimming actually support -- otherwise the control and
    // the real context window silently disagree. The archived raw value is never rewritten here.
    contextTurns = clampContextTurns(effective.contextTurns);
    showFullHistory = effective.showFullHistory;
    temperature = effective.temperature;
    maxTokens = effective.maxTokens;
    topP = effective.topP;
    topK = effective.topK;
    frequencyPenalty = effective.frequencyPenalty;
    presencePenalty = effective.presencePenalty;
    randomSeed = effective.randomSeed;
    webToolsEnabled = effective.webToolsEnabled;
    // A plain assignment, not `setChatModel`. That function is async: it loads the model and can
    // start the service, so driving it from a synchronous switch would let two overlapping
    // switches each decide the service was stopped and queue a restart, tearing down the
    // endpoint the first one had just made ready. It also refuses an alias the catalog has not
    // listed yet, which at startup is every alias. Selection is a UI fact; loading is the
    // gateway's job, and it loads a cached model on demand.
    //
    // Never blanked: an empty resolution means the conversation predates model tracking, and the
    // running chat should keep the model it already has rather than lose it on a switch.
    if (effective.modelAlias && effective.modelAlias !== selectedModelAlias) {
      selectedModelAlias = effective.modelAlias;
      selectedModel = { alias: effective.modelAlias };
      chatClient = null;
    }
  }

  /**
   * Record a settings change the user made, against the conversation it was made in.
   *
   * This is the only writer. It takes a *patch* so that changing one setting cannot overwrite
   * the others — an untouched key must keep inheriting rather than be frozen at whatever it
   * currently resolves to.
   *
   * Deliberately excluded: runtime fallbacks and limits. Clearing the alias because its model
   * files were deleted, auto-selecting the first available model, and clamping the context
   * length to what a small model supports are all things Flint did to the chat, not choices the
   * user made about it, so they change the live values without being stored.
   */
  function commitChatSettings(patch: Record<string, any>) {
    if ('systemPrompt' in patch) systemPrompt = patch.systemPrompt;
    if ('contextTurns' in patch) contextTurns = patch.contextTurns;
    if ('showFullHistory' in patch) showFullHistory = patch.showFullHistory;
    if ('temperature' in patch) temperature = patch.temperature;
    if ('maxTokens' in patch) maxTokens = patch.maxTokens;
    if ('topP' in patch) topP = patch.topP;
    if ('topK' in patch) topK = patch.topK;
    if ('frequencyPenalty' in patch) frequencyPenalty = patch.frequencyPenalty;
    if ('presencePenalty' in patch) presencePenalty = patch.presencePenalty;
    if ('randomSeed' in patch) randomSeed = patch.randomSeed;
    if ('webToolsEnabled' in patch) webToolsEnabled = patch.webToolsEnabled;
    if (!threadLoadedFor) return;
    // The generation mark is what lets a later choice of the retired ceiling stay put.
    // A settings-less chat's first write has to carry it, or the next launch would
    // treat that choice as the old untouched default. A stored integer at least as
    // new as this build is kept; a new chat still gets this build's generation.
    const loaded = findConversation(conversationArchive, threadLoadedFor);
    const storedSettings = loaded?.settings;
    const storedGeneration = storedSettings && typeof storedSettings === 'object' && !Array.isArray(storedSettings)
      ? (storedSettings as { maxTokensDefaultGeneration?: unknown }).maxTokensDefaultGeneration
      : undefined;
    const result = captureThread(sessionState(), {
      now: Date.now(),
      settings: { ...patch, maxTokensDefaultGeneration: persistedMaxTokensGeneration(storedGeneration) } as any,
    });
    if (!result.changed) return;
    conversationArchive = result.archive;
    conversationsDirty = true;
    // Marking dirty is not enough on its own: the autosave effect tracks the thread, not the
    // settings, so a settings-only change would sit unwritten until the next message.
    saveConversations();
  }

  function deleteConversation(id: string) {
    abortStreamFor(id);
    const result = deleteSessionConversation(sessionState(), id, { now: Date.now() });
    if (!result.removed) return;
    conversationArchive = result.archive;
    if (result.thread.loadedFor !== threadLoadedFor) {
      adoptThread(result.thread.loadedFor, result.thread.messages as any);
      // Same cleanup as an ordinary switch: pending images and fetched pages belong to the
      // conversation they were staged in, and must not be sent from its neighbour.
      clearComposerAttachments();
      clearUrlFetches();
      // Null when the archive is now empty: the thread is unloaded and there is no neighbour to
      // resolve. Dereferencing it here threw before `conversationsDirty` was set and before the
      // replacement was created, leaving the UI attributed to nothing — so everything typed
      // afterwards had no destination and neither autosave nor the flush could store it.
      if (result.conversation) applyConversationSettings(result.conversation.settings);
    }
    conversationsDirty = true;
    if (result.archive.conversations.length === 0) {
      createNewConversation();
      return;
    }
    saveConversations();
  }

  /**
   * The archive as the user currently sees it, without writing anything.
   *
   * `saveConversations()` cannot be used for this: it returns early on a read-only session, and it
   * returns *before* capturing the thread — so in exactly the sessions worth exporting, the
   * messages on screen have never been folded into the archive. The capture is pure, so producing
   * the snapshot costs nothing and commits nothing.
   *
   * A thread with no owning conversation is carried out separately rather than dropped. Opening
   * an incompatible archive leaves the session with no conversation at all, and nothing prevents
   * the user picking a model and chatting anyway; those turns live only in memory, so the export
   * is their only way out.
   */
  function snapshotConversationArchive() {
    let messages: unknown[] = [];
    try {
      messages = stampThreadIds() as any;
    } catch {
      messages = (chatMessages as any) ?? [];
    }

    if (!threadLoadedFor) {
      return {
        archive: conversationArchive,
        liveThread: messages.length ? { loadedFor: null, messages } : null,
        captured: true,
      };
    }

    try {
      const captured = captureThread(
        { archive: conversationArchive, thread: { loadedFor: threadLoadedFor, messages: messages as any } },
        { now: Date.now() },
      );
      if (captured.changed) {
        return { archive: captured.archive, liveThread: null, captured: true };
      }
      // Nothing changed either because the archive already matches, or because the conversation
      // is gone from it. The second case would silently lose the thread, so carry it out too —
      // duplicating a few messages costs nothing next to dropping them.
      const attributed = captured.skipped !== 'conversation-absent';
      return {
        archive: conversationArchive,
        liveThread: attributed ? null : { loadedFor: threadLoadedFor, messages },
        captured: attributed,
      };
    } catch {
      // The archive is now of unknown currency, so the thread goes out verbatim and the document
      // says the capture failed rather than presenting a possibly stale archive as complete.
      return {
        archive: conversationArchive,
        liveThread: { loadedFor: threadLoadedFor, messages },
        captured: false,
      };
    }
  }

  let exportBusy = $state(false);
  /** Outcome of the last export. Its own channel: a conversation save must not clear it. */
  let exportNotice = $state<string | null>(null);
  /** Whether the notice reports a clean export or one carrying a caveat. Never a failure. */
  let exportNoticeTone = $state<"ok" | "caution">("ok");
  let exportError = $state<string | null>(null);

  /**
   * Write every recoverable byte to a file the user chooses.
   *
   * Flint's own recovery copies live in browser storage inside the application's data directory,
   * which is precisely what gets destroyed by a reinstall or by clearing application data. This is
   * the only route out of it.
   */
  async function exportConversations() {
    if (exportBusy) return;
    exportBusy = true;
    // Cleared together, so a failure is never read alongside the previous attempt's success.
    exportNotice = null;
    exportError = null;
    try {
      // Reaching the property can itself throw when site data is blocked, and that must cost the
      // stored bytes rather than the whole export — the messages on screen are still rescuable.
      let storage: any = null;
      try {
        storage = localStorage;
      } catch {
        storage = null;
      }

      const stored = storage ? collectStoredArchive(storage) : { raw: null, ok: false };
      const preserved = storage ? collectPreservedPayloads(storage) : emptyCollection(true);
      const exportedAt = new Date();
      const doc = buildExportDocument({
        session: snapshotConversationArchive(),
        storedArchive: stored,
        preserved,
        appVersion,
        exportedAt,
      });
      // Serialized before the dialog, so what is written is the state at the moment the user asked
      // rather than whatever it drifted to while they browsed for a folder.
      const contents = serializeExportDocument(doc);

      const { save } = await import("@tauri-apps/plugin-dialog");
      const { writeTextFile, exists, stat, lstat } = await import("@tauri-apps/plugin-fs");
      const pathApi = await import("@tauri-apps/api/path");

      let defaultPath = exportFileName(exportedAt);
      try {
        defaultPath = await pathApi.join(await pathApi.downloadDir(), defaultPath);
      } catch {
        // No download directory: let the dialog choose where to open.
      }

      const target = await save({
        defaultPath,
        filters: [{ name: "Flint export", extensions: ["json"] }],
      });
      if (!target) return;

      // A file inside Flint's own data is destroyed by the very act the export exists to survive.
      // Compared by filesystem identity rather than by spelling, because an application directory
      // reached through a symlink or a junction has a different name and the same location.
      const appDirs: string[] = [];
      let appDirsIncomplete = false;
      for (const dir of [pathApi.appDataDir, pathApi.appLocalDataDir, pathApi.appConfigDir]) {
        try {
          appDirs.push(await dir());
        } catch {
          // A root we cannot name cannot be compared against, so the comparison set is short and
          // the classifier must not be allowed to answer "outside" on the strength of it.
          appDirsIncomplete = true;
        }
      }
      // Classified against whatever roots were obtained, even when the set is short. A missing
      // root can only hide a match, never invent one, so `inside` stays trustworthy and must
      // still refuse — skipping the check entirely would wave through a destination plainly
      // within a root that did resolve. Only `outside` depends on having looked everywhere, so
      // that is the answer downgraded when the set is incomplete.
      const verdict = await classifyDestination(target, appDirs, {
        stat: async (path: string) => {
          const info: any = await stat(path);
          return { dev: info?.dev ?? null, ino: info?.ino ?? null };
        },
        lstat: async (path: string) => {
          const info: any = await lstat(path);
          return { dev: info?.dev ?? null, ino: info?.ino ?? null };
        },
        dirname: (path: string) => pathApi.dirname(path),
      });
      const classified =
        appDirsIncomplete && verdict === "outside" ? "unverified" : verdict;
      if (classified === "inside") {
        exportError =
          "That folder is inside Flint's own application data, which is deleted when Flint is " +
          "reinstalled or its data is cleared — the same event this file is meant to survive. " +
          "Choose somewhere else, such as Documents or Downloads.";
        return;
      }

      // Refuse to replace an existing file. The obvious thing to overwrite is an earlier export,
      // and a write that fails partway through would have already truncated it — destroying a
      // backup in the act of making one. `createNew` is the real guarantee; the check above it
      // exists only to explain the refusal in words rather than as a filesystem error.
      if (await exists(target)) {
        exportError =
          "That file already exists. Flint will not replace an existing file, so an earlier " +
          "backup cannot be damaged — choose a different name.";
        return;
      }
      await writeTextFile(target, contents, { createNew: true });

      appendAppLog(`Exported conversations to ${target}`, "info");
      // The file was written, so none of these are failures and none is styled or announced as
      // one. They are still qualified rather than clean: each names something the export could
      // not establish, and the caution tone keeps that visible without claiming the export did
      // not happen. `exportError` stays reserved for a refusal or a write that did not complete.
      if (!doc.complete) {
        // Deliberately not "data is missing": when only attribution failed the messages are all
        // present in `liveThread`. What is true in every case is that completeness is unproven.
        exportNoticeTone = "caution";
        exportNotice =
          `Exported to ${target}, but Flint could not confirm that everything saved on this ` +
          `computer is in the file. Do not clear or reinstall Flint on the strength of it.`;
      } else if (classified === "unverified") {
        exportNoticeTone = "caution";
        exportNotice =
          `Exported to ${target}, but Flint could not confirm that this location is outside its ` +
          `own application data. If it is not, clearing Flint's data would delete this file too.`;
      } else {
        exportNoticeTone = "ok";
        exportNotice = `Conversations exported to ${target}.`;
      }
    } catch (e: any) {
      const message = e?.message || e;
      exportError = `Export failed: ${message}`;
      appendAppLog(`Conversation export failed: ${message}`, "error");
    } finally {
      exportBusy = false;
    }
  }

  /**
   * Store the loaded thread and commit the archive.
   *
   * Every turn is given an id first. The UI creates the user turn, the injected web-context pair,
   * and the generated summary without one, and the storage layer counts a minted id as a repair —
   * which makes it refuse the whole archive. Without this, saving would stop working silently the
   * first time anyone sent a message.
   */
  let backgroundArchiveSaveTimer: ReturnType<typeof setTimeout> | null = null;
  const BACKGROUND_ARCHIVE_SAVE_MS = 400;

  function scheduleBackgroundArchiveSave() {
    if (mountDisposed || backgroundArchiveSaveTimer) return;
    backgroundArchiveSaveTimer = setTimeout(() => {
      backgroundArchiveSaveTimer = null;
      saveConversations();
    }, BACKGROUND_ARCHIVE_SAVE_MS);
  }

  function flushBackgroundArchiveSave() {
    if (backgroundArchiveSaveTimer) {
      clearTimeout(backgroundArchiveSaveTimer);
      backgroundArchiveSaveTimer = null;
    }
    saveConversations();
  }

  function saveConversations() {
    // Disabled when the stored archive could not be read or preserved, so a fresh archive can
    // never replace conversations we were unable to parse.
    if (!conversationsWritable) return;

    if (threadLoadedFor) {
      const captured = captureThread(
        { archive: conversationArchive, thread: { loadedFor: threadLoadedFor, messages: stampThreadIds() } },
        { now: Date.now() },
      );
      if (captured.changed) {
        conversationArchive = captured.archive;
        conversationsDirty = true;
      }
    }

    if (!conversationsDirty) return;
    const result = saveConversationArchive(localStorage, conversationArchive);
    if (result.ok) {
      // Only a confirmed write clears the flag, so a transient failure is retried rather than
      // forgotten.
      conversationsDirty = false;
      conversationsError = null;
      cancelConversationRetry();
      return;
    }
    conversationsError = result.error;
    appendAppLog(`Conversation save failed: ${result.error}`, 'error');
    scheduleConversationRetry();
  }

  /**
   * Last-chance write before the window goes away.
   *
   * `saveConversations()` returns early when nothing is outstanding, so calling this on a clean
   * session costs nothing. When a previous save failed, `conversationsDirty` is still set and
   * this is the retry — the autosave effect only fires on a *further* thread change, so storage
   * recovering on its own would otherwise never be noticed.
   */
  function flushConversations() {
    try {
      saveConversations();
    } catch (e: any) {
      appendAppLog(`Conversation flush failed: ${e?.message || e}`, 'error');
    }
  }

  // Retry a failed save on a timer rather than waiting for the next edit.
  //
  // The autosave effect only fires on a further thread change, so storage recovering on its own
  // — a quota freed, a transient failure passing — would otherwise go unnoticed until the user
  // happened to type again. Exit hooks cannot be relied on to catch it either: on macOS neither
  // Cmd+Q nor Dock Quit reliably reaches the frontend (tauri-apps/tauri#9198).
  //
  // Deliberately not capped at a maximum number of attempts. Giving up leaves the app holding
  // unsaved messages with no route to disk, so a recovery after the final attempt would be
  // missed and the next quit would lose them. Backoff instead settles at a slow poll, which
  // costs one timer while the error the user can already see remains on screen.
  let conversationRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let conversationRetries = 0;
  const MAX_CONVERSATION_RETRY_DELAY = 30000;

  function scheduleConversationRetry() {
    if (conversationRetryTimer || mountDisposed) return;
    const delay = Math.min(MAX_CONVERSATION_RETRY_DELAY, 1000 * 2 ** conversationRetries);
    conversationRetries += 1;
    conversationRetryTimer = setTimeout(() => {
      conversationRetryTimer = null;
      // A disposed component must not write: its archive is stale and would overwrite whatever
      // replaced it.
      if (mountDisposed) return;
      if (conversationsDirty) flushConversations();
    }, delay);
  }

  function cancelConversationRetry() {
    if (conversationRetryTimer) clearTimeout(conversationRetryTimer);
    conversationRetryTimer = null;
    conversationRetries = 0;
  }

  /**
   * Flush when the window is hidden or backgrounded.
   *
   * This is the closest thing to a reliable shutdown signal available from the frontend: hiding,
   * blurring, and page-hide all fire before the process goes away on a native quit, which the
   * close handler does not see. Cheap enough to run on every occurrence — `saveConversations()`
   * returns immediately when nothing is outstanding.
   */
  function flushOnHide() {
    if (mountDisposed) return;
    if (conversationsDirty) flushConversations();
  }

  function loadConversations() {
    const opened = openConversationArchive({
      storage: localStorage,
      appVersion: appVersion,
      now: Date.now(),
    });
    const migratedTokens = migrateRetiredMaxTokens(opened.archive.conversations);
    conversationArchive = migratedTokens.changed
      ? { ...opened.archive, conversations: migratedTokens.conversations }
      : opened.archive;
    conversationsWritable = opened.writable;
    // Asked of storage, not inferred from this open: a copy parked by an earlier launch is just
    // as much at risk, and by then nothing about the open looks unusual.
    let recovery: string = 'unknown';
    try {
      recovery = hasRecoveryCopies(localStorage as any);
    } catch {
      recovery = 'unknown';
    }
    conversationsBackedUp = opened.backedUp || recovery === 'present';
    // A storage we cannot list may hold copies we cannot name; saying nothing would retire the
    // warning on the strength of a check that did not run.
    storageInventoryUnknown = recovery === 'unknown';
    if (opened.notice) hydrationNotice = opened.notice;

    const active = findConversation(conversationArchive, conversationArchive.activeId);
    if (active) {
      // adoptThread snapshots, so the archive's own message objects are not handed to the UI.
      adoptThread(active.id, active.messages as any);
      // Deferred, not applied here: restoreChat() runs next and restores the app-level settings,
      // which would overwrite these. The conversation's overrides must sit on top of the app
      // defaults, so they are applied once restoreChat() has established them.
      pendingConversationSettings = active.settings;
      pendingConversationSettingsSet = true;
    } else if (opened.writable) {
      createNewConversation();
      startupCreatedConversationId = threadLoadedFor;
    }
    // A migrated archive is only in memory until it is committed; the legacy keys are left in
    // place either way, so a failure here costs nothing but a repeated migration next launch.
    if ((opened.migrated || migratedTokens.changed) && opened.writable) {
      conversationsDirty = true;
      saveConversations();
    }
  }
  function loadCustomPersonasState() {
    customPersonas = loadCustomPersonas();
  }

  function saveCustomPersonasState() {
    saveCustomPersonas(customPersonas);
  }

  function choosePersona(p: Persona) {
    commitChatSettings({ systemPrompt: p.prompt });
    statusMessage = `Persona set: ${p.name}`;
  }

  function openPersonaManager() {
    editingPersona = null;
    managerNewName = "";
    managerNewPrompt = "";
    showPersonaManager = true;
    showPersonaMenu = false;
  }

  function closePersonaManager() {
    showPersonaManager = false;
    editingPersona = null;
    managerNewName = "";
    managerNewPrompt = "";
  }

  function positionPersonaMenu() {
    if (!personaBtnEl) return;
    const rect = personaBtnEl.getBoundingClientRect();
    const gap = 4;
    const maxH = 340;
    const menuMinW = 260;

    const spaceBelow = window.innerHeight - rect.bottom - gap;
    const openUp = spaceBelow < maxH && rect.top > 160;
    personaMenuDirection = openUp ? 'up' : 'down';

    let left = rect.left;

    // Avoid going off the right edge of the window
    const rightEdge = window.innerWidth - 12;
    if (left + menuMinW > rightEdge) {
      left = Math.max(8, rightEdge - menuMinW);
    }

    if (openUp) {
      // Position so that after translateY(-100%) the menu bottom sits above button
      personaMenuPos = { top: rect.top - gap, left };
    } else {
      personaMenuPos = { top: rect.bottom + gap, left };
    }
  }

  function startEditPersona(p: Persona) {
    // Only custom or allow editing prompt for any? For simplicity allow editing any as custom copy
    editingPersona = { ...p };
    managerNewName = p.name;
    managerNewPrompt = p.prompt;
  }

  function saveEditedPersona() {
    if (!managerNewName.trim() || !managerNewPrompt.trim()) return;

    const newP: Persona = {
      id: editingPersona?.id || `custom-${Date.now()}`,
      name: managerNewName.trim(),
      prompt: managerNewPrompt.trim(),
      description: editingPersona?.description || "Custom persona",
      tags: editingPersona?.tags || ["general"],
    };

    // If it was a predefined id we create a new custom with new id
    const isPredefined = PREDEFINED_PERSONAS.some((pp) => pp.id === newP.id);
    if (isPredefined) {
      newP.id = `custom-${Date.now()}`;
      newP.description = "Custom (from " + (editingPersona?.name || "") + ")";
    }

    const idx = customPersonas.findIndex((c) => c.id === newP.id);
    if (idx >= 0) {
      customPersonas[idx] = newP;
    } else {
      customPersonas = [...customPersonas, newP];
    }
    saveCustomPersonasState();
    closePersonaManager();
    // Apply it immediately, to the conversation it was applied from.
    commitChatSettings({ systemPrompt: newP.prompt });
  }

  function deleteCustomPersona(id: string) {
    // Only delete customs (predefined are protected)
    const isPre = PREDEFINED_PERSONAS.some((p) => p.id === id);
    if (isPre) return;
    customPersonas = customPersonas.filter((c) => c.id !== id);
    saveCustomPersonasState();
  }

  function addNewPersonaQuick() {
    if (!managerNewName.trim() || !managerNewPrompt.trim()) return;
    const newP: Persona = {
      id: `custom-${Date.now()}`,
      name: managerNewName.trim(),
      prompt: managerNewPrompt.trim(),
      description: "Custom persona",
      tags: ["general"],
    };
    customPersonas = [...customPersonas, newP];
    saveCustomPersonasState();
    managerNewName = "";
    managerNewPrompt = "";
    commitChatSettings({ systemPrompt: newP.prompt });
  }

  // Sidecar logs (basic for now)

  // Sync from store (Svelte 5 runes + store)
  let unsubscribe: (() => void) | null = null;

  function syncFromStore(s: any) {
    state.runtime = s.runtime ?? state.runtime;
    state.ready = s.ready;
    state.error = s.error;
    state.catalogStatus = s.catalogStatus ?? "not-checked";
    state.catalogError = s.catalogError ?? null;
    state.catalogRefreshedAt = Number.isFinite(s.catalogRefreshedAt) ? s.catalogRefreshedAt : null;
    state.models = s.models ?? [];
    state.endpoint = s.endpoint;
    state.eps = s.eps ?? [];
    state.acceleratorsReady = s.acceleratorsReady ?? false;
    state.serviceRunning = s.serviceRunning ?? false;
    state.chatLaneModel = s.chatLaneModel;
    state.audioLaneModel = s.audioLaneModel;
    state.pool = s.pool ?? [];
    state.poolStats = s.poolStats ?? null;
    state.foundrySdkVersion = s.foundrySdkVersion ?? null;
    state.foundryCoreVersion = s.foundryCoreVersion ?? null;
    state.foundrySdkPin = s.foundrySdkPin ?? null;
    state.foundryCorePin = s.foundryCorePin ?? null;
    state.runtimeGpuApplied = s.runtimeGpuApplied ?? null;
    state.runtimeGpuAppliedSource = s.runtimeGpuAppliedSource ?? null;
    state.foundryRuntimeReported = s.foundryRuntimeReported === true;
    sidecarLogs = s.logs ?? [];
  }

  // Local reactive derived
  const MODEL_SORT_KEY = "flint-model-sort";
  let modelSortMode = $state<ModelSortMode>("name");
  try {
    const saved = localStorage.getItem(MODEL_SORT_KEY);
    if (isModelSortMode(saved)) modelSortMode = saved;
  } catch {}

  function setModelSortMode(mode: string) {
    if (!isModelSortMode(mode)) return;
    modelSortMode = mode;
    try { localStorage.setItem(MODEL_SORT_KEY, modelSortMode); } catch {}
  }

  // --- Memory watchdog and pool eviction -------------------------------------------------
  // The UI owns these settings; the sidecar holds them only while it runs and is re-told on
  // every service start. Keeping one source of truth avoids the two disagreeing after a
  // restart, which would be invisible until a model vanished unexpectedly.
  const MEMORY_SETTINGS_KEY = "flint-memory-settings";

  let watchConfig = $state({ ...DEFAULT_WATCH_CONFIG });
  const EVICTION_DEFAULTS = {
    idleUnloadEnabled: false,
    idleTimeoutMs: 30 * 60 * 1000,
    maxResidentEnabled: false,
    maxResident: 3,
  };
  let evictionConfig = $state({ ...EVICTION_DEFAULTS });
  /** alias → 'pinned' | 'low'. Absent means 'normal'; kept for models not currently resident. */
  let modelPriorities = $state<Record<string, string>>({});

  let watchState = emptyWatchState();
  let watchAlerts = $state<any[]>([]);

  try {
    const raw = localStorage.getItem(MEMORY_SETTINGS_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      watchConfig = normalizeWatchConfig(saved?.watchdog);
      if (saved?.eviction && typeof saved.eviction === "object") {
        evictionConfig = { ...EVICTION_DEFAULTS, ...saved.eviction };
      }
      if (saved?.priorities && typeof saved.priorities === "object") {
        modelPriorities = { ...saved.priorities };
      }
    }
  } catch {}

  function persistMemorySettings() {
    try {
      localStorage.setItem(
        MEMORY_SETTINGS_KEY,
        JSON.stringify({ watchdog: watchConfig, eviction: evictionConfig, priorities: modelPriorities }),
      );
    } catch {}
  }

  function evictionConfigsEqual(a: EvictionConfig, b: EvictionConfig): boolean {
    return (
      a.idleUnloadEnabled === b.idleUnloadEnabled &&
      a.idleTimeoutMs === b.idleTimeoutMs &&
      a.maxResidentEnabled === b.maxResidentEnabled &&
      a.maxResident === b.maxResident
    );
  }

  /** Sends the priority map and the eviction rules to the sidecar, which runs the sweep.
   *
   * Overlays `benchmarkPinnedAliases` (forced to 'pinned', via `overlayPinnedPriorities`) onto
   * every call, not just the one `pinBenchmarkTargets` itself makes — `setModelPriorities`/
   * `applyMemorySettings` both replace the whole map, so a user priority change or
   * eviction-settings edit made from Settings/Monitor *during* a benchmark run would otherwise
   * resend `modelPriorities` with no pin at all, dropping the overlay and re-exposing a running
   * benchmark's targets to eviction. Folding the overlay in here (rather than only where pinning
   * is first installed) makes it a standing invariant of every push for as long as a benchmark
   * holds the lease, not a one-time snapshot. The resident cap floor (via `residentCapFloorFor`/
   * `overlayResidentCapFloor`) gets the same treatment and for the same reason, and goes further:
   * it is *recomputed fresh from live filtered resident entries/`modelPriorities` on every push* rather than
   * cached from whenever the lease was installed, so a priority edit made mid-run — e.g. the user
   * pinning another already-resident alias from Monitor/Settings while a later target is still
   * loading — raises the floor in time for the very next push instead of leaving a stale,
   * too-low one in place that would make a later target's load look like it exceeds the cap.
   *
   * `pinnedAliasesOverride` lets `pinBenchmarkTargets`/`unpinBenchmarkTargets` (in
   * `benchmark-priority-lease.ts`) force the exact alias list for *this* push, independent of
   * whatever `benchmarkPinnedAliases` currently holds — those two calls need the new lease's
   * aliases reflected in the very first push they make, before the caller has had a chance to
   * assign `benchmarkPinnedAliases` from the lease's return value.
   */
  let pushMemorySeq = 0;
  // Gate every push behind startup's watermark reconciliation (see `performAppInit`) rather than
  // only awaiting it before the *first* startup push. `initializeSDK()` can itself publish
  // `state.serviceRunning: true` (adopting an already-running service) partway through its own
  // internal awaits -- well before `performAppInit` reaches the seeding call below -- which fires
  // the reactive `serviceRunning` effect's `pushMemorySettings()` immediately. Without this gate
  // that queued call would run with the still-unseeded `pushMemorySeq`, reproducing the exact
  // silently-skipped-push bug this reconciliation exists to prevent. `null` once reconciliation
  // resolves (or a fresh page load hasn't started one), so steady-state pushes never wait on it.
  let memorySeqReady: Promise<void> | null = null;
  async function pushMemorySettings(options?: { throwOnError?: boolean; pinnedAliasesOverride?: readonly string[] }) {
    if (memorySeqReady) await memorySeqReady;
    const seq = ++pushMemorySeq;
    const ownAliases = options?.pinnedAliasesOverride ?? benchmarkPinnedAliases;
    const floor = residentCapFloorFor(ownAliases);
    const currentEviction = overlayResidentCapFloor({ ...evictionConfig }, floor);
    const currentPriorities = overlayPinnedPriorities({ ...modelPriorities }, ownAliases);
    try {
      // One command, one sweep. Sent as two commands, the first sweeps under half-updated
      // settings — enough to evict the very model the user just chose to keep loaded.
      //
      // `seq` is this call's own position in `pushMemorySettings`'s call order, not merely a
      // dedupe token for *this* function's replies (that's `pushMemorySeq`'s other job, below) --
      // it also lets the sidecar refuse to install this payload if a call issued later already
      // landed first. Two calls can arrive out of issue-order whenever one is delayed behind a
      // sidecar respawn/re-init wait the other doesn't hit (see sendInternal in sdk.ts), which is
      // exactly the scenario a benchmark run's pin/unpin and a concurrent Settings/Monitor edit
      // can hit. Because this command fully replaces the priority map, an old call landing after
      // a new one would otherwise silently wipe out whatever the new one just pinned/restored.
      const { config: applied, stale } = await sdkApplyMemorySettings(
        Object.entries(currentPriorities)
          .filter(([, priority]) => priority === "pinned" || priority === "low")
          .map(([alias, priority]) => ({ alias, priority })),
        currentEviction,
        seq,
      );
      if (stale) {
        // The sidecar's own ordering guard refused this payload (an equal-or-higher seq already
        // landed first) -- this push had no effect at all, not even a partial one. Startup seeds
        // `pushMemorySeq` above the sidecar's watermark (see getLastAppliedMemorySettingsSeq) so
        // this should not happen in the ordinary case; surfacing it as a failure rather than
        // silently trusting `ok: true` is the defense for whatever startup ordering did not cover
        // (e.g. the seeding call itself failing, or a second window sharing the same sidecar).
        const err = new Error("The runtime reported this change as superseded by a later one and did not apply it.");
        if (options?.throwOnError) throw err;
        // Visible in the app log, not just the console -- the caller (e.g. `updateEvictionConfig`)
        // already persisted this setting locally and returns as if it succeeded, so this is the
        // only place a user could learn their pin/eviction change did not actually reach the
        // runtime and evictionConfig/modelPriorities now disagree with what is really enforced.
        appendAppLog(
          "Memory settings change was not applied — the runtime reported it as superseded by a later change",
          "warn",
        );
        console.warn("[flint] applyMemorySettings reported stale — payload was not installed", err);
        return;
      }
      // Adopt the sidecar's normalized config, but only on real change and only when no newer
      // push is in flight — an unconditional assignment re-triggers every effect that reads
      // evictionConfig (the serviceRunning re-apply effect looped on exactly that). While the
      // floor is raising the cap we sent, `applied` reflects that raised value, not the user's
      // real setting — adopting it verbatim would leak the temporary raise into `evictionConfig`
      // and make it stick around (re-sent by every later push) even after the run releases the
      // lease. Restore the real maxResident before comparing/adopting; every other normalized
      // field (e.g. a clamped idle timeout, or maxResidentEnabled, which this overlay never
      // changes) still adopts normally.
      // Mirrors `overlayResidentCapFloor`'s own raise condition exactly: only when the cap was
      // both enabled and actually too low for the floor did that overlay touch `maxResident`, so
      // only then does `applied.maxResident` reflect the temporary raise rather than the user's
      // real setting.
      const displayApplied = evictionConfig.maxResidentEnabled && floor > evictionConfig.maxResident && applied
        ? { ...applied, maxResident: evictionConfig.maxResident }
        : applied;
      if (seq === pushMemorySeq && displayApplied && !evictionConfigsEqual(displayApplied, evictionConfig)) {
        evictionConfig = displayApplied;
      }
    } catch (e) {
      console.warn("[flint] could not apply memory settings", e);
      if (options?.throwOnError) throw e;
    }
  }

  function updateWatchConfig(patch: Record<string, unknown>) {
    watchConfig = normalizeWatchConfig({ ...watchConfig, ...patch });
    // Editing a threshold restarts any pending window inside evaluate(), so a lowered
    // threshold cannot fire instantly off history gathered under the old one.
    persistMemorySettings();
    evaluateWatchdog();
  }

  function updateEvictionConfig(patch: Record<string, unknown>) {
    evictionConfig = { ...evictionConfig, ...patch };
    persistMemorySettings();
    pushMemorySettings();
  }

  function setModelPriority(alias: string, priority: string) {
    const next = { ...modelPriorities };
    if (priority === "normal") delete next[alias];
    else next[alias] = priority;
    modelPriorities = next;
    persistMemorySettings();
    pushMemorySettings();
  }

  function priorityOf(alias: string): string {
    const p = modelPriorities[alias];
    return p === "pinned" || p === "low" ? p : "normal";
  }

  /** Compact "how long since this model was last asked for anything". */
  function formatIdleFor(lastUsedAt?: number): string {
    if (!Number.isFinite(lastUsedAt)) return "—";
    const seconds = Math.max(0, Math.round((Date.now() - Number(lastUsedAt)) / 1000));
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    return `${Math.round(minutes / 60)}h`;
  }

  function evaluateWatchdog() {
    const status = { ...(state.poolStats ?? {}), models: loadedPoolEntries };
    const result = evaluateWatch(watchState, toWatchSample(status, Date.now()), watchConfig);
    watchState = result.state;
    watchAlerts = result.active;
    if (result.raised.length > 0) notifyHighUsage(result.raised);
  }

  function dismissWatchAlerts() {
    watchState = dismissAllWatch(watchState);
    watchAlerts = [];
  }

  /**
   * The banner covers the case where Flint is on screen. It does not cover the case that
   * matters most — an agent driving the gateway while Flint is minimised — so an unfocused
   * window escalates to an OS notification instead.
   */
  async function notifyHighUsage(raised: any[]) {
    const body = `${formatAlertSummary(raised)}. ${formatAlertAdvice(loadedPoolEntries.length)}`;
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      if (await getCurrentWindow().isFocused()) return;
      const notification = await import("@tauri-apps/plugin-notification");
      let granted = await notification.isPermissionGranted();
      if (!granted) granted = (await notification.requestPermission()) === "granted";
      if (granted) notification.sendNotification({ title: "Flint — high memory usage", body });
    } catch {
      // No Tauri host (dev in a plain browser) or notifications refused: the banner stands.
    }
  }

  // One poll shared by the Monitor tab and the watchdog. Two independent timers would let
  // responses overlap and arrive out of order, and the watchdog measures elapsed time
  // between samples, so ordering is not cosmetic.
  let poolPollInFlight = false;
  async function pollResources() {
    if (poolPollInFlight) return;
    poolPollInFlight = true;
    try {
      await pollPoolStatus();
      evaluateWatchdog();
    } catch {
    } finally {
      poolPollInFlight = false;
    }
  }

  const filteredModels = $derived(
    sortModels(
      (state.models || []).filter((model: ModelInfo) => modelMatchesSearch(model, searchTerm)),
      modelSortMode,
    ),
  );
  const modelUpdateCount = $derived(
    (state.models || []).reduce(
      (count: number, model: ModelInfo) => count + ((model as any).updates?.length || 0),
      0,
    ),
  );

  // ---- BYOM: import an ONNX model folder that is not in the Foundry catalog ----

  let byomOpen = $state(false);
  let byomFolder = $state("");
  let byomName = $state("");
  let byomInspecting = $state(false);
  let byomBusy = $state("");
  let byomReport = $state<any>(null);
  let byomError = $state("");
  let byomTemplate = $state<Record<string, string> | null>(null);
  let byomPreset = $state("");
  let byomTemplateOpen = $state(false);

  /** Imported and linked models use a `local://` uri or Foundry's LocalRegistration provider. */
  function isLocalModel(model: any): boolean {
    if (String(model?.info?.uri || "").startsWith("local://")) return true;
    return model?.info?.providerType === "LocalRegistration";
  }

  const byomTemplateCheck = $derived(
    byomTemplate ? validatePromptTemplate(byomTemplate) : null,
  );

  function resetByom() {
    byomFolder = "";
    byomName = "";
    byomReport = null;
    byomError = "";
    byomTemplate = null;
    byomPreset = "";
    byomTemplateOpen = false;
    byomBusy = "";
  }

  async function pickByomFolder() {
    byomError = "";
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ directory: true, multiple: false, title: "Select an ONNX model folder" });
      if (typeof picked !== "string") return;
      byomFolder = picked;
      await inspectByomFolder();
    } catch (e: any) {
      byomError = `Could not open the folder picker: ${e?.message || e}`;
    }
  }

  async function inspectByomFolder() {
    if (!byomFolder) return;
    byomInspecting = true;
    byomError = "";
    byomReport = null;
    try {
      const report = await inspectModelFolder(byomFolder);
      byomReport = report;
      byomName = report.suggestedName || "";
      byomTemplate = report.detected.promptTemplate ? { ...report.detected.promptTemplate } : null;
      byomPreset = "";
      byomTemplateOpen = report.detected.task === 'embeddings' ? false : !report.detected.templateConfident;
    } catch (e: any) {
      byomError = e?.message || String(e);
    } finally {
      byomInspecting = false;
    }
  }

  function applyByomPreset(key: string) {
    byomPreset = key;
    const preset = (byomReport?.presets || TEMPLATE_PRESETS)[key];
    if (preset?.template) byomTemplate = { ...preset.template };
  }

  async function runByomImport(mode: "copy" | "link") {
    if (!byomReport?.ok || !byomName.trim()) return;
    byomBusy = mode;
    byomError = "";
    try {
      let result;
      if (mode === "link") {
        result = await linkModelFolder({ folderPath: byomFolder, name: byomName.trim() });
      } else {
        result = await importModelFolder({
          folderPath: byomFolder,
          name: byomName.trim(),
          // Only send a template when it differs from what the sidecar would pick anyway.
          promptTemplate: byomTemplateDirty() ? (byomTemplate as any) : undefined,
        });
      }
      const addedMessage = byomAddMessage(byomName.trim(), mode, result);
      if (result.catalogRefreshRequiresRestart) {
        statusMessage = `${addedMessage}. Restart Flint to let the model catalog detect the change.`;
        appendAppLog(statusMessage, "warn");
      } else {
        statusMessage = addedMessage;
        appendAppLog(addedMessage, result.registrationError ? "warn" : "info");
      }
      byomOpen = false;
      resetByom();
    } catch (e: any) {
      byomError = e?.message || String(e);
    } finally {
      byomBusy = "";
    }
  }

  function byomTemplateDirty(): boolean {
    const detected = byomReport?.detected?.promptTemplate;
    if (!detected || !byomTemplate) return false;
    return TEMPLATE_ROLES.some((r: string) => detected[r] !== byomTemplate?.[r]);
  }

  // ---- Editing the template of a model Flint already imported ----

  let templateEditAlias = $state<string | null>(null);
  let templateEdit = $state<Record<string, string> | null>(null);
  let templateEditPresets = $state<Record<string, any>>({});
  let templateEditSource = $state("");
  let templateEditError = $state("");
  let templateEditSaving = $state(false);

  const templateEditCheck = $derived(
    templateEdit ? validatePromptTemplate(templateEdit) : null,
  );

  async function openTemplateEditor(model: any) {
    templateEditAlias = model.alias;
    templateEdit = null;
    templateEditError = "";
    try {
      const res = await getModelTemplate(model.alias);
      templateEdit = { ...(res.promptTemplate as any) };
      templateEditPresets = res.presets || {};
      templateEditSource = res.templateSource || "";
    } catch (e: any) {
      templateEditError = e?.message || String(e);
    }
  }

  async function saveTemplateEdit() {
    if (!templateEditAlias || !templateEdit) return;
    templateEditSaving = true;
    templateEditError = "";
    try {
      const result = await setModelTemplate(templateEditAlias, templateEdit as any);
      const updatedMessage = `Updated prompt template for "${templateEditAlias}"`;
      if (result.catalogRefreshRequiresRestart) {
        statusMessage = `${updatedMessage}. Restart Flint to let the model catalog detect the change.`;
        appendAppLog(statusMessage, "warn");
      } else {
        appendAppLog(updatedMessage, "info");
      }
      templateEditAlias = null;
      templateEdit = null;
    } catch (e: any) {
      templateEditError = e?.message || String(e);
    } finally {
      templateEditSaving = false;
    }
  }

  // Persistence for chat history and current model
  const PERSIST_KEY = "flint-chat-persist";
  const PERSIST_BACKUP_KEY = "flint-chat-persist.corrupt";

  // Autosave stays disabled until every localStorage read has completed. Without this gate the
  // persistence effect below runs at mount (its old guard was always true because systemPrompt
  // has a non-empty default) and writes in-memory defaults over the saved blob before
  // restoreChat() ever reads it.
  let hydrated = $state(false);
  // Split by source: a successful chat write must not clear a conversation-store failure, and
  // neither write may clear the one-time hydration notice the user has not seen yet.
  let persistError = $state<string | null>(null);
  let conversationsError = $state<string | null>(null);
  let hydrationNotice = $state<string | null>(null);
  const storageError = $derived(persistError || conversationsError || hydrationNotice);

  /**
   * True while conversation data is only in application storage that a reinstall would take.
   *
   * Deliberately not part of `storageError`: that banner is dismissible, and dismissing a warning
   * does not make the data safe. This stays until the condition does.
   */
  const conversationsAtRisk = $derived(
    !conversationsWritable || conversationsBackedUp || settingsUnreadable || storageInventoryUnknown,
  );

  function dismissStorageError() {
    persistError = null;
    conversationsError = null;
    hydrationNotice = null;
  }

  // Captured before anything can write, so first-run detection is not fooled by our own writes.
  let hadPersistedChatAtLaunch = false;
  /**
   * The pre-v2 global thread exactly as found on disk, or undefined if there was none.
   *
   * Preserved verbatim so `persistChat` can rewrite its key without destroying it. See the
   * payload in `persistChat` for why it is neither dropped nor kept up to date.
   */
  let legacyThreadAtLaunch: unknown = undefined;

  // Load theme early (before first paint) to avoid flash
  try {
    const raw = localStorage.getItem(PERSIST_KEY);
    hadPersistedChatAtLaunch = !!raw;
    const storedTheme = readPersistedTheme(raw);
    if (storedTheme) theme = storedTheme;
  } catch {}

  /** `bind:checked` applies after an existing `change` listener, so persistChat() alone would
   * serialize the previous value. Read the event first, then persist. */
  function persistChatCheckbox(assign: (checked: boolean) => void) {
    return (e: Event) => {
      assign((e.currentTarget as HTMLInputElement).checked);
      persistChat();
    };
  }

  function persistChat() {
    // Every writer must honour this, not just the autosave effect: several call sites invoke
    // persistChat() directly, and any of them could otherwise replace a blob we failed to read
    // or failed to back up.
    if (!hydrated) return;
    try {
      localStorage.setItem(
        PERSIST_KEY,
        JSON.stringify({
          selectedModelAlias,
          selectedSTTModelAlias,
          selectedAccelerationPreference,
          // Frozen at launch rather than tracking the live thread. Conversations now live in the
          // v2 archive, so writing the thread here too would double every message against a ~5MB
          // localStorage budget. Rewriting the key without it would be worse: it is the only
          // remaining copy of the pre-v2 thread, kept both for rollback and as the migration
          // source if the archive commit failed. So it is preserved exactly and never extended.
          chatMessages: legacyThreadAtLaunch,
          // The baseline, not the values the loaded conversation happens to be using. Writing
          // the effective values here would republish one chat's model and persona as the
          // setting every conversation without an override inherits. The key names are
          // unchanged, so an older build still reads these as its globals.
          ...appSettingDefaultsToPersisted(appSettingDefaults, appMaxTokensGeneration),
          sidebarCollapsed,
          conversationListCollapsed,
          theme,
          modelRuntimeMeta,
          startupModels,
          autoStartService,
          autoRefreshCatalogOnStartup,
          defaultChatAlias,
          defaultAudioAlias,
          networkPort,
          networkBindAddress,
          keepServiceInBackground,
          benchmarkPreviewEnabled,
          devToolsEnabled,
          webToolsForNewChats,
          webHostBlocklistText,
          webToolsDefaultHintShown,
        }),
      );
      // Persist immediately so a failure is not sticky. Assigning the same value is a no-op in
      // Svelte 5, and not *reading* persistError keeps it out of the effect's dependencies.
      persistError = null;
    } catch (e: any) {
      persistError = `Settings and chat history could not be saved: ${e?.message || e}`;
      appendAppLog(`Persist failed: ${e?.message || e}`, 'error');
    }
  }

  /**
   * Keep unparseable bytes so they can be recovered by hand. Returns false when nothing could
   * be preserved, in which case the caller must stop writing to the live key — replacing it
   * would destroy the only copy.
   */
  function preserveCorruptValue(backupKey: string, raw: string): boolean {
    try {
      const existing = localStorage.getItem(backupKey);
      if (existing === raw) return true;
      if (existing === null) {
        localStorage.setItem(backupKey, raw);
        return true;
      }
      // A different blob is already parked there; keep both rather than choosing between them.
      localStorage.setItem(`${backupKey}.${Date.now()}`, raw);
      return true;
    } catch {
      return false;
    }
  }

  /** Restore persisted state. Returns false when autosave must stay disabled. */
  function restoreChat(): boolean {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(PERSIST_KEY);
    } catch (e: any) {
      // The saved blob may still be there and readable later; enabling autosave now would let
      // a default-state write replace it.
      // Older versions of Flint kept conversations inside this same record, so a value we cannot
      // read may hold messages that exist nowhere else.
      settingsUnreadable = true;
      hydrationNotice = `Saved settings could not be read (${e?.message || e}). Autosave is off for this session so existing data is left untouched.`;
      return false;
    }

    const parsed = parsePersistedState(raw);
    if (parsed.corrupt) {
      const preserved = preserveCorruptValue(PERSIST_BACKUP_KEY, raw as string);
      hydrationNotice = preserved
        ? `Saved settings were unreadable, so Flint started with defaults. A copy of the previous data was kept; use Export to save it to a file.`
        : `Saved settings are unreadable and a backup could not be written (storage may be full). Autosave is off so the existing data is left untouched.`;
      // The pre-v2 build stored the chat thread inside the settings value, so this blob can hold
      // the only surviving record of a conversation — and autosave is about to replace the live
      // key with defaults. Flagged whether or not the copy was written: a failed copy is the more
      // urgent case, not the lesser one.
      settingsUnreadable = true;
      return mayEnableAutosave(parsed, preserved);
    }
    const data = parsed.data;
    if (!data) return true;

    try {
      {
        if (data.selectedModelAlias)
          selectedModelAlias = data.selectedModelAlias;
        if (data.selectedSTTModelAlias)
          selectedSTTModelAlias = data.selectedSTTModelAlias;
        if (typeof data.selectedAccelerationPreference === "string") {
          selectedAccelerationPreference = data.selectedAccelerationPreference;
        }
        // Deliberately NOT restoring `data.chatMessages` into the visible thread. The legacy blob
        // holds the single pre-v2 global thread, which the archive migration has already imported
        // as its own "Recovered chat" conversation. Restoring it here would overwrite the thread
        // just loaded from the archive while it is still attributed to that conversation — so the
        // next save would write the legacy messages over a real conversation's history.
        // It is captured instead, so rewriting this key cannot destroy it.
        // Settings below are still restored: they are app-level and were never per-conversation.
        if (data.chatMessages !== undefined) legacyThreadAtLaunch = data.chatMessages;
        // The baseline every conversation without an override resolves against, and the seed
        // for the live values until a conversation is loaded over them.
        appSettingDefaults = readAppSettingDefaults(data, DEFAULT_APP_SETTINGS);
        appMaxTokensGeneration = persistedMaxTokensGeneration(data.maxTokensDefaultGeneration);
        systemPrompt = appSettingDefaults.systemPrompt;
        contextTurns = clampContextTurns(appSettingDefaults.contextTurns);
        showFullHistory = appSettingDefaults.showFullHistory;
        temperature = appSettingDefaults.temperature;
        maxTokens = appSettingDefaults.maxTokens;
        topP = appSettingDefaults.topP;
        topK = appSettingDefaults.topK;
        frequencyPenalty = appSettingDefaults.frequencyPenalty;
        presencePenalty = appSettingDefaults.presencePenalty;
        randomSeed = appSettingDefaults.randomSeed;
        webToolsEnabled = appSettingDefaults.webToolsEnabled;
        if (typeof data.sidebarCollapsed === 'boolean') {
          sidebarCollapsed = data.sidebarCollapsed;
        }
        if (typeof data.conversationListCollapsed === 'boolean') {
          conversationListCollapsed = data.conversationListCollapsed;
        }
        if (data.theme === 'light' || data.theme === 'dark') {
          theme = data.theme;
        }
        if (data.modelRuntimeMeta && typeof data.modelRuntimeMeta === "object") {
          modelRuntimeMeta = data.modelRuntimeMeta;
        }
        if (data.startupModels && typeof data.startupModels === "object") {
          startupModels = data.startupModels;
        }
        if (typeof data.autoStartService === 'boolean') autoStartService = data.autoStartService;
        if (typeof data.autoRefreshCatalogOnStartup === 'boolean') {
          autoRefreshCatalogOnStartup = data.autoRefreshCatalogOnStartup;
        }
        if (typeof data.keepServiceInBackground === 'boolean') keepServiceInBackground = data.keepServiceInBackground;
        if (typeof data.benchmarkPreviewEnabled === 'boolean') benchmarkPreviewEnabled = data.benchmarkPreviewEnabled;
        if (typeof data.devToolsEnabled === 'boolean') devToolsEnabled = data.devToolsEnabled;
        if (typeof data.defaultChatAlias === 'string') defaultChatAlias = data.defaultChatAlias;
        if (typeof data.defaultAudioAlias === 'string') defaultAudioAlias = data.defaultAudioAlias;
        if (typeof data.networkPort === 'number' && data.networkPort >= 1024 && data.networkPort <= 65535) {
          networkPort = data.networkPort;
          appliedNetworkPort = data.networkPort;
        }
        if (typeof data.networkBindAddress === 'string' && data.networkBindAddress) {
          networkBindAddress = data.networkBindAddress;
          appliedNetworkBindAddress = data.networkBindAddress;
          customBindOpen = isCustomBindAddress(data.networkBindAddress);
          customBindDraft = customBindOpen ? data.networkBindAddress.trim() : '';
        }
        if (typeof data.webToolsForNewChats === 'boolean') webToolsForNewChats = data.webToolsForNewChats;
        if (typeof data.webHostBlocklistText === 'string') webHostBlocklistText = data.webHostBlocklistText;
        if (data.webToolsDefaultHintShown === true) webToolsDefaultHintShown = true;
      }
      return true;
    } catch (e: any) {
      // A field-level failure leaves partially restored state; keeping autosave off would
      // strand the user with no persistence at all, so save but make the fault visible.
      hydrationNotice = `Some saved settings could not be restored: ${e?.message || e}`;
      return true;
    }
  }

  const networkSettingsDirty = $derived(
    Number(networkPort) !== Number(appliedNetworkPort) ||
      (networkBindAddress || '127.0.0.1').trim() !== (appliedNetworkBindAddress || '127.0.0.1').trim() ||
      (customBindOpen &&
        customBindDraft.trim() !== '' &&
        customBindDraft.trim() !== (appliedNetworkBindAddress || '127.0.0.1').trim()),
  );

  function isLoopbackBind(addr: string): boolean {
    const a = (addr || '').trim().toLowerCase();
    return a === '127.0.0.1' || a === 'localhost' || a === '::1';
  }

  type ConfirmChoice = "yes" | "no" | "unavailable";

  /** plugin:dialog|message. A thrown dialog is a cancel: window.confirm is not a granted command. */
  async function askConfirm(message: string, title: string): Promise<ConfirmChoice> {
    try {
      return (await confirmDialog(message, { title, kind: "warning" })) === true ? "yes" : "no";
    } catch (error) {
      statusMessage = error instanceof Error && error.message
        ? error.message
        : "Confirmation could not be shown, so this was cancelled.";
      return "unavailable";
    }
  }

  async function confirmExposeNetwork(addr: string): Promise<boolean> {
    const label = (addr || '').trim() || 'a non-loopback address';
    const choice = await askConfirm(
      `Bind the local inference service to ${label}?\n\n` +
        `Other devices on the network may be able to reach your models and chat traffic. ` +
        `Only continue on a trusted network with an appropriate firewall.\n\n` +
        `OK to continue, Cancel to keep the current bind address.`,
      "Expose local service",
    );
    return choice === "yes";
  }

  function isCustomBindAddress(addr: string): boolean {
    const trimmed = (addr || '').trim();
    return trimmed !== '' && trimmed !== '127.0.0.1' && trimmed !== '0.0.0.0';
  }

  function openCustomBind() {
    bindSelectionGeneration += 1;
    customBindOpen = true;
    if (isCustomBindAddress(networkBindAddress)) {
      customBindDraft = networkBindAddress.trim();
    } else if (!customBindDraft || customBindDraft === '127.0.0.1' || customBindDraft === '0.0.0.0') {
      customBindDraft = '';
    }
  }

  /** Accept a custom listen address only after a non-loopback value is confirmed. */
  async function commitCustomBindAddress(raw: string): Promise<boolean> {
    if (customBindCommitTask) return customBindCommitTask;
    const bindSelection = ++bindSelectionGeneration;
    let resolveCommit!: (accepted: boolean) => void;
    const task = new Promise<boolean>((resolve) => {
      resolveCommit = resolve;
    });
    customBindCommitTask = task;
    let acceptedCommit = false;
    try {
      const next = (raw || '').trim();
      const accepted = (networkBindAddress || '127.0.0.1').trim();
      if (next === accepted) {
        customBindDraft = isCustomBindAddress(next) ? next : '';
        customBindOpen = isCustomBindAddress(next);
        acceptedCommit = true;
        return true;
      }
      if (!next) {
        customBindDraft = isCustomBindAddress(accepted) ? accepted : '';
        return false;
      }
      if (!isLoopbackBind(next)) {
        const acceptedExpose = await confirmExposeNetwork(next === '0.0.0.0' ? '0.0.0.0 (all interfaces)' : next);
        // Loopback, another preset, or Discard can land while this dialog is open.
        if (bindSelection !== bindSelectionGeneration) return false;
        if (!customBindOpen || customBindDraft.trim() !== next) return false;
        if (!acceptedExpose) {
          customBindDraft = isCustomBindAddress(accepted) ? accepted : '';
          return false;
        }
      }
      networkBindAddress = next;
      customBindOpen = isCustomBindAddress(next);
      customBindDraft = customBindOpen ? next : '';
      persistChat();
      acceptedCommit = true;
      return true;
    } finally {
      resolveCommit(acceptedCommit);
      setTimeout(() => {
        if (customBindCommitTask === task) customBindCommitTask = null;
      }, 0);
    }
  }

  /** Select a bind-address option; confirm when leaving loopback. */
  async function selectBindAddress(next: string) {
    const bindSelection = ++bindSelectionGeneration;
    const prev = (networkBindAddress || '127.0.0.1').trim();
    const nextTrim = (next || '').trim();
    const nextExposes = nextTrim === '0.0.0.0' || (nextTrim !== '' && !isLoopbackBind(nextTrim));
    if (nextExposes && isLoopbackBind(prev)) {
      const confirmLabel = nextTrim === '0.0.0.0' ? '0.0.0.0 (all interfaces)' : nextTrim;
      if (!(await confirmExposeNetwork(confirmLabel))) return;
      if (bindSelection !== bindSelectionGeneration) return;
    }
    customBindOpen = false;
    networkBindAddress = nextTrim;
    persistChat();
  }

  function discardNetworkSettings() {
    bindSelectionGeneration += 1;
    networkPort = appliedNetworkPort;
    networkBindAddress = appliedNetworkBindAddress;
    customBindOpen = isCustomBindAddress(networkBindAddress);
    customBindDraft = customBindOpen ? networkBindAddress.trim() : '';
    persistChat();
  }

  function markNetworkSettingsApplied() {
    appliedNetworkPort = Number(networkPort) || 5272;
    appliedNetworkBindAddress = (networkBindAddress || '127.0.0.1').trim() || '127.0.0.1';
  }

  async function applyNetworkSettings() {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    const port = Number(networkPort);
    if (!Number.isFinite(port) || port < 1024 || port > 65535) {
      statusMessage = 'Port must be between 1024 and 65535';
      return;
    }
    // A typed custom address is not accepted until this confirm. Blur's in-flight
    // confirm is the same task. Cancel leaves the previous address alone.
    const draft = customBindDraft.trim();
    const acceptedBind = (networkBindAddress || '127.0.0.1').trim();
    if (customBindCommitTask || (customBindOpen && draft !== '' && draft !== acceptedBind)) {
      const committed = await commitCustomBindAddress(draft);
      if (!committed) return;
    }
    const bind = (networkBindAddress || '127.0.0.1').trim();
    if (!bind) {
      statusMessage = 'Enter a custom bind address, or choose loopback / all interfaces';
      return;
    }
    // Custom IP-ish validation (allow hostnames lightly; reject obvious junk)
    if (!isLoopbackBind(bind) && bind !== '0.0.0.0') {
      if (!/^[\w.:%-]+$/.test(bind)) {
        statusMessage = 'Custom bind address looks invalid';
        return;
      }
    }

    if (!isLoopbackBind(bind) && isLoopbackBind(appliedNetworkBindAddress)) {
      if (!(await confirmExposeNetwork(bind))) return;
    }

    if (state.serviceRunning) {
      const restartOk = await askConfirm(
        `Apply network settings and restart the local service?\n\n` +
          `New listen address: ${bind}:${port}\n` +
          `Active connections to the OpenAI-compatible endpoint will drop briefly.`,
        "Restart local service",
      );
      if (restartOk !== "yes") return;
    }

    const blockedAfterConfirm = blockedByExclusivePoolRun();
    if (blockedAfterConfirm) {
      statusMessage = blockedAfterConfirm;
      return;
    }
    if ((networkBindAddress || '127.0.0.1').trim() !== bind || Number(networkPort) !== port) return;
    networkApplyBusy = true;
    const release = beginPoolMutation();
    try {
      networkPort = port;
      networkBindAddress = bind;
      persistChat();

      const wasRunning = !!state.serviceRunning;
      // No clearing of the SDK latch: an explicit transition bypasses the guard by not passing
      // `convenience`, so it needs no authorization, and clearing the shared latch would also
      // release any convenience start already queued behind the lock. The mirror is refreshed
      // from the attempt's own outcome below.
      if (wasRunning) {
        statusMessage = 'Restarting service with new network settings…';
        appendAppLog(`Restarting service for network change → ${bind}:${port}`);
        await stopService();
        updateStateFromSdk();
      }

      if (wasRunning) {
const ep = await startSvc(
  selectedModelAlias || undefined,
  selectedAccelerationPreference === 'auto' ? undefined : selectedAccelerationPreference,
);
updateStateFromSdk();
        statusMessage = `Service restarted at ${ep} (bound ${bind}:${port})`;
        appendAppLog(`Service restarted at ${ep} (bind ${bind}:${port})`);
      } else {
        markNetworkSettingsApplied();
        statusMessage = `Network settings saved (${bind}:${port}). Start the service to listen.`;
        appendAppLog(`Network settings applied for next start: ${bind}:${port}`);
      }
    } catch (e: any) {
      serviceStartUncertain = isServiceStartUncertain();
      statusMessage = `Failed to apply network settings: ${e?.message || e}`;
      appendAppLog(`Network settings apply failed: ${e?.message || e}`, 'error');
      updateStateFromSdk();
    } finally {
      release();
      networkApplyBusy = false;
    }
  }

  function startSvc(alias?: string, preferredEp?: string, opts?: { convenience?: boolean }) {
    return startService(
      networkPort,
      alias,
      preferredEp,
      networkBindAddress || undefined,
      opts,
    ).then((ep) => {
      markNetworkSettingsApplied();
      return ep;
    });
  }

  // Mirrors the SDK lock, including queued work. Real serialization lives in sdk.ts.
  const serviceTransitionBusy = $derived(!!state.runtime?.transitioning);
  // Label from the SDK start phase, not "busy and not running" — stop/unload also
  // clear serviceRunning while transitioning, and a restart keeps it true until the
  // new endpoint is confirmed.
  const serviceStarting = $derived(state.runtime?.service === 'starting');

  /**
   * Mirrors the SDK's stand-down state for display only.
   *
   * The authoritative flag lives in `sdk.ts`, checked under the service-transition lock: a flag
   * consulted here, before queuing, would let two convenience starts both pass while neither had
   * run, so the first one's uncertainty could not stop the second. This copy exists so the UI can
   * say why convenience starts are standing down.
   */
  let serviceStartUncertain = $state(false);

  /**
   * Start the service for a model on a convenience path.
   *
   * These call sites are opportunistic: the user asked to load or chat with a model, not to
   * perform a service transition. So an ordinary failure is logged rather than raised. An
   * *uncertain* one is different — the start may have taken effect — and it surfaces.
   *
   * Returns *why* it did not start. "Already running" and "stood down after an unestablished
   * outcome" must not both read as successful continuation to a caller about to announce ready.
   */
  /** What became of a convenience service start. */
  type ServiceStartOutcome = "started" | "already-running" | "blocked" | "failed";

  /** An attempt's outcome plus the error behind it, so callers can preserve the cause. */
  type ServiceStartAttempt = { result: ServiceStartOutcome; error?: any };

  /**
   * The clause to append to a "ready" message when the service did not actually start.
   *
   * A sticky stand-down is defensible; a sticky stand-down the user cannot see, announced as
   * "ready", is not — the model is selected but nothing is serving it.
   */
  function serviceQualifier(result: ServiceStartOutcome): string {
    if (result === "blocked")
      return " The service did not start: an earlier start never reported its outcome. Start it from Settings when you have checked.";
    if (result === "failed") return " The service could not be started.";
    return "";
  }

  async function startServiceForModel(alias: string): Promise<ServiceStartAttempt> {
    if (state.serviceRunning) return { result: "already-running" };
    // A service that is not already running has to be (re)started, and the sidecar's start
    // path clears its whole in-memory pool before the new listener comes up. That would wipe
    // out a benchmark run's pinned/loaded targets, so this is a pool mutation in its own right
    // — not just a convenience for the caller's own model.
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return { result: "failed", error: new Error(blocked) };
    }
    const release = beginPoolMutation();
    try {
      await startSvc(
        alias,
        selectedAccelerationPreference === "auto" ? undefined : selectedAccelerationPreference,
        { convenience: true },
      );
      // Read back rather than assumed: the SDK owns the latch and retires it on a start that
      // reported its own outcome.
      serviceStartUncertain = isServiceStartUncertain();
      return { result: "started" };
    } catch (e: any) {
      console.warn("Auto-start service failed", e);
      if (isUncertainOutcome(e)) {
        serviceStartUncertain = true;
        statusMessage = e?.message || String(e);
        return { result: "blocked", error: e };
      }
      serviceStartUncertain = isServiceStartUncertain();
      return { result: serviceStartUncertain ? "blocked" : "failed", error: e };
    } finally {
      release();
    }
  }

  /**
   * Make the service usable for `alias` with the least disruption.
   *
   * If the service is already up we load the model in place rather than restarting, because a
   * restart would evict every other resident model and reset usage counters — an "Ensure
   * service" action must not do that. Runs inside the SDK's service-transition lock so a
   * concurrent Stop or Apply cannot tear the service down mid-load.
   *
   * Note: `preferredEp` can only be applied when the service is (re)started. On the
   * already-running path the caller is told the existing acceleration setting stands.
   */
  async function ensureServiceRunning(
    alias?: string,
    preferredEp?: string,
    opts?: { convenience?: boolean },
  ): Promise<string | undefined> {
    // Both branches below can mutate the pool: a not-yet-running service is (re)started (which
    // clears the sidecar's resident set), and an already-running one may still get a fresh
    // `alias` loaded into it. Either must be fenced against an active benchmark run.
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      throw new Error(blocked);
    }
    const release = beginPoolMutation();
    try {
      const ensured = await sdkEnsureServiceRunning(
        networkPort,
        alias,
        preferredEp,
        networkBindAddress || undefined,
        opts,
      );
      if (ensured.started) markNetworkSettingsApplied();
      if (alias) {
        const resident = loadedPoolEntries.some((e: any) => e.alias === alias);
        if (!resident) await sdkLoadModel({ alias }, "audio");
        if (preferredEp && !ensured.started) {
          appendAppLog(
            `Ensure service: ${alias} loaded into the running service (left up to preserve other loaded models); acceleration preference "${preferredEp}" is applied per transcription request.`,
          );
        }
      }
      return ensured.endpoint;
    } finally {
      release();
    }
  }

  async function refreshWslStatus() {
    wslBusy = true;
    wslMessage = '';
    try {
      wslStatus = await getWslStatus();
      if (wslStatus?.mirrored) wslRestartPending = false;
    } catch (e: any) {
      wslMessage = `Could not check WSL: ${e?.message || e}`;
    } finally {
      wslBusy = false;
    }
  }

  async function enableWslMirrored() {
    const configPath = wslStatus?.configPath || '%UserProfile%\\.wslconfig';
    const ok = await askConfirm(
      `Enable WSL mirrored networking?\n\n` +
        `This writes networkingMode=mirrored into ${configPath} ` +
        `(a backup of the original is kept next to it). ` +
        `Other settings in the file are left untouched.\n\n` +
        `The change takes effect after WSL restarts.`,
      "Enable WSL mirrored networking",
    );
    if (ok !== "yes") return;
    wslBusy = true;
    wslMessage = '';
    try {
      const result = await enableWslMirroredNetworking();
      wslRestartPending = result.restartRequired;
      wslMessage = result.changed
        ? `Mirrored networking written to ${result.configPath}. Restart WSL to apply.`
        : 'Mirrored networking was already enabled.';
      appendAppLog(`WSL mirrored networking ${result.changed ? 'enabled' : 'already enabled'} (${result.configPath})`);
      wslStatus = await getWslStatus();
    } catch (e: any) {
      wslMessage = `Failed to update .wslconfig: ${e?.message || e}`;
      appendAppLog(`WSL mirrored enable failed: ${e?.message || e}`, 'error');
    } finally {
      wslBusy = false;
    }
  }

  async function restartWsl() {
    const ok = await askConfirm(
      `Restart WSL now?\n\n` +
        `This runs "wsl --shutdown", which terminates every running WSL distro ` +
        `and anything inside them (shells, servers, editors). WSL starts again ` +
        `automatically the next time you open it.`,
      "Restart WSL",
    );
    if (ok !== "yes") return;
    wslBusy = true;
    wslMessage = '';
    try {
      await shutdownWsl();
      wslRestartPending = false;
      wslMessage = 'WSL shut down. On next launch it comes back with mirrored networking — WSL clients can then use the loopback URL.';
      appendAppLog('WSL shut down to apply mirrored networking');
      wslStatus = await getWslStatus();
    } catch (e: any) {
      wslMessage = `Failed to restart WSL: ${e?.message || e}`;
      appendAppLog(`WSL shutdown failed: ${e?.message || e}`, 'error');
    } finally {
      wslBusy = false;
    }
  }

  $effect(() => {
    // Persist on any change to saved state. Dependencies are tracked through persistChat()'s
    // reads; the hydrated gate keeps mount-time defaults from overwriting the saved blob
    // regardless of whether this effect or onMount runs first.
    if (!hydrated) return;
    persistChat();
  });

  function setModelRuntimeMeta(
    alias: string,
    patch: Partial<{ downloadedAt?: string; lastUsedAcceleration?: string }>,
  ) {
    if (!alias) return;
    modelRuntimeMeta = {
      ...modelRuntimeMeta,
      [alias]: {
        ...(modelRuntimeMeta[alias] || {}),
        ...patch,
      },
    };
    persistChat();
  }

  // Apply theme
  $effect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    // Persist immediately — but never before hydration, or this read-modify-write would
    // create/alter the persisted blob ahead of restoreChat().
    if (!hydrated) return;
    try {
      const existing = JSON.parse(localStorage.getItem(PERSIST_KEY) || '{}');
      if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return;
      existing.theme = theme;
      localStorage.setItem(PERSIST_KEY, JSON.stringify(existing));
    } catch {}
  });

  // Monitor tab polling — 5s while active, pauses when tab hidden, clears on view change
  $effect(() => {
    if (currentView !== 'monitor') return;

    async function pollMonitor() {
      if (document.hidden) return;
      try {
        const [log] = await Promise.all([
          getAccessLog(),
          pollResources(),
        ]);
        if (!monitorLogPaused) {
          monitorLog = (log ?? []).slice(-100).reverse();
        }
      } catch {}
    }

    pollMonitor();
    const interval = setInterval(pollMonitor, 5000);
    return () => clearInterval(interval);
  });

  // Watchdog polling — deliberately not tied to a tab or to window visibility. The whole
  // point is to catch pressure while the user is somewhere else and an external client is
  // loading models through the gateway. Slower while nothing is resident, because with an
  // empty pool there is nothing to warn about and the accelerator probe shells out.
  $effect(() => {
    if (!watchConfig.enabled) return;
    if (!state.serviceRunning) return;
    if (currentView === 'monitor') return; // the 5s poll above already feeds the watchdog

    const resident = loadedPoolEntries.length > 0;
    const interval = setInterval(pollResources, resident ? 30000 : 60000);
    return () => clearInterval(interval);
  });

  // Re-apply the rules whenever the sidecar is (re)started, since it keeps them in memory
  // only and would otherwise come back up with eviction silently switched off.
  // untrack: this effect must fire on serviceRunning changes only. pushMemorySettings reads
  // evictionConfig/modelPriorities synchronously and (on normalization) writes evictionConfig
  // back, so tracking those reads turns the effect into a push → assign → push loop.
  $effect(() => {
    if (!state.serviceRunning) return;
    untrack(() => pushMemorySettings());
  });

  async function refreshMonitorNow() {
    const log = await getAccessLog().catch(() => []);
    monitorLog = (log ?? []).slice(-100).reverse();
    await pollPoolStatus().catch(() => {});
  }

  /** Monitor's Unload button — guarded the same as the Models tab's unload/delete actions so a
   * benchmark run's pinned target can't be unloaded from here either. */
  async function unloadFromMonitor(alias: string) {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    const release = beginPoolMutation();
    try {
      await sdkUnloadModel({ alias }).then(refreshMonitorNow);
    } finally {
      release();
    }
  }

  function makeCompareSlot(
    model: any,
    variant?: { id: string; deviceType?: string | null; executionProvider?: string | null } | null,
  ): CompareSlot {
    const alias = model.alias;
    const variantId = variant?.id ?? null;
    // Prefer explicit variant metadata; else catalog selected-variant runtime.
    const rt = model?.info?.runtime || model?.info?.info?.runtime || {};
    const deviceType = variant?.deviceType ?? rt.deviceType ?? null;
    const executionProvider = variant?.executionProvider ?? rt.executionProvider ?? null;
    let label = alias;
    if (variant || deviceType || executionProvider) {
      const badge = accelBadgeInfo(deviceType ?? null, executionProvider ?? null);
      label = variant ? `${alias} · ${badge.label}` : `${alias} · ${badge.label}`;
    }
    return {
      key: compareSlotKey(alias, variantId),
      alias,
      variantId,
      label,
      deviceType,
      executionProvider,
    };
  }

  function isSlotInPool(slot: CompareSlot): boolean {
    return loadedPoolEntries.some(
      (e: any) =>
        e.alias === slot.alias &&
        (slot.variantId ? e.variantId === slot.variantId : true),
    );
  }

  function isVariantCached(model: any, variantId: string | null): boolean {
    if (!model) return false;
    if (!variantId) return !!model.isCached;
    const v = (model.variants || []).find((x: any) => x.id === variantId);
    return !!(v?.cached ?? model.isCached);
  }

  /** Infer where a compare slot will load: CPU system RAM vs GPU VRAM vs NPU. */
  function resolveSlotRuntime(slot: CompareSlot): { device: string; ep: string; variantId: string } {
    const model = state.models.find((m: ModelInfo) => m.alias === slot.alias);
    let device = String(slot.deviceType || "").toLowerCase();
    let ep = String(slot.executionProvider || "").toLowerCase();
    let variantId = String(slot.variantId || "").toLowerCase();

    if (slot.variantId && model) {
      const v = ((model as any).variants || []).find((x: any) => x.id === slot.variantId);
      if (v) {
        if (!device) device = String(v.deviceType || "").toLowerCase();
        if (!ep) ep = String(v.executionProvider || "").toLowerCase();
      }
    }
    // Default (no explicit variant): use catalog selected-variant runtime if present
    if (!slot.variantId && model) {
      const rt = model.info?.runtime || model.info?.info?.runtime || {};
      if (!device) device = String(rt.deviceType || "").toLowerCase();
      if (!ep) ep = String(rt.executionProvider || "").toLowerCase();
      if (!variantId) variantId = String(model.info?.id || model.info?.info?.id || "").toLowerCase();
    }

    return { device, ep, variantId };
  }

  function resolveSlotTarget(slot: CompareSlot): "cpu" | "gpu" | "npu" | "unknown" {
    const { device, ep, variantId } = resolveSlotRuntime(slot);
    const kind = publishedAccelerationKind({
      id: variantId,
      deviceType: device,
      executionProvider: ep,
    });
    if (kind === "GPU") return "gpu";
    if (kind === "NPU") return "npu";
    if (kind === "CPU") return "cpu";
    return "unknown";
  }

  function slotUsesCuda(slot: CompareSlot): boolean {
    const { ep, variantId } = resolveSlotRuntime(slot);
    return isCudaVariant(ep, variantId);
  }

  function slotTargetLabel(target: "cpu" | "gpu" | "npu" | "unknown"): string {
    if (target === "gpu") return "GPU VRAM";
    if (target === "npu") return "NPU";
    if (target === "cpu") return "System RAM";
    return "Unknown device";
  }

  /** Weight size in MB for a slot (variant file size preferred). */
  function estimateSlotWeightMb(slot: CompareSlot): number {
    const model = state.models.find((m: ModelInfo) => m.alias === slot.alias);
    if (!model) return 512;
    if (slot.variantId) {
      const v = ((model as any).variants || []).find((x: any) => x.id === slot.variantId);
      if (v?.fileSizeMb != null && Number(v.fileSizeMb) > 0) return Number(v.fileSizeMb);
    }
    return parseModelSizeMb(model) || 512;
  }

  /**
   * Estimated memory on the *target* device for a slot.
   * GPU: weights × 1.15 (VRAM) + small host RAM overhead tracked separately.
   * CPU: weights × 1.5 (host RAM including KV).
   * NPU: weights often still stage via host; count primarily as host + note NPU unknown.
   */
  function estimateSlotDeviceMb(slot: CompareSlot): { target: "cpu" | "gpu" | "npu" | "unknown"; deviceMb: number; hostRamMb: number } {
    const target = resolveSlotTarget(slot);
    const weight = estimateSlotWeightMb(slot);
    if (target === "gpu") {
      return {
        target,
        deviceMb: Math.round(weight * 1.15),
        // Host still holds some activations/runtime
        hostRamMb: Math.round(Math.min(2048, Math.max(256, weight * 0.15))),
      };
    }
    if (target === "npu") {
      return {
        target,
        deviceMb: Math.round(weight * 1.1), // often opaque; treat like dedicated if unknown
        hostRamMb: Math.round(Math.min(3072, Math.max(512, weight * 0.35))),
      };
    }
    // CPU / unknown → host RAM
    return {
      target: target === "unknown" ? "unknown" : "cpu",
      deviceMb: Math.round(weight * 1.5),
      hostRamMb: Math.round(weight * 1.5),
    };
  }

  /** @deprecated use estimateSlotDeviceMb — kept for chip shorthand */
  function estimateSlotRuntimeMb(slot: CompareSlot): number {
    const e = estimateSlotDeviceMb(slot);
    return e.target === "gpu" || e.target === "npu" ? e.deviceMb : e.hostRamMb;
  }

  function formatMbShort(mb: number): string {
    if (!Number.isFinite(mb) || mb < 0) return "?";
    if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
    return `${Math.round(mb)} MB`;
  }

  function getGpuVramSummary(cudaOnly: boolean): {
    totalMb: number;
    freeMb: number;
    usedMb: number;
    count: number;
    maxFreeMb: number;
    names: string[];
    telemetryKnown: boolean;
  } {
    // CUDA loads see only the selector the running child was spawned with (not the pending picker
    // value); other providers (DirectML, WebGPU) keep the unrestricted inventory.
    const all = state.poolStats?.accelerators || [];
    const gpus = (cudaOnly ? cudaVisibleAccelerators(all, runtimeGpuApplied) : all).filter(
      (a) => a.kind === "gpu",
    );
    let freeMb = 0;
    let usedMb = 0;
    let maxFreeMb = 0;
    let telemetryKnown = false;
    const names: string[] = [];
    for (const g of gpus) {
      names.push(g.name);
      if (g.totalMb != null) totalMb += g.totalMb;
      if (g.freeMb != null) {
        telemetryKnown = true;
        freeMb += g.freeMb;
        maxFreeMb = Math.max(maxFreeMb, g.freeMb);
      } else if (g.totalMb != null && g.usedMb != null) {
        telemetryKnown = true;
        const f = Math.max(0, g.totalMb - g.usedMb);
        freeMb += f;
        maxFreeMb = Math.max(maxFreeMb, f);
      }
      if (g.usedMb != null) usedMb += g.usedMb;
    }
    return { totalMb, freeMb, usedMb, count: gpus.length, maxFreeMb, names, telemetryKnown };
  }

  type CompareMemPlan = {
    freeRamMb: number;
    totalRamMb: number;
    headroomRamMb: number;
    freeVramMb: number;
    maxFreeVramMb: number;
    totalVramMb: number;
    vramAvailable: boolean;
    perSlot: Array<{
      key: string;
      label: string;
      target: "cpu" | "gpu" | "npu" | "unknown";
      deviceMb: number;
      hostRamMb: number;
      alreadyLoaded: boolean;
    }>;
    needAllRamMb: number;
    needOneRamMb: number;
    needAllVramMb: number;
    needOneVramMb: number;
    fitsAll: boolean;
    fitsOneAtATime: boolean;
    ramOkAll: boolean;
    ramOkOne: boolean;
    vramOkAll: boolean;
    vramOkOne: boolean;
    vramUnknown: boolean;
    vramAllFailureDetails: string[];
    vramOneFailureDetails: string[];
  };

  function buildCompareMemoryPlan(slots: CompareSlot[]): CompareMemPlan {
    const freeRamMb = Number(state.poolStats?.freeMemMb ?? 0);
    const totalRamMb = Number(state.poolStats?.totalMemMb ?? 0);
    const headroomRamMb = Math.min(
      Math.max(1536, Math.round(totalRamMb * 0.12) || 1536),
      Math.max(2048, Math.round(totalRamMb * 0.25) || 2048),
    );
    const vramAll = getGpuVramSummary(false);
    const vramCuda = getGpuVramSummary(true);
    const perSlot = slots.map((slot) => {
      const est = estimateSlotDeviceMb(slot);
      return {
        key: slot.key,
        label: slot.label,
        target: est.target,
        deviceMb: est.deviceMb,
        hostRamMb: est.hostRamMb,
        alreadyLoaded: isSlotInPool(slot),
        cuda: est.target === "gpu" && slotUsesCuda(slot),
      };
    });

    const pending = perSlot.filter((s) => !s.alreadyLoaded);
    const needAllRamMb = pending.reduce((sum, s) => sum + s.hostRamMb, 0);
    const needOneRamMb = pending.reduce((max, s) => Math.max(max, s.hostRamMb), 0);
    const gpuPending = pending.filter((s) => s.target === "gpu");
    const needAllVramMb = gpuPending.reduce((sum, s) => sum + s.deviceMb, 0);
    const needOneVramMb = gpuPending.reduce((max, s) => Math.max(max, s.deviceMb), 0);
    const cudaPending = gpuPending.filter((s) => s.cuda);
    const otherPending = gpuPending.filter((s) => !s.cuda);
    const admission = planVramAdmission(
      cudaPending.map((s) => s.deviceMb),
      otherPending.map((s) => s.deviceMb),
      vramCuda,
      vramAll,
    );
    const describeVramFailure = (failure: (typeof admission.allFailures)[number]) => {
      const view = failure.view === "cuda" ? vramCuda : vramAll;
      const device =
        failure.provider === "combined"
          ? "combined GPU inventory"
          : failure.provider === "cuda"
            ? view.names.length === 1
              ? `CUDA GPU ${view.names[0]}`
              : "best CUDA-visible GPU"
            : view.names.length === 1
              ? `GPU ${view.names[0]} for non-CUDA providers`
              : "GPU inventory for non-CUDA providers";
      return `${device}: need ~${formatMbShort(failure.needMb)}, usable budget ~${formatMbShort(failure.budgetMb)}`;
    };

    // Display the CUDA view only when every pending GPU slot is CUDA; mixed runs show the full inventory.
    const vram = admission.displayView === "cuda" ? vramCuda : vramAll;
    const { free: freeVramMb } = vramBudgetOf(vram);

    const ramBudget = Math.max(0, freeRamMb - headroomRamMb);
    const hasGpuSlots = perSlot.some((s) => s.target === "gpu");
    const vramAvailable = vramBudgetOf(vram).known;
    // Missing telemetry for any class that needs it warns (vramUnknown) rather than failing.
    const vramUnknown = hasGpuSlots && (!vramAvailable || admission.unknown);

    const ramOkAll = needAllRamMb <= ramBudget;
    const ramOkOne = needOneRamMb <= ramBudget;
    const vramOkAll = !hasGpuSlots || admission.okAll;
    const vramOkOne = !hasGpuSlots || admission.okOne;

    return {
      freeRamMb,
      totalRamMb,
      headroomRamMb,
      freeVramMb,
      maxFreeVramMb: vram.maxFreeMb,
      totalVramMb: vram.totalMb,
      vramAvailable,
      perSlot,
      needAllRamMb,
      needOneRamMb,
      needAllVramMb,
      needOneVramMb,
      fitsAll: ramOkAll && vramOkAll,
      fitsOneAtATime: ramOkOne && vramOkOne,
      ramOkAll,
      ramOkOne,
      vramOkAll,
      vramOkOne,
      vramUnknown,
      vramAllFailureDetails: admission.allFailures.map(describeVramFailure),
      vramOneFailureDetails: admission.oneFailures.map(describeVramFailure),
    };
  }

  const compareMemoryPlan = $derived(buildCompareMemoryPlan(compareSlots));

  function addCompareSlot(slot: CompareSlot) {
    if (compareSlots.some((s) => s.key === slot.key)) {
      statusMessage = `Already in the arena: ${slot.label}`;
      return;
    }
    if (compareSlots.length >= COMPARE_MAX_SLOTS) {
      statusMessage = `The arena supports at most ${COMPARE_MAX_SLOTS} models`;
      return;
    }
    compareSlots = [...compareSlots, slot];
    compareResults = {};
  }

  function removeCompareSlot(key: string) {
    compareSlots = compareSlots.filter((s) => s.key !== key);
    const next = { ...compareResults };
    delete next[key];
    compareResults = next;
  }

  function arenaStorage(): Storage | null {
    // Reaching the property can itself throw when site data is blocked.
    try {
      return localStorage;
    } catch {
      return null;
    }
  }

  function loadCompareHistory() {
    const storage = arenaStorage();
    if (!storage) {
      compareHistoryWritable = false;
      appendAppLog(
        'Saved arena runs could not be read on this device, so new runs will not be saved this session.',
        'error',
      );
      return;
    }
    const loaded = loadComparisonHistory(storage);
    compareHistoryWritable = loaded.writable;
    // Non-writable loads return empty history even when storage was not rewritten.
    if (loaded.writable) compareHistory = loaded.history;
    if (loaded.notice) appendAppLog(loaded.notice, loaded.writable ? 'warn' : 'error');
  }

  /** Returns false (and surfaces why) instead of silently reporting a save as if it succeeded. */
  function persistCompareHistory(): boolean {
    if (!compareHistoryWritable) {
      appendAppLog('Arena run history is not writable this session; not saved.', 'error');
      return false;
    }
    const storage = arenaStorage();
    if (!storage) {
      compareHistoryWritable = false;
      appendAppLog('Arena run history is not writable this session; not saved.', 'error');
      return false;
    }
    const saved = saveComparisonHistory(storage, compareHistory);
    if (!saved.ok) {
      appendAppLog(`Arena run history save failed: ${saved.error}`, 'error');
    }
    return saved.ok;
  }

  function saveCurrentComparison() {
    if (!comparePrompt.trim() || Object.keys(compareResults).length === 0 || compareSlots.length < 2) {
      statusMessage = "Run the arena first, then save.";
      return;
    }
    const entry: SavedComparison = {
      id: `cmp-${Date.now()}`,
      createdAt: Date.now(),
      prompt: comparePrompt.trim(),
      slots: compareSlots.map((s) => ({ ...s })),
      results: cloneCompareResults(compareResults),
    };
    const nextHistory = [entry, ...compareHistory].slice(0, COMPARE_HISTORY_MAX);
    const previousHistory = compareHistory;
    compareHistory = nextHistory;
    if (persistCompareHistory()) {
      statusMessage = "Arena run saved for review";
    } else {
      compareHistory = previousHistory;
      statusMessage = "Arena run could not be saved — see App Log.";
    }
  }

  function openSavedComparison(entry: SavedComparison) {
    compareReviewId = entry.id;
    compareSlots = entry.slots.map((s) => ({ ...s }));
    comparePrompt = entry.prompt;
    compareResults = cloneCompareResults(entry.results);
    // A saved run's results are a new logical message for any reused slot/MessageRenderer
    // instance, exactly like a fresh "Run comparison" — bump the same generation counter so
    // per-message state (thinking toggle, cached render) doesn't leak from whatever was
    // previously showing in that slot.
    compareRunGeneration++;
    compareHistoryOpen = false;
    statusMessage = `Reviewing arena run from ${new Date(entry.createdAt).toLocaleString()}`;
  }

  function deleteSavedComparison(id: string) {
    const previousHistory = compareHistory;
    compareHistory = compareHistory.filter((h) => h.id !== id);
    if (!persistCompareHistory()) {
      compareHistory = previousHistory;
      return;
    }
    if (compareReviewId === id) compareReviewId = null;
  }

  /** Download slot weights if missing. Does not load into memory. */
  async function ensureCompareSlotDownloaded(slot: CompareSlot): Promise<void> {
    const model = state.models.find((m: ModelInfo) => m.alias === slot.alias);
    if (!model) throw new Error("Not found in catalog");
    if (!modelSupportsChat(model)) throw new Error("Not a chat model");
    if (isVariantCached(model, slot.variantId)) return;
    comparePrepStatus = `Downloading ${slot.label}…`;
    statusMessage = comparePrepStatus;
    await downloadModel(
      model,
      (p: number) => {
        comparePrepStatus = `Downloading ${slot.label}: ${p.toFixed(0)}%`;
        statusMessage = comparePrepStatus;
      },
      slot.variantId ?? undefined,
      () => {
        comparePrepStatus = `Downloading ${slot.label}: no progress reported for 60 seconds. Still awaiting the runtime; Flint has not cancelled this request.`;
        statusMessage = comparePrepStatus;
      },
    );
    await refreshCatalogModels();
  }

  async function ensureServiceForCompare(alias: string) {
    if (state.serviceRunning) return;
    comparePrepStatus = "Starting local service…";
    const { result, error } = await startServiceForModel(alias);
    // A blocked start is not a detail to skip past. Note the wording: readiness could not be
    // *established*, which is what an unestablished outcome supports — not the stronger claim
    // that the service is not running. Aborting here is a conservative availability policy
    // rather than a technical necessity, since the sidecar can serve text Compare through
    // direct SDK inference with no HTTP endpoint.
    if (result === "blocked" || result === "failed") {
      throw new Error(
        `Service readiness could not be established.${serviceQualifier(result)}`.trim(),
        // Preserved so the caller can still tell an uncertain start from an ordinary failure.
        error ? { cause: error } : undefined,
      );
    }
  }

  async function loadCompareSlot(slot: CompareSlot, onLoaded?: () => void): Promise<void> {
    const model = state.models.find((m: ModelInfo) => m.alias === slot.alias);
    if (!model) throw new Error("Not found in catalog");
    if (isSlotInPool(slot)) {
      // Already correct variant in pool
      return;
    }
    comparePrepStatus = `Loading ${slot.label}…`;
    statusMessage = comparePrepStatus;
    await sdkLoadModel(model, "chat", slot.variantId ?? undefined, onLoaded);
  }

  async function unloadCompareSlot(slot: CompareSlot, force = false): Promise<void> {
    if (!force && !loadedPoolEntries.some((e: any) => e.alias === slot.alias)) return;
    try {
      comparePrepStatus = `Unloading ${slot.label}…`;
      await sdkUnloadModel({ alias: slot.alias });
      await refreshCatalogModels();
    } catch (e: any) {
      console.warn("Compare unload failed", e);
    }
  }

  /**
   * Unload only when safe:
   * - models we loaded for this comparison run, or
   * - pre-existing pool models the user explicitly allowed unloading.
   * Never touches pool aliases that are not in the compare set.
   */
  async function safeUnloadCompareSlot(
    slot: CompareSlot,
    ctx: { preloadedAliases: Set<string>; loadedByCompare: Set<string>; allowUnloadPreloaded: boolean },
  ): Promise<boolean> {
    const weLoaded = ctx.loadedByCompare.has(slot.alias);
    const inPool = loadedPoolEntries.some((e: any) => e.alias === slot.alias);
    if (!inPool && !weLoaded) return false;
    const wasPreloaded = ctx.preloadedAliases.has(slot.alias);
    if (wasPreloaded && !ctx.allowUnloadPreloaded && !weLoaded) {
      return false;
    }
    await unloadCompareSlot(slot, weLoaded && !inPool);
    ctx.loadedByCompare.delete(slot.alias);
    return true;
  }

  /**
   * Pre-flight memory check for the full set. Refreshes pool stats first.
   * Returns null if OK to proceed, or an error string to abort.
   * May flip compareOneAtATime to true when "load all" does not fit.
   */
  async function verifyCompareMemory(slots: CompareSlot[]): Promise<string | null> {
    try {
      await pollPoolStatus();
    } catch {}
    const plan = buildCompareMemoryPlan(slots);

    if (!plan.fitsOneAtATime) {
      const parts: string[] = [];
      if (!plan.ramOkOne) {
        parts.push(
          `System RAM: free ${formatMbShort(plan.freeRamMb)} (need ~${formatMbShort(plan.needOneRamMb)} + ${formatMbShort(plan.headroomRamMb)} headroom)`,
        );
      }
      if (!plan.vramOkOne) {
        parts.push(...plan.vramOneFailureDetails);
      }
      return (
        `Not enough free memory for this arena run. ${parts.join(" · ")}. ` +
        `Free memory or remove a larger model/variant.`
      );
    }

    if (!compareOneAtATime && !plan.fitsAll) {
      compareOneAtATime = true;
      const why: string[] = [];
      if (!plan.ramOkAll) {
        why.push(`RAM need ~${formatMbShort(plan.needAllRamMb)} vs free ${formatMbShort(plan.freeRamMb)}`);
      }
      if (!plan.vramOkAll) {
        why.push(...plan.vramAllFailureDetails);
      }
      statusMessage =
        `Not enough memory to keep all models loaded (${why.join("; ")}). ` +
        `Switching to one-at-a-time.`;
    } else if (plan.vramUnknown && plan.perSlot.some((s) => s.target === "gpu")) {
      statusMessage =
        "GPU models selected but VRAM telemetry unavailable — cannot verify VRAM headroom. Proceeding with system RAM checks only.";
    }

    return null;
  }

  /**
   * Fresh RAM/VRAM check for a single slot immediately before load.
   * Skips if the exact variant is already in the pool (no extra footprint).
   */
  async function verifySlotMemoryBeforeLoad(slot: CompareSlot): Promise<string | null> {
    if (isSlotInPool(slot)) return null;

    try {
      await pollPoolStatus();
    } catch {}

    const est = estimateSlotDeviceMb(slot);
    const freeRamMb = Number(state.poolStats?.freeMemMb ?? 0);
    const totalRamMb = Number(state.poolStats?.totalMemMb ?? 0);
    const headroomRamMb = Math.min(
      Math.max(1536, Math.round(totalRamMb * 0.12) || 1536),
      Math.max(2048, Math.round(totalRamMb * 0.25) || 2048),
    );
    const ramBudget = Math.max(0, freeRamMb - headroomRamMb);
    const vram = getGpuVramSummary(est.target === "gpu" && slotUsesCuda(slot));
    const freeVramMb = vram.maxFreeMb > 0 ? vram.maxFreeMb : vram.freeMb;
    const headroomVramMb = Math.min(512, Math.round((vram.totalMb || freeVramMb) * 0.08) || 256);
    const vramBudget = Math.max(0, freeVramMb - headroomVramMb);
    const vramKnown = vramBudgetOf(vram).known;

    const parts: string[] = [];

    // Host RAM always needed (full for CPU; overhead for GPU/NPU)
    if (est.hostRamMb > ramBudget) {
      parts.push(
        `System RAM: need ~${formatMbShort(est.hostRamMb)}, free ${formatMbShort(freeRamMb)} ` +
          `(~${formatMbShort(headroomRamMb)} headroom)`,
      );
    }

    if (est.target === "gpu") {
      if (vramKnown && est.deviceMb > vramBudget) {
        parts.push(
          `GPU VRAM: need ~${formatMbShort(est.deviceMb)}, free ~${formatMbShort(freeVramMb)} on best GPU`,
        );
      }
      // If VRAM unknown, only RAM check applies (already done)
    }

    if (est.target === "npu" && est.deviceMb > ramBudget && parts.length === 0) {
      // NPU dedicated pool rarely reported; host check is primary
    }

    if (parts.length === 0) return null;

    return (
      `Insufficient memory to load ${slot.label} (${slotTargetLabel(est.target)}). ` +
      parts.join(" · ") +
      `. Skipped this model.`
    );
  }

  /**
   * If one-at-a-time (or a variant switch) would unload models already in the pool,
   * ask the user first. Returns false if the user cancels the whole comparison.
   */
  async function confirmUnloadPreloadedIfNeeded(
    slots: CompareSlot[],
    oneAtATime: boolean,
  ): Promise<{ proceed: boolean; allowUnloadPreloaded: boolean }> {
    const preloadedAliases = new Set(
      loadedPoolEntries.map((e: any) => e.alias).filter(Boolean) as string[],
    );
    if (preloadedAliases.size === 0) {
      return { proceed: true, allowUnloadPreloaded: false };
    }

    const preloadedCompare = [
      ...new Set(slots.filter((s) => preloadedAliases.has(s.alias)).map((s) => s.alias)),
    ];
    const variantSwaps = slots
      .map((s) => {
        const entry = loadedPoolEntries.find((e: any) => e.alias === s.alias);
        if (!entry?.variantId || !s.variantId || entry.variantId === s.variantId) return null;
        return `${s.alias}: ${shortPoolVariantLabel(entry.variantId)} → ${shortPoolVariantLabel(s.variantId)}`;
      })
      .filter(Boolean) as string[];

    // Keep-all mode only forces unload when replacing a variant of the same alias.
    const needsUnloadConsent =
      (oneAtATime && preloadedCompare.length > 0) || variantSwaps.length > 0;

    if (!needsUnloadConsent) {
      return { proceed: true, allowUnloadPreloaded: false };
    }

    const lines: string[] = [
      "This arena run may unload models that are already in memory.",
      "",
    ];
    if (oneAtATime && preloadedCompare.length > 0) {
      lines.push("Already loaded (in this arena line-up):");
      for (const a of preloadedCompare) lines.push(`  • ${a}`);
      lines.push("");
      lines.push(
        "One-at-a-time mode loads → tests → unloads each model so the next one can fit.",
      );
      lines.push("");
    }
    if (variantSwaps.length > 0) {
      lines.push("Different variant than currently loaded (will replace in place):");
      for (const v of variantSwaps) lines.push(`  • ${v}`);
      lines.push("");
    }
    lines.push("Models not in this arena run will not be touched.");
    lines.push("");
    lines.push("OK = allow unloading those models during the run");
    lines.push("Cancel = abort the run (nothing unloaded)");

    const ok = await askConfirm(lines.join("\n"), "Unload loaded models");
    if (ok !== "yes") {
      if (ok === "no") {
        statusMessage = "Arena run cancelled — existing loaded models left as-is.";
      }
      return { proceed: false, allowUnloadPreloaded: false };
    }
    return { proceed: true, allowUnloadPreloaded: true };
  }

  async function runComparison(e?: Event) {
    e?.preventDefault?.();
    if (compareSlots.length < 2 || !comparePrompt.trim() || isComparing || comparePreparing) return;
    // See startBenchmarkPreviewRun: a benchmark run pins and dispatches against the same
    // alias-keyed pool this loads/unloads explicitly (in one-at-a-time mode), so the two
    // features must never run concurrently in either direction. The endpoint self-test
    // loads and restores pool entries too, and holds the same fence.
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }

    compareReviewId = null;
    const prompt = comparePrompt.trim();
    comparePickerOpen = false;
    compareStopRequested = false;
    compareStopAckError = null;
    compareStopAckWaits = [];
    comparePreDispatchCancelled = false;
    const runId = ++compareRunGeneration;
    isComparing = true;
    comparePreparing = true;
    compareResults = {};

    try {
      const memErr = await verifyCompareMemory(compareSlots);
      if (compareStopRequested) {
        statusMessage = "Arena run stopped";
        return;
      }
      if (memErr) {
        statusMessage = memErr;
        for (const slot of compareSlots) {
          compareResults[slot.key] = {
            content: `[Memory check] ${memErr}`,
            error: memErr,
            rating: null,
            status: "failed",
          };
        }
        compareResults = { ...compareResults };
        return;
      }

      // Re-read mode after verify (may auto-switch to one-at-a-time)
      const oneAtATime = compareOneAtATime;
      const consent = await confirmUnloadPreloadedIfNeeded(compareSlots, oneAtATime);
      if (!consent.proceed) {
        return;
      }

      const preloadedAliases = new Set(
        loadedPoolEntries.map((e: any) => e.alias).filter(Boolean) as string[],
      );
      const unloadCtx = {
        preloadedAliases,
        loadedByCompare: new Set<string>(),
        allowUnloadPreloaded: consent.allowUnloadPreloaded,
      };

      let failCount = 0;
      const unloadIfThisRunLoaded = async (target: CompareSlot) => {
        if (!oneAtATime) return;
        if (!unloadCtx.loadedByCompare.has(target.alias)) return;
        try {
          await safeUnloadCompareSlot(target, unloadCtx);
        } catch {}
      };

      for (const slot of compareSlots) {
        // Stop was requested between slots (or during memory/load prep for this one): the
        // remaining slots stay absent from compareResults, matching "never reached" semantics.
        if (compareStopRequested) break;

        // latencyMs = chatCompletion only (after download/load/service prep)
        let inferenceStarted: number | null = null;
        let streamedContent = "";
        try {
          await ensureCompareSlotDownloaded(slot);

          if (compareStopRequested) break;

          // One-at-a-time: free other compare slots before loading this one (with consent rules).
          if (oneAtATime) {
            for (const other of compareSlots) {
              if (other.key === slot.key) continue;
              if (compareStopRequested) break;
              await safeUnloadCompareSlot(other, unloadCtx);
            }
          }

          if (compareStopRequested) break;

          // Re-check free RAM/VRAM right before this load (stats change after prior loads/unloads).
          comparePrepStatus = `Checking memory for ${slot.label}…`;
          const slotMemErr = await verifySlotMemoryBeforeLoad(slot);
          if (compareStopRequested) {
            await unloadIfThisRunLoaded(slot);
            break;
          }
          if (slotMemErr) {
            failCount++;
            compareResults[slot.key] = {
              content: `[Memory check] ${slotMemErr}`,
              latencyMs: undefined,
              error: slotMemErr,
              rating: null,
              status: "failed",
            };
            compareResults = { ...compareResults };
            statusMessage = slotMemErr;
            continue;
          }

          await loadCompareSlot(slot, () => {
            unloadCtx.loadedByCompare.add(slot.alias);
          });
          if (compareStopRequested) {
            await unloadIfThisRunLoaded(slot);
            break;
          }

          await ensureServiceForCompare(slot.alias);
          if (compareStopRequested) {
            await unloadIfThisRunLoaded(slot);
            break;
          }

          // Re-select variant in case pool had another variant for same alias
          if (!isSlotInPool(slot)) {
            await sdkLoadModel({ alias: slot.alias }, "chat", slot.variantId ?? undefined, () => {
              unloadCtx.loadedByCompare.add(slot.alias);
            });
          }

          const completionOpts = {
            temperature: 0.7,
            preferredEp:
              selectedAccelerationPreference === "auto"
                ? undefined
                : selectedAccelerationPreference,
          };

          if (compareStopRequested) {
            // Stop landed while this slot was still downloading/loading — it never reached
            // inference, so it gets no result at all (same as a slot never iterated to).
            await unloadIfThisRunLoaded(slot);
            break;
          }

          // Discarded warm-up so timed run is not cold-start / first-token init.
          comparePrepStatus = `Warming up ${slot.label}…`;
          statusMessage = comparePrepStatus;
          try {
            await chatCompletion(
              slot.alias,
              [{ role: "user", content: "Reply with exactly: ok" }],
              { ...completionOpts, maxTokens: 8 },
            );
          } catch (warmErr: any) {
            // Warm-up failure is non-fatal; still attempt the timed prompt.
            console.warn(`Compare warm-up failed for ${slot.alias}:`, warmErr?.message || warmErr);
          }

          if (compareStopRequested) {
            // Stop landed while warm-up was in flight — warm-up is not itself cancellable (it is
            // discarded anyway), but it must not be followed by the real, expensive timed call.
            await unloadIfThisRunLoaded(slot);
            break;
          }

          comparePrepStatus = `Running ${slot.label}…`;
          statusMessage = comparePrepStatus;
          // Latency = measured prompt only (after load + discarded warm-up).
          inferenceStarted = Date.now();
          streamedContent = "";
          let firstDeltaAt: number | null = null;
          const requestController = new AbortController();
          compareActiveStream = { controller: requestController, requestId: null };
          compareStreamingSlotKey = slot.key;
          let res: any;
          try {
            res = await chatCompletionStream(
              slot.alias,
              [{ role: "user", content: prompt }],
              (delta: string) => {
                if (requestController.signal.aborted) return;
                if (firstDeltaAt == null) firstDeltaAt = Date.now();
                streamedContent += delta;
                compareResults[slot.key] = { ...(compareResults[slot.key] || {}), content: streamedContent };
                compareResults = { ...compareResults };
              },
              { ...completionOpts, maxTokens: 512 },
              (requestId: number) => {
                if (compareActiveStream && compareActiveStream.controller === requestController) {
                  compareActiveStream.requestId = requestId;
                }
                if (requestController.signal.aborted) {
                  // Stop was requested before this request had an id to cancel by (a race with
                  // onAssignedId); cancel now that one exists instead of leaving it undispatched.
                  if (cancelBeforeDispatch(requestId)) {
                    comparePreDispatchCancelled = true;
                  } else {
                    const ack = cancelChatRequest(requestId);
                    compareStopAckWaits.push(
                      ack.then(
                        () => undefined,
                        (e: any) => {
                          if (compareRunGeneration !== runId) return;
                          compareStopAckError = e?.message || String(e);
                        },
                      ),
                    );
                  }
                }
              },
            );
          } finally {
            if (compareActiveStream && compareActiveStream.controller === requestController) {
              compareActiveStream = null;
            }
            if (compareStreamingSlotKey === slot.key) {
              compareStreamingSlotKey = null;
            }
          }
          const nativeStreaming = !!res?.nativeStreaming;
          const content = requestController.signal.aborted
            ? streamedContent
            : (res?.choices?.[0]?.message?.content || streamedContent);
          const usage = res?.usage || {};
          const activeEp = String(res?.acceleration?.active || "").trim();
          compareResults[slot.key] = buildSettledCompareResult({
            content,
            stopRequested: compareStopRequested,
            inferenceStarted,
            now: Date.now(),
            nativeStreaming,
            firstDeltaAt,
            usage,
            servedVariantId: res?.servedVariantId ?? null,
            activeExecutionProvider: activeEp || null,
          });

          if (oneAtATime) {
            await safeUnloadCompareSlot(slot, unloadCtx);
          }

          if (compareStopRequested) break;
        } catch (err: any) {
          const classified = classifyCompareSlotError({
            stopRequested: compareStopRequested,
            error:
              err instanceof SidecarOperationError
                ? { certainty: err.certainty, cmd: err.cmd, message: err.message }
                : { message: err?.message || String(err) },
            inferenceStarted,
            preDispatchCancelled: comparePreDispatchCancelled,
          });
          if (classified === "pre-dispatch-stop") {
            compareResults[slot.key] = buildStoppedPreDispatchResult();
            await unloadIfThisRunLoaded(slot);
            break;
          }
          if (classified === "prep-stop") {
            await unloadIfThisRunLoaded(slot);
            break;
          }
          failCount++;
          compareResults[slot.key] = buildFailedCompareResult(
            err instanceof SidecarOperationError
              ? { message: err.message }
              : { message: err?.message || String(err) },
            inferenceStarted,
            Date.now(),
            streamedContent,
          );
          // Only unload what we are allowed to (never silent-evict preloaded without consent)
          if (oneAtATime) {
            try {
              await safeUnloadCompareSlot(slot, unloadCtx);
            } catch {}
          }
        }
        compareResults = { ...compareResults };
      }

      comparePrepStatus = "";
      if (compareStopAckWaits.length) await Promise.all(compareStopAckWaits);
      if (compareStopRequested) {
        statusMessage = `Arena run stopped` +
          (failCount > 0 ? ` with ${failCount} failure(s)` : "") +
          (oneAtATime ? " (one-at-a-time)" : "") +
          (compareStopAckError ? ` (${compareStopAckError})` : "");
      } else {
        statusMessage =
          failCount > 0
            ? `Arena run finished with ${failCount} failure(s)` +
              (oneAtATime ? " (one-at-a-time)" : "")
            : `Arena run complete` + (oneAtATime ? " (one-at-a-time)" : "");
      }
    } finally {
      comparePreparing = false;
      comparePrepStatus = "";
      isComparing = false;
      compareActiveStream = null;
      compareStopRequested = false;
    }
  }

  /**
   * Asks the current run to stop after the in-flight slot settles. The sidecar keeps draining
   * the native iterator, so the slot's await does not resolve early; later slots are skipped.
   */
  async function stopComparison() {
    if (!isComparing || compareStopRequested) return;
    compareStopRequested = true;
    const runId = compareRunGeneration;
    const stream = compareActiveStream;
    if (!stream) {
      statusMessage = "Stopping after the current step…";
      return;
    }
    const requestId = stream.requestId;
    stream.controller.abort();
    if (requestId == null) {
      // Assigned asynchronously; abort stops this slot's delta rendering and the flag
      // prevents any further slot.
      statusMessage = "Stopping after the current step…";
      return;
    }
    // Provable only before the request is written. After that the sidecar suppresses
    // further deltas; native generation may continue without being shown.
    const abandoned = cancelBeforeDispatch(requestId);
    if (abandoned) {
      comparePreDispatchCancelled = true;
      statusMessage = "Slot cancelled before it started; no further slots will run.";
      return;
    }
    try {
      const ack = cancelChatRequest(requestId);
      compareStopAckWaits.push(
        ack.then(
          () => undefined,
          (e: any) => {
            if (compareRunGeneration !== runId) return;
            compareStopAckError = e?.message || String(e);
          },
        ),
      );
      await ack;
    } catch (e: any) {
      if (compareRunGeneration !== runId) return;
      compareStopAckError = e?.message || String(e);
      if (compareActiveStream === stream) {
        statusMessage = `Stop warning: ${compareStopAckError}`;
      }
      return;
    }
    if (compareRunGeneration !== runId) return;
    if (compareActiveStream !== stream) return;
    statusMessage = "Stopping — the current model may still finish generating in the background.";
  }

  function setCompareRating(key: string, rating: "up" | "down") {
    if (!compareResults[key]) return;
    const nextRating = compareResults[key].rating === rating ? null : rating;
    const previousHistory = compareHistory;
    const previousResults = compareResults;
    compareResults = { ...compareResults, [key]: { ...compareResults[key], rating: nextRating } };
    if (compareReviewId) {
      compareHistory = compareHistory.map((h) =>
        h.id === compareReviewId ? { ...h, results: cloneCompareResults(compareResults) } : h,
      );
      if (!persistCompareHistory()) {
        compareHistory = previousHistory;
        compareResults = previousResults;
        statusMessage = "Arena run could not be saved — see App Log.";
      }
    }
  }

  function exportComparison() {
    if (!comparePrompt.trim() || Object.keys(compareResults).length === 0) return;
    const md = renderComparisonMarkdown(comparePrompt, compareSlots, compareResults);
    const blob = new Blob([md], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `model-arena-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const comparePickerModels = $derived(
    state.models
      .filter((m: ModelInfo) => modelSupportsChat(m))
      .filter((m: ModelInfo) => {
        const q = comparePickerSearch.trim().toLowerCase();
        if (!q) return true;
        const alias = String(m.alias || "").toLowerCase();
        const family = String((m as any).family || m.info?.family || "").toLowerCase();
        return alias.includes(q) || family.includes(q);
      })
      .slice()
      .sort((a: any, b: any) => {
        // Loaded first, then cached, then name
        const score = (m: any) => (m.isLoaded ? 2 : 0) + (m.isCached ? 1 : 0);
        const d = score(b) - score(a);
        if (d !== 0) return d;
        return String(a.alias).localeCompare(String(b.alias));
      }),
  );

  $effect(() => {
    if (currentView !== 'settings' || isDev) return;
    autostartIsEnabled()
      .then((v: boolean) => { osAutoStartEnabled = v; })
      .catch(() => { osAutoStartEnabled = false; });
  });

  async function handleOsAutoStartToggle(e: Event) {
    if (isDev) return;
    const checked = (e.target as HTMLInputElement).checked;
    try {
      if (checked) {
        await autostartEnable();
      } else {
        await autostartDisable();
      }
      osAutoStartEnabled = checked;
    } catch (err: any) {
      console.error('[settings] OS autostart toggle failed:', err);
      osAutoStartEnabled = !checked;
    }
  }

  function handleGlobalKeydown(e: KeyboardEvent) {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const tag = (document.activeElement as HTMLElement)?.tagName?.toLowerCase() ?? '';
    const inTypable = tag === 'input' || tag === 'textarea' || tag === 'select';

    if (e.key === '?' && !inTypable) {
      showShortcutsHelp = !showShortcutsHelp;
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && showShortcutsHelp) {
      showShortcutsHelp = false;
      return;
    }

    // Mirrors the platform inspector shortcut: Ctrl+Shift+I on Windows/Linux,
    // ⌘⌥I on macOS. Gated on the setting only so Flint does not add a second way to
    // trip into the inspector mid-conversation; the platform shortcut is unaffected
    // either way, because release builds compile the inspector in.
    if (
      devToolsEnabled &&
      (e.key === 'I' || e.key === 'i' || e.code === 'KeyI') &&
      (isMac ? e.metaKey && e.altKey : e.ctrlKey && e.shiftKey)
    ) {
      e.preventDefault();
      void openDeveloperTools();
      return;
    }

    if (!mod) return;

    switch (e.key) {
      case 'b':
      case 'B':
        if (!e.shiftKey) { e.preventDefault(); sidebarCollapsed = !sidebarCollapsed; persistChat(); }
        break;
      case 'N':
        if (e.shiftKey) { e.preventDefault(); createNewConversation(); }
        break;
      case '1': e.preventDefault(); currentView = 'chat'; break;
      case '2': e.preventDefault(); currentView = 'models'; break;
      case '3': e.preventDefault(); currentView = 'audio'; break;
      case '4': e.preventDefault(); currentView = 'monitor'; refreshMonitorNow(); break;
      case '5': e.preventDefault(); currentView = 'integrations'; break;
      case '6': e.preventDefault(); currentView = 'compare'; break;
      case ',':
        if (!e.shiftKey) { e.preventDefault(); currentView = 'settings'; }
        break;
      case ' ':
        if (!e.shiftKey && currentView === 'chat' && !inTypable) { e.preventDefault(); toggleDictation(); }
        break;
    }
  }

  function exportAccessLog(format: 'json' | 'csv') {
    const entries = [...monitorLog].reverse(); // restore chronological order
    let content: string;
    let mime: string;
    let ext: string;
    if (format === 'json') {
      content = JSON.stringify(entries, null, 2);
      mime = 'application/json';
      ext = 'json';
    } else {
      const headers = 'time,type,model,durationMs,ttftMs,promptTokPerSec,decodeTokPerSec,tokensIn,tokensOut,ok';
      const rows = entries.map(e =>
        [
          new Date(e.ts).toISOString(),
          e.type,
          e.modelAlias ?? '',
          e.durationMs ?? '',
          e.ttftMs ?? '',
          e.promptTokensPerSecond ?? '',
          e.decodeTokensPerSecond ?? '',
          e.tokensIn ?? '',
          e.tokensOut ?? '',
          e.ok,
        ].join(',')
      );
      content = [headers, ...rows].join('\n');
      mime = 'text/csv';
      ext = 'csv';
    }
    const stamp = new Date().toISOString().slice(0, 10);
    const blob = new Blob([content], { type: `${mime};charset=utf-8` });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `flint-access-log-${stamp}.${ext}`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  const init = createSingleFlight(performAppInit);
  const startupAuthorization = createStartupAuthorization();

  async function performAppInit() {
    const startupAuthorizationToken = startupAuthorization.capture();
    statusMessage = "Checking Node.js and starting Foundry Local...";

    // Taken before the first await, and observed rather than claimed. Everything below awaits
    // the SDK, the model list and the recommendations, and the user can select a conversation or
    // a model throughout — after which the startup selection must not be published over theirs.
    const startupNav = currentChatNavigation();
    const startupAudioAlias = selectedSTTModelAlias;

    // Persisted state (chat, conversations, personas) is hydrated in onMount, before autosave
    // is enabled — restoring it here would race the autosave effect.
    void refreshNodeAboutLine();

    // Opened before the SDK call below, not after: `initializeSDK()` can itself publish
    // `state.serviceRunning: true` partway through its own internal awaits (adopting an already-
    // running service), which fires the reactive `serviceRunning` effect's `pushMemorySettings()`
    // immediately — before this function ever reaches the seeding call further down. Every
    // `pushMemorySettings()` call (including that one) now awaits this gate first, so a push
    // queued that early still runs after `pushMemorySeq` is seeded rather than before it.
    let resolveMemorySeqReady: () => void = () => {};
    memorySeqReady = new Promise<void>((resolve) => {
      resolveMemorySeqReady = resolve;
    });

    // Settings are hydrated by this point (onMount runs restoreChat before init), so the
    // service honors the user's autostart choice, port and bind address instead of a hardcoded
    // 5272 that opened a port they never configured.
    sharedHostApplied = sharedHost;
    rememberSharedHostPreference(sharedHost);
    const ok = await initializeSDK({
      appName: "flint",
      // Hydrated runtime policy and accelerator registration must land before HTTP startup or
      // any model preload. Autostart is performed below after those prerequisites complete.
      autoStartService: false,
      refreshCatalog: false,
      deferCatalogRead: !autoRefreshCatalogOnStartup,
      servicePort: networkPort,
      bindAddress: networkBindAddress || undefined,
      useSharedHost: sharedHost,
    });
    void refreshNodeAboutLine();
    void refreshFoundryAboutLine();

    try {
      if (ok) {
        // Best-effort, fire-and-forget: releases a `benchmarkExclusive` lease this page's own
        // in-memory state has no memory of ever acquiring (its generation/retrier always start
        // unset) but a previous, now-gone page instance (reload/crash-recovery) may have left set
        // in the sidecar, which outlives that reload. Never awaited -- it must not delay startup.
        // The guard re-checks that this page still hasn't claimed exclusivity itself by the time
        // the release would actually be sent: `state.ready` publishes as part of this same init,
        // so the user could in principle start a run before this call's second round trip lands,
        // and that legitimate claim must win instead of being released out from under it.
        // `onReleaseDispatched` registers the release with the same `pendingExclusiveRelease`
        // tracker every other release goes through -- otherwise, if this release itself waits out
        // a sidecar respawn/re-init, it is invisible to the `pendingExclusiveRelease.join()`
        // Start/Resume await before their own acquire, and could clear a newer run's freshly
        // acquired lease out from under it after the fact.
        void reconcileBenchmarkExclusive(
          () => benchmarkExclusiveGeneration === 0,
          (releaseCall) => pendingExclusiveRelease.track(releaseCall),
        );

        // Best-effort: on failure `lastAppliedMemorySettingsSeq` stays null and `pushMemorySeq`
        // is left at 0, which just reproduces the pre-fix behavior for this one page instance
        // rather than making startup depend on a diagnostic-only probe succeeding.
        const lastAppliedMemorySettingsSeq = await getLastAppliedMemorySettingsSeq();
        if (typeof lastAppliedMemorySettingsSeq === 'number') {
          pushMemorySeq = Math.max(pushMemorySeq, lastAppliedMemorySettingsSeq);
        }
      }
    } finally {
      // Always released, `ok` or not -- a push already queued behind this gate (e.g. from the
      // `serviceRunning` effect above) must not hang forever just because startup failed later.
      memorySeqReady = null;
      resolveMemorySeqReady();
    }

    if (ok) {
      // Startup does real pool mutation below (auto-load, multi-model pre-warm, and a
      // possible service (re)start via the `startService` callback below) with no user action
      // to gate it on. Benchmark admission must see this as in-flight pool work — same as any
      // other load/unload — or a run started the instant the UI goes ready (`state.ready` is
      // set well before this function finishes) could race a startup load/service-start that
      // clears or mutates the pool out from under the benchmark's own targets.
      const release = beginPoolMutation();
      try {
      statusMessage = "Connected to Foundry Local";
      if (!autoRefreshCatalogOnStartup) {
        appendAppLog(
          "Automatic startup catalog check is off; recommendations and configured startup preloads are skipped for this launch. Use Refresh catalog to browse models.",
          "info",
        );
      }

      // A restored alias for a model that is no longer in the catalog would otherwise pin the
      // selection forever, because the auto-select effect bails out whenever an alias is set.
      //
      // Not applied to an alias the active conversation asked for explicitly. That is a stored
      // choice rather than a stale global fallback, so clearing it would replace the "not
      // installed" explanation with a silently auto-selected substitute — and the conversation
      // would still be storing the model it is no longer shown as using. Read live rather than
      // from the startup snapshot, because the user may already have switched conversations.
      if (
        selectedModelAlias &&
        selectedModelAlias !== activeConversationModelAlias() &&
        state.models.length > 0 &&
        !state.models.some((m: ModelInfo) => m.alias === selectedModelAlias)
      ) {
        appendAppLog(`Previously selected model "${selectedModelAlias}" is no longer available`, 'warn');
        selectedModelAlias = "";
        selectedModel = null;
      }

      let acceleratorReadiness: AcceleratorReadiness;
      let acceleratorRestartGuidance = "";
      try {
        acceleratorReadiness = await prepareHydratedRuntime({
          applyMemorySettings: async () => {
            statusMessage = "Applying memory policy...";
            await pushMemorySettings({ throwOnError: true });
          },
          prepareAccelerators: async () => {
            return await ensureHardwareAccel({
              throwOnError: true,
              refreshCatalog: false,
            });
          },
          validateAccelerators: (readiness) => {
            if (!isAcceleratorReadinessCurrent(readiness)) {
              throw new Error("Runtime changed while preparing hardware accelerators");
            }
          },
          startService: async (readiness) => {
            // Re-read after the awaited prerequisites: the user may have changed autostart or
            // manually started the service while accelerator registration was in flight.
            if (
              !autoStartService ||
              !startupAuthorization.isCurrent(startupAuthorizationToken)
            ) return;
            statusMessage = "Starting local service...";
            const ensured = await sdkEnsureServiceRunning(
              networkPort,
              undefined,
              selectedAccelerationPreference === "auto"
                ? undefined
                : selectedAccelerationPreference,
              networkBindAddress || undefined,
              {
                convenience: true,
                expectedGeneration: readiness.generation,
                deferCatalogRead: !autoRefreshCatalogOnStartup,
              },
            );
            if (ensured.started) markNetworkSettingsApplied();
          },
        });
        if (!isAcceleratorReadinessCurrent(acceleratorReadiness)) {
          throw new Error("Runtime changed while preparing hardware accelerators");
        }
        await refreshExecutionProviders({
          throwOnError: true,
          refreshRecommendations: false,
        });
        if (!isAcceleratorReadinessCurrent(acceleratorReadiness)) {
          throw new Error("Runtime changed while refreshing execution providers");
        }
        if (autoRefreshCatalogOnStartup) {
          await refreshCatalogModels();
          if (!isAcceleratorReadinessCurrent(acceleratorReadiness)) {
            throw new Error("Runtime changed while refreshing the model catalog");
          }
          await loadRecommendations();
          if (!isAcceleratorReadinessCurrent(acceleratorReadiness)) {
            throw new Error("Runtime changed while refreshing recommendations");
          }
          await loadSTTModels();
          if (!isAcceleratorReadinessCurrent(acceleratorReadiness)) {
            throw new Error("Runtime changed while refreshing the speech model catalog");
          }
        }
        acceleratorRestartGuidance = resolveAcceleratorRestartGuidance(
          acceleratorReadiness.registration,
        );
      } catch (e: any) {
        statusMessage = `Runtime startup stopped before model preload: ${e?.message || e}`;
        appendAppLog(statusMessage, "error");
        return;
      } finally {
        setAutomaticCatalogRefreshEnabled(autoRefreshCatalogOnStartup);
      }
      if (!startupAuthorization.isCurrent(startupAuthorizationToken)) return;

      // First-run coach (dismissible); keep until user skips or completes basics
      try {
        const coachDismissed = localStorage.getItem(FIRST_RUN_KEY) === "1";
        if (!coachDismissed && state.catalogStatus === "ready") {
          const hasAnyCached = state.models.some((m: ModelInfo) => m.isCached);
          // Show coach when nothing cached yet, or always until dismissed after first install
          showFirstRunCoach = !hasAnyCached || !hadPersistedChatAtLaunch;
        }
      } catch {
        showFirstRunCoach = true;
      }

      // Auto first launch: if no cached models and no persisted chat, offer starter (do not force-download)
      const hasAnyCached = state.models.some((m: ModelInfo) => m.isCached);
      const hasPersisted = hadPersistedChatAtLaunch;
      let startupRestoreFailed = false;
      if (state.catalogStatus === "ready" && !hasAnyCached && !hasPersisted && recommendedStarters.length > 0) {
        statusMessage = `First launch — pick a starter model below, or open Help for a guided path.`;
        currentView = "models";
      } else if (autoRefreshCatalogOnStartup && autoStartService) {
        // A conversation restored at startup names the model this chat will actually use, so it
        // outranks the configured default. Prewarming must also still run for it even though
        // applying the conversation already installed a model handle, or the restored model
        // would be selected in the header while the service came up on a different one.
        const targetAlias = startupConversationAlias || defaultChatAlias || selectedModelAlias;
        if (targetAlias && (!selectedModel || !!startupConversationAlias)) {
          const existing = state.models.find(
            (m: ModelInfo) => m.alias === targetAlias,
          );
          if (existing?.isCached) {
            const usingDefault = !startupConversationAlias && !!defaultChatAlias;
            try {
              if (!existing.isLoaded) {
                statusMessage = usingDefault
                  ? `Auto-loading ${targetAlias}...`
                  : `Restoring ${targetAlias} from previous session...`;
                await sdkLoadModel(existing);
              }
              if (!startupAuthorization.isCurrent(startupAuthorizationToken)) return;
              if (!isAcceleratorReadinessCurrent(acceleratorReadiness)) {
                statusMessage = `Runtime changed while restoring ${targetAlias}`;
                appendAppLog(statusMessage, "warn");
                return;
              }
              if (chatNavigationCurrent(startupNav)) {
                selectedModelAlias = targetAlias;
                selectedModel = { alias: targetAlias };
                chatClient = null;
                statusMessage =
                  (usingDefault
                    ? `${targetAlias} ready`
                    : `${targetAlias} restored from previous session`);
              } else {
                // The load still did useful work, so say so rather than silently doing nothing.
                statusMessage = `${targetAlias} is ready. The chat changed while it loaded.`;
              }
            } catch (e: any) {
              startupRestoreFailed = true;
              reportFailure(`Failed to restore ${targetAlias}`, e);
            }
          }
        }
      }
      selectedSTTModelAlias = resolveStartupAudioAlias(
        autoStartService,
        defaultAudioAlias,
        startupAudioAlias,
        selectedSTTModelAlias,
        sttModels.filter((model: ModelInfo) => model.isCached).map((model: ModelInfo) => model.alias),
      );

      // Load any additional startup models (multi-model pool pre-warm)
      const startupEntries = Object.entries(startupModels);
      if (autoRefreshCatalogOnStartup && startupEntries.length > 0) {
        let startupLoaded = 0;
        let startupBlocked = 0;
        let startupFailed = startupRestoreFailed ? 1 : 0;
        let startupInterrupted = false;
        for (const [alias, variantId] of startupEntries) {
          if (!startupAuthorization.isCurrent(startupAuthorizationToken)) break;
          if (!isAcceleratorReadinessCurrent(acceleratorReadiness)) {
            statusMessage = "Runtime changed before startup models could finish loading";
            appendAppLog(statusMessage, "warn");
            startupInterrupted = true;
            break;
          }
          if (alias === selectedModelAlias) continue; // already loading above
          const model = state.models.find((m: ModelInfo) => m.alias === alias);
          if (model?.isCached) {
            const compatibility = evaluateStartupPreload(
              model,
              variantId,
              acceleratorReadiness,
            );
            if (!compatibility.allowed) {
              startupBlocked++;
              appendAppLog(
                `Skipped startup model: ${compatibility.reason}`,
                "warn",
              );
              continue;
            }
            try {
              statusMessage = `Auto-loading ${alias}...`;
              await sdkLoadModel({ alias }, undefined, variantId ?? undefined);
              if (
                !startupAuthorization.isCurrent(startupAuthorizationToken) ||
                !isAcceleratorReadinessCurrent(acceleratorReadiness)
              ) {
                statusMessage = `Runtime changed while loading startup model ${alias}`;
                appendAppLog(statusMessage, "warn");
                startupInterrupted = true;
                break;
              }
              startupLoaded++;
            } catch (e: any) {
              if (
                !startupAuthorization.isCurrent(startupAuthorizationToken) ||
                !isAcceleratorReadinessCurrent(acceleratorReadiness)
              ) {
                statusMessage = `Runtime changed while loading startup model ${alias}`;
                appendAppLog(statusMessage, "warn");
                startupInterrupted = true;
                break;
              }
              console.warn(`Startup auto-load failed for ${alias}:`, e);
              startupFailed++;
              reportFailure(`Startup load failed for ${alias}`, e);
            }
          }
        }
        if (
          startupInterrupted ||
          !startupAuthorization.isCurrent(startupAuthorizationToken) ||
          !isAcceleratorReadinessCurrent(acceleratorReadiness)
        ) {
          if (!startupInterrupted) {
            statusMessage = "Runtime changed before startup model results could be published";
            appendAppLog(statusMessage, "warn");
          }
          return;
        }
        if (startupLoaded > 0) {
          // A failure must survive the summary: without the count, one model loading
          // after another failed would report only the success and hide the failure.
          statusMessage =
            `${startupLoaded} startup model${startupLoaded !== 1 ? 's' : ''} loaded` +
            (startupBlocked > 0 ? `; ${startupBlocked} skipped for unavailable acceleration` : "") +
            (startupFailed > 0 ? `; ${startupFailed} failed (see the app log)` : "");
        // Nothing loaded but something failed: the header keeps the reason for that
        // failure rather than a count, and every failure is already in the app log.
        } else if (startupFailed === 0 && startupBlocked > 0) {
          statusMessage =
            `${startupBlocked} startup model${startupBlocked !== 1 ? "s" : ""} skipped for unavailable acceleration`;
        }
      }
      if (acceleratorRestartGuidance) {
        statusMessage = acceleratorRestartGuidance;
      }
      } finally {
        release();
      }
    } else {
      statusMessage = state.error || "Could not connect to Foundry Local";
    }
  }

  async function loadModels() {
    if (!state.ready) return;
    isLoadingModels = true;
    try {
      await refreshCatalogModels();
      statusMessage = `${state.models.length} models available`;
      // Keep STT list fresh too (metadata driven)
      void loadSTTModels();
    } catch (e: any) {
      statusMessage = `Failed to load catalog: ${e?.message || e}`;
    } finally {
      isLoadingModels = false;
    }
  }

  async function loadRecommendations() {
    if (!state.ready) return;
    isLoadingRecommendations = true;
    try {
      recommendedStarters = await getRecommendedStarterModels(3);
    } catch (e) {
      console.warn("Recommendations failed", e);
      recommendedStarters = [];
    } finally {
      isLoadingRecommendations = false;
    }
  }

  async function loadSTTModels() {
    if (!state.ready) return;
    try {
      sttModels = await getSTTModels();
    } catch (e) {
      const detail = e?.message || String(e);
      console.warn("Failed to load STT models", e);
      statusMessage = `STT catalog unavailable: ${detail}`;
      appendAppLog(`STT catalog refresh failed: ${detail}`, "error");
    }
  }

  /** An uncertain outcome already says it may have taken effect. Prefixing "Failed" contradicts that. */
  function serviceFailureMessage(prefix: string, error: any): string {
    if (isUncertainOutcome(error)) return error?.message || String(error);
    return `${prefix} ${error?.message || error}`;
  }

  async function startLocalService() {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    const release = beginPoolMutation();
    try {
      // An explicit start bypasses the stand-down guard on its own (it passes no `convenience`
      // flag), so nothing is cleared here. The latch is retired only by this attempt succeeding.
      statusMessage = "Starting local service...";
      appendAppLog('Starting local OpenAI-compatible service');
      const ep = await startSvc(
        selectedModelAlias || undefined,
        selectedAccelerationPreference === "auto" ? undefined : selectedAccelerationPreference,
      );
      serviceStartUncertain = isServiceStartUncertain();
      updateStateFromSdk();
      statusMessage = `Service running at ${ep}`;
      appendAppLog(`Service started at ${ep}`);
    } catch (e: any) {
      serviceStartUncertain = isServiceStartUncertain();
      statusMessage = serviceFailureMessage("Failed to start service:", e);
      appendAppLog(statusMessage, isUncertainOutcome(e) ? 'warn' : 'error');
    } finally {
      release();
    }
  }

  async function stopLocalService() {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    startupAuthorization.invalidate();
    const release = beginPoolMutation();
    try {
      await stopService();
      // The mirror is re-read rather than assumed: a Stop acknowledgement does not prove an
      // earlier start whose outcome was never established has finished, so the SDK keeps the
      // latch and the UI must keep showing it.
      serviceStartUncertain = isServiceStartUncertain();
      updateStateFromSdk();
      statusMessage = "Service stopped";
      appendAppLog('Service stopped');
    } catch (e: any) {
      statusMessage = serviceFailureMessage("Failed to stop service:", e);
      appendAppLog(statusMessage, isUncertainOutcome(e) ? 'warn' : 'error');
    } finally {
      release();
    }
  }

  async function stopAndUnloadModels() {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    startupAuthorization.invalidate();
    const release = beginPoolMutation();
    try {
      statusMessage = "Stopping service and waiting for active work...";
      const result = await stopAndUnload();
      serviceStartUncertain = isServiceStartUncertain();
      updateStateFromSdk();
      statusMessage = result.cleanup === "confirmed"
        ? "Service stopped and models unloaded"
        : result.serviceStopped
          ? `Service stopped; model cleanup ${result.cleanup}`
          : `Endpoint withdrawn; native service cleanup ${result.cleanup}`;
      appendAppLog(statusMessage, result.cleanup === "confirmed" ? "info" : "warn");
    } catch (e: any) {
      statusMessage = serviceFailureMessage("Failed to stop and unload:", e);
      appendAppLog(statusMessage, isUncertainOutcome(e) ? "warn" : "error");
    } finally {
      release();
    }
  }

  async function refreshServiceStatus() {
    await refreshCatalogModels();
    updateStateFromSdk();
  }

  async function scanCacheInventory() {
    cacheInventoryLoading = true;
    try {
      cacheInventory = await getCacheInventory();
      statusMessage = "Cache inventory refreshed";
    } catch (e: any) {
      statusMessage = `Cache inventory failed: ${e?.message || e}`;
      appendAppLog(`Cache inventory failed: ${e?.message || e}`, "error");
    } finally {
      cacheInventoryLoading = false;
    }
  }

  async function copyDiagnosticsToClipboard() {
    const healthRing = await getHealthRing().catch(() => []);
    const diagnosticsSnapshot = {
      generatedAt: new Date().toISOString(),
      app: {
        view: currentView,
        selectedModelAlias: selectedModelAlias || null,
        selectedAccelerationPreference,
        statusMessage,
      },
      sdkState: {
        ready: state.ready,
        error: state.error,
        endpoint: state.endpoint || null,
        serviceRunning: state.serviceRunning,
        acceleratorsReady: state.acceleratorsReady,
        executionProviders: state.eps,
        modelCount: state.models.length,
        cachedModelCount: state.models.filter((m) => m.isCached).length,
        loadedModelCount: state.models.filter((m) => m.isLoaded).length,
        models: state.models.map((m) => ({
          alias: m.alias,
          isCached: !!m.isCached,
          isLoaded: !!m.isLoaded,
          info: (m as any).info || null,
        })),
      },
      logs: sidecarLogs.map(e => {
        const d = new Date(e.ts);
        const t = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
        return `[${t}][${e.source}][${e.level}] ${e.message}`;
      }),
      runtime: {
        userAgent: navigator.userAgent,
        platform: navigator.platform || "unknown",
        language: navigator.language,
      },
      healthRing,
    };

    const payload =
      `Flint Diagnostic Snapshot\n` +
      `Generated: ${diagnosticsSnapshot.generatedAt}\n\n` +
      JSON.stringify(diagnosticsSnapshot, null, 2);

    try {
      await navigator.clipboard.writeText(payload);
      statusMessage = `Copied diagnostics to clipboard (${sidecarLogs.length} logs)`;
    } catch (e: any) {
      statusMessage = `Failed to copy diagnostics: ${e?.message || e}`;
    }
  }

  function updateStateFromSdk() {
    // The sdk.ts already updates the store on refresh/startService
  }

  async function ensureHardwareAccel(
    options?: { throwOnError?: boolean; refreshCatalog?: boolean; forceRerun?: boolean },
  ): Promise<AcceleratorReadiness> {
    if (!state.ready) {
      return { generation: -1, registration: null, providers: [] };
    }
    statusMessage = "Setting up hardware accelerators...";
    try {
      const readiness = await ensureAccelerators(
        (epName, pct) => {
          statusMessage = `Accelerator ${epName}: ${pct.toFixed(0)}%`;
        },
        () => {
          statusMessage = "Accelerator setup: no progress reported for 60 seconds. Still awaiting the runtime; Flint has not cancelled this request.";
        },
        { forceRerun: options?.forceRerun },
      );
      if (options?.refreshCatalog !== false) {
        await refreshExecutionProviders({
          throwOnError: true,
          refreshRecommendations: false,
        });
        if (!isAcceleratorReadinessCurrent(readiness)) {
          throw new Error("Runtime changed while refreshing execution providers");
        }
        await refreshCatalogModels();
        if (!isAcceleratorReadinessCurrent(readiness)) {
          throw new Error("Runtime changed while refreshing the model catalog");
        }
        await loadRecommendations();
        if (!isAcceleratorReadinessCurrent(readiness)) {
          throw new Error("Runtime changed while refreshing recommendations");
        }
      }
      const restartGuidance = resolveAcceleratorRestartGuidance(readiness.registration);
      const installIssue = providerInstallIssueSummary(sidecarLogs, state.eps).message;
      if (restartGuidance) {
        statusMessage = withProviderInstallIssue(restartGuidance, installIssue);
        appendAppLog(statusMessage, "warn");
      } else if (readiness.registration?.success === false) {
        statusMessage = withProviderInstallIssue(
          readiness.registration.status || "Some accelerators could not be registered",
          installIssue,
        );
        appendAppLog(statusMessage, "warn");
      } else {
        statusMessage =
          state.acceleratorsReady
            ? "Hardware acceleration ready"
            : "Accelerators configured";
      }
      return readiness;
    } catch (e: any) {
      statusMessage = `Accel setup: ${e?.message || "partial"}`;
      if (options?.throwOnError) throw e;
      return { generation: -1, registration: null, providers: state.eps };
    }
  }

  async function useStarterModel(model: ModelInfo) {
    if (!modelSupportsChat(model)) {
      statusMessage = `${model.alias} is not a chat model.`;
      return;
    }
    try {
      const alias = model.alias;
      const nav = beginChatNavigation();

      if (!model.isCached) {
        statusMessage = `Downloading recommended model ${alias}...`;
        await downloadAndTrack(model);
      }
      if (!model.isLoaded) {
        statusMessage = `Loading ${alias}...`;
        await loadModelAndMaybeStart(model);
      }

      if (!chatNavigationCurrent(nav)) {
        statusMessage = `${alias} is ready. The chat changed while it loaded — pick it in the chat header to use it.`;
        return;
      }

      selectedModelAlias = alias;
      selectedModel = { alias }; // minimal handle
      chatClient = null; // use HTTP from sidecar
      startFreshConversation();

      // Auto start service and switch to chat
      const startResult = await startServiceForModel(alias);

      statusMessage = `${alias} ready. Switching to chat...${serviceQualifier(startResult.result)}`;
      currentView = "chat";
    } catch (e: any) {
      reportFailure("Failed with starter", e);
    }
  }

  async function selectAndChat(model: any) {
    if (!modelSupportsChat(model)) {
      statusMessage = `${model.alias} is an STT/audio model and cannot be used for chat.`;
      currentView = 'audio';
      await useSTTModelForAudio(model).catch(() => {});
      return;
    }
    try {
      selectedModelAlias = model.alias;
      selectedModel = { alias: model.alias };
      chatClient = null;
      startFreshConversation();
      currentView = "chat";
      statusMessage = `Chatting with ${model.alias}`;

      // === Step 4: apply good default for this model
      if (recommendedMaxTurns && recommendedMaxTurns !== contextTurns) {
        contextTurns = recommendedMaxTurns;
      }

      const startResult = await startServiceForModel(model.alias);
      statusMessage = `Chatting with ${model.alias}${serviceQualifier(startResult.result)}`;
    } catch (e: any) {
      reportFailure("Failed to select", e);
    }
  }

  async function loadAndSelect(model: any) {
    if (!modelSupportsChat(model)) {
      statusMessage = `${model.alias} is an STT/audio model. Switching to Playground → Voice.`;
      await useSTTModelForAudio(model);
      currentView = 'audio';
      return;
    }
    try {
      const nav = beginChatNavigation();
      await loadModelAndMaybeStart(model);
      if (!chatNavigationCurrent(nav)) {
        statusMessage = `${model.alias} is loaded. The chat changed while it loaded — pick it in the chat header to use it.`;
        return;
      }
      await selectAndChat(model);
    } catch (e: any) {
      reportFailure("Load failed", e);
    }
  }

  // Dedicated path for audio/STT: loads the model in the audio lane without
  // affecting the chat lane or the running chat service endpoint.
  async function useSTTModelForAudio(model: any) {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    const release = beginPoolMutation();
    try {
      const alias = model.alias;

      if (!model.isCached) {
        statusMessage = `Downloading STT model ${alias}...`;
        await downloadAndTrack(model);
      }

      statusMessage = `Loading ${alias} for audio transcription...`;
      await sendLoadToSidecar(model, 'audio');
      selectedSTTModelAlias = alias;
      audioLaneModelAlias = alias;

      statusMessage = `Audio ready: ${alias}`;
      await refreshCatalogModels();
      await loadSTTModels();
    } catch (e: any) {
      reportFailure("Failed to prepare STT model", e);
    } finally {
      release();
    }
  }

  // Native code owns the tray from startup (Open / Quit). Closing the window only hides when
  // the user asked to keep the service in the background; otherwise this path quits.
  async function quitFromWindowClose() {
    // destroy() below bypasses every other shutdown path, so this is the only chance to write.
    flushConversations();
    try {
      const shutdown = await quitRuntime();
      if (shutdown.termination === "unconfirmed") {
        appendAppLog("Runtime termination could not be confirmed before Flint exited", "warn");
      } else if (shutdown.cleanup && shutdown.cleanup.cleanup !== "confirmed") {
        appendAppLog(
          `Runtime exited after cleanup was ${shutdown.cleanup.cleanup}; some active work may not have drained`,
          "warn",
        );
      }
    } catch (e: any) {
      appendAppLog(`Runtime shutdown failed before exit: ${e?.message || e}`, "warn");
    }
    // Again, after the awaits. A streaming callback can land while the service is stopping, so
    // the flush above is not necessarily the last state worth writing.
    flushConversations();
    await quitDesktopApp();
  }

  async function handleCloseRequested(event: { preventDefault: () => void }) {
    // Flush first, before any branch can let the window go. Component cleanup is not a reliable
    // shutdown hook, so this is the last point at which unsaved conversations can still be
    // written.
    flushConversations();
    if (!keepServiceInBackground || !state.serviceRunning) {
      event.preventDefault();
      await quitFromWindowClose();
      return;
    }
    event.preventDefault();
    await getCurrentWindow().hide();
    appendAppLog("Window closed to tray — local service keeps running");
    if (!trayHideNotified) {
      trayHideNotified = true;
      try {
        const notification = await import("@tauri-apps/plugin-notification");
        if (await notification.isPermissionGranted()) {
          notification.sendNotification({
            title: "Flint is still running",
            body: `The local endpoint stays available at http://127.0.0.1:${appliedNetworkPort}/v1. Use the tray icon to reopen or quit.`,
          });
        }
      } catch {}
    }
  }

  let unlistenCloseRequested: (() => void) | null = null;
  let unlistenQuitFlush: (() => void) | null = null;
  let mountDisposed = false;

  onMount(() => {
    hostPlatform = detectHostPlatform();
    const scheduleMessageTimestampRefresh = () => {
      if (messageTimestampRefreshTimer) clearTimeout(messageTimestampRefreshTimer);
      messageTimestampRefreshTimer = setTimeout(() => {
        messageTimestampNow = Date.now();
        scheduleMessageTimestampRefresh();
      }, millisecondsUntilNextLocalDay());
    };
    scheduleMessageTimestampRefresh();
    // Subscribe to the SDK store
    unsubscribe = sdkStateStore.subscribe(syncFromStore);

    // Register lifecycle listeners before any fallible storage work, so a storage failure
    // can never leave the app without a keyboard handler or close-to-tray hook.
    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);
    document.addEventListener('keydown', handleGlobalKeydown);
    // Native quit does not reach handleCloseRequested, so treat losing the window as a cue to
    // write. See flushOnHide.
    document.addEventListener('visibilitychange', flushOnHide);
    window.addEventListener('pagehide', flushOnHide);
    window.addEventListener('blur', flushOnHide);
    // Native Cmd+Q / Dock Quit / tray Quit never reach onCloseRequested (tauri#9198).
    // The supervisor emits flint-quit-flush; we write, then ack so exit can proceed.
    void subscribeQuitFlush(() => {
      flushConversations();
    }).then((un) => {
      if (mountDisposed) un();
      else unlistenQuitFlush = un;
    }).catch((e) => console.warn("[flint] quit-flush listener unavailable", e));
    getCurrentWindow()
      .onCloseRequested(handleCloseRequested)
      .then((un) => {
        // The component can be torn down before this resolves; drop the listener instead of
        // leaking it.
        if (mountDisposed) un();
        else unlistenCloseRequested = un;
      })
      .catch((e) => console.warn("[flint] close-to-tray unavailable", e));

    // Hydrate every persisted store *before* enabling autosave, and before init() starts any
    // async work. persistChat() is inert until `hydrated` flips.
    //
    // Order matters: loadConversations() opens the archive and installs the active
    // conversation's thread, so it must run before restoreChat(), which restores only app-level
    // settings and must not touch the thread it just loaded.
    let mayPersist = true;
    try {
      loadConversations();
      mayPersist = restoreChat();
      // Overrides sit on top of the app defaults restoreChat() just restored, so that a startup
      // and a later selection of the same conversation produce the same configuration.
      if (pendingConversationSettingsSet) {
        // Read from the raw stored bag, not from `selectedModelAlias` after resolution. A
        // conversation that stores no model inherits the baseline's last-used alias, and taking
        // the resolved value would present that inherited alias as an explicit request — which
        // would then outrank the user's configured default chat model at startup.
        startupConversationAlias =
          readConversationSettings(pendingConversationSettings).settings.modelAlias || "";
        applyConversationSettings(pendingConversationSettings);
        pendingConversationSettings = undefined;
        pendingConversationSettingsSet = false;
      }
      if (
        startupCreatedConversationId
        && threadLoadedFor === startupCreatedConversationId
      ) {
        const created = findConversation(conversationArchive, startupCreatedConversationId);
        const patch = startupWebToolsPatch(created?.settings, webToolsForNewChats);
        if (patch) commitChatSettings(patch);
      }
      loadCompareHistory();
      loadCustomPersonasState();
    } finally {
      hydrated = mayPersist;
    }

    init();

    return () => {
      mountDisposed = true;
      if (backgroundArchiveSaveTimer) {
        clearTimeout(backgroundArchiveSaveTimer);
        backgroundArchiveSaveTimer = null;
      }
      if (messageTimestampRefreshTimer) {
        clearTimeout(messageTimestampRefreshTimer);
        messageTimestampRefreshTimer = null;
      }
      if (unsubscribe) unsubscribe();
      document.removeEventListener('keydown', handleGlobalKeydown);
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
      unlistenCloseRequested?.();
      unlistenQuitFlush?.();
      document.removeEventListener('visibilitychange', flushOnHide);
      window.removeEventListener('pagehide', flushOnHide);
      window.removeEventListener('blur', flushOnHide);
      flushConversations();
      // After the final flush: a pending retry would hold this component's archive and could
      // overwrite whatever replaced it.
      cancelConversationRetry();
    };
  });

  // Auto-save the loaded conversation when its thread changes.
  //
  // Gated on the thread being attributed rather than on it being non-empty: emptying a
  // conversation is a change that must be stored, and `captureThread` refuses an unattributed
  // thread anyway, so the old `length > 0` guard only suppressed legitimate saves.
  // untrack: saveConversations() both reads and writes `conversationArchive`, so tracking its
  // reads would make this effect invalidate itself on every save — a save → assign → save loop.
  // The dependencies that should fire it are read directly here instead.
  $effect(() => {
    if (!hydrated) return;
    const loaded = threadLoadedFor;
    // Establishes the dependency on the thread itself. Every mutation path reassigns
    // `chatMessages` (in-place flag edits are followed by a spread) so this sees them all.
    void chatMessages.length;
    if (!loaded) return;
    untrack(() => saveConversations());
  });

  async function requestDownloadCancellation(requestId: number) {
    try {
      const accepted = await cancelDownload(requestId);
      statusMessage = accepted
        ? "Cancellation requested. Waiting for the runtime to settle the download…"
        : "The download already settled; checking its final result…";
    } catch (e: any) {
      statusMessage = `Could not request download cancellation: ${e?.message || e}`;
    }
  }

  async function downloadAndTrack(model: any) {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      throw new Error(blocked);
    }
    downloadingModelAliases = { ...downloadingModelAliases, [model.alias]: true };
    // Routed through the same fence as load/unload/delete: a download consumes disk/network
    // work a benchmark's own target loads would otherwise have exclusive use of, and it must be
    // visible to `otherInferenceInFlight()` (checked by benchmark admission) exactly like those
    // other pool-affecting operations already are.
    const release = beginPoolMutation();
    let requestId: number | null = null;
    try {
      statusMessage = `Downloading ${model.alias}...`;
      await downloadModel(
        model,
        (p: number) => {
          statusMessage = `Downloading ${model.alias}: ${p.toFixed(1)}%`;
        },
        undefined,
        () => {
          statusMessage = `Downloading ${model.alias}: no progress reported for 60 seconds. Still awaiting the runtime; Flint has not cancelled this request.`;
        },
        (id: number) => {
          requestId = id;
          downloadingModelRequestIds = { ...downloadingModelRequestIds, [model.alias]: id };
        },
      );
      setModelRuntimeMeta(model.alias, { downloadedAt: new Date().toISOString() });
      statusMessage = `${model.alias} downloaded`;
      await refreshCatalogModels();
    } catch (e: any) {
      statusMessage = e?.certainty === "cancelled"
        ? `Download cancelled: ${e?.message || "the native download settled."}`
        : `Download failed: ${e?.message || e}`;
      throw e;
    } finally {
      release();
      const next = { ...downloadingModelAliases };
      delete next[model.alias];
      downloadingModelAliases = next;
      if (downloadingModelRequestIds[model.alias] === requestId) {
        const requestIds = { ...downloadingModelRequestIds };
        delete requestIds[model.alias];
        downloadingModelRequestIds = requestIds;
      }
    }
  }

  /**
   * Load a model into the chat lane and, opportunistically, bring the service up for it.
   *
   * Returns the service-start outcome so a caller about to announce "ready" can qualify it. The
   * value describes the *service* only; a failed load throws.
   *
   * The load is the prerequisite, so any load failure propagates. Returning "failed" for it
   * would be indistinguishable from a failed service start, and callers would go on to announce
   * the model ready while reporting a service problem — losing both the operation that actually
   * failed and its explanation. An uncertain load matters twice over, because `startService`
   * makes the sidecar run `ensureModel(alias)` and would load the same model again.
   *
   * The bookkeeping after the load — refreshing the list, recording acceleration, adopting the
   * model into the chat and audio lanes — is not part of either operation. It runs in its own
   * guard so that a failure there neither claims the load failed nor is reported as a service
   * problem, since by then the model is loaded and the service is in whatever state the start
   * left it. Most callers ignore the return value, so a bookkeeping failure that came back as
   * `failed` was simply lost; it is surfaced in the status line instead, where it is read.
   */
  async function loadModelAndMaybeStart(model: any): Promise<ServiceStartAttempt> {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      throw new Error(blocked);
    }
    let loadResult: any;
    const release = beginPoolMutation();
    try {
      statusMessage = `Loading ${model.alias}...`;
      appendAppLog(`Loading model ${model.alias} (chat lane)`);
      loadResult = await sendLoadToSidecar(model, 'chat');
    } catch (e: any) {
      reportFailure("Load failed", e);
      throw e;
    } finally {
      release();
    }

    const loadAccel = String(loadResult?.acceleration?.active || "").trim();
    if (loadAccel) {
      setModelRuntimeMeta(model.alias, { lastUsedAcceleration: loadAccel });
    }
    statusMessage = `${model.alias} loaded`;

    // Never throws: it reports its outcome in the returned value.
    const startResult = await startServiceForModel(model.alias);
    if (startResult.result === "started") {
      statusMessage = `${model.alias} loaded + service started`;
    }

    try {
      await refreshCatalogModels();
    } catch (e: any) {
      // The list is a view of the model, not the model itself, so a stale list does not make the
      // loaded model unusable — and saying "load failed" about a model that is loaded would send
      // the user to fix the wrong thing.
      const detail = e?.message || e;
      appendAppLog(`Model list refresh failed after loading ${model.alias}: ${detail}`, "error");
      statusMessage = `${model.alias} loaded, but the model list could not be refreshed: ${detail}`;
    }

    // Deliberately outside the guard above: adopting the model into a lane depends on the load,
    // not on the list having been refreshed.
    // Chat: plain "Load" should become the current chat model when none is set.
    if (modelSupportsChat(model) && !selectedModelAlias) {
      selectedModelAlias = model.alias;
      selectedModel = { alias: model.alias };
      chatClient = null;
    }

    // If this was an STT model loaded from the main UI (e.g. Models tab "Load" button),
    // make the Audio page inherit it automatically.
    if (modelSupportsAudio(model)) {
      selectedSTTModelAlias = model.alias;
    }
    return startResult;
  }

  /** Switch the active chat model (does not clear conversation history). */
  async function setChatModel(alias: string) {
    const next = String(alias || "").trim();
    if (!next) return;
    const model = state.models.find((m: any) => m.alias === next);
    if (!model || !modelSupportsChat(model)) {
      statusMessage = `${next} is not a chat model.`;
      return;
    }
    // Checked before any state mutation: selecting an already-loaded model is harmless and stays
    // allowed, but loading a new one would race the benchmark's own load, so it must not proceed
    // — and must not leave selectedModelAlias pointing at a model that was never loaded.
    if (!model.isLoaded) {
      const blocked = blockedByExclusivePoolRun();
      if (blocked) {
        statusMessage = blocked;
        return;
      }
    }
    // Recorded before the first await, against the conversation that was active when the user
    // picked. Loading a model can take a long time, and a switch made while it loads must not
    // receive this choice.
    commitChatSettings({ modelAlias: next });
    // Claimed synchronously: an explicit pick outranks anything already in flight. Without this
    // the startup prewarm, which only checks whether it has been superseded, would still
    // consider itself current and would publish its own model over the one just chosen.
    const nav = beginChatNavigation();
    try {
      selectedModelAlias = next;
      selectedModel = { alias: next };
      chatClient = null;
      const startResult = !model.isLoaded
        ? await loadModelAndMaybeStart(model)
        : await startServiceForModel(next);
      if (chatNavigationCurrent(nav))
        statusMessage = `Chatting with ${next}${serviceQualifier(startResult.result)}`;
      persistChat();
    } catch (e: any) {
      reportFailure(`Failed to select ${next}`, e);
    }
  }

  async function sendLoadToSidecar(model: any, lane?: 'chat' | 'audio') {
    return await sdkLoadModel(model, lane);
  }

  /** Pinning only stops *automatic* eviction; it does nothing to stop a user from directly
   * unloading, variant-switching, or deleting a benchmark's pinned target from Models/Monitor
   * while a run is in flight, which would invalidate or fail the remaining measurements. Blocked
   * globally (not scoped to the run's specific target aliases) to match the coarse-grained
   * benchmark/Arena mutex above — the page doesn't otherwise track per-run target aliases, and
   * per-alias scoping would add a new class of staleness bugs for a feature already accepted as
   * coarse elsewhere in this PR.
   *
   * The endpoint self-test holds the same fence. It loads models through the gateway and
   * afterwards puts the pool back the way it found it, so a user load or unload in the middle
   * would be undone by that cleanup, or mistaken for the run's own work. */
  function blockedByExclusivePoolRun(): string | null {
    if (benchmarkRunInFlight) return "A benchmark run is active — stop it before changing loaded models.";
    if (endpointSelfTestBusy) return "The endpoint self-test is running — wait for it before changing loaded models.";
    return null;
  }

  function runTryItPoolMutation<T>(operation: () => Promise<T>): Promise<T> {
    return runTryItWithPoolFence({
      blocked: blockedByExclusivePoolRun,
      begin: beginPoolMutation,
      run: operation,
      refresh: pollPoolStatus,
    });
  }

  async function unloadModel(model: any) {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    const release = beginPoolMutation();
    try {
      statusMessage = `Unloading ${model.alias}...`;
      await sdkUnloadModel(model);
      statusMessage = `${model.alias} unloaded`;
      await refreshCatalogModels();
    } catch (e: any) {
      statusMessage = `Unload failed: ${e?.message || e}`;
    } finally {
      release();
    }
  }

  function shortVariantLabel(variantId: string): string {
    const base = String(variantId || "").split(":")[0] || variantId;
    const parts = base.split("-");
    return parts.slice(-3).join("-") || base;
  }

  async function loadVariant(model: any, variantId: string) {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    const release = beginPoolMutation();
    try {
      statusMessage = `Loading ${model.alias} (${shortVariantLabel(variantId)})...`;
      appendAppLog(`Loading model ${model.alias} variant ${variantId}`);
      await sdkLoadModel(model, "chat", variantId);
      const startResult = await startServiceForModel(model.alias);
      statusMessage = `${model.alias} loaded (${shortVariantLabel(variantId)})${serviceQualifier(startResult.result)}`;
      await refreshCatalogModels();
    } catch (e: any) {
      reportFailure("Load failed", e);
    } finally {
      release();
    }
  }

  /** Load a specific variant (if needed) and open chat with that model. */
  async function loadAndChatVariant(model: any, variantId: string) {
    if (!modelSupportsChat(model)) {
      statusMessage = `${model.alias} is not a chat model.`;
      return;
    }
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    const release = beginPoolMutation();
    try {
      const nav = beginChatNavigation();
      const alreadyThis =
        loadedPoolEntries.some((e: any) => e.alias === model.alias && e.variantId === variantId);
      if (!alreadyThis) {
        statusMessage = `Loading ${model.alias} (${shortVariantLabel(variantId)})...`;
        appendAppLog(`Load & Chat: ${model.alias} variant ${variantId}`);
        await sdkLoadModel(model, "chat", variantId);
      }
      if (!chatNavigationCurrent(nav)) {
        statusMessage = `${model.alias} is loaded. The chat changed while it loaded — pick it in the chat header to use it.`;
        return;
      }
      selectedModelAlias = model.alias;
      selectedModel = { alias: model.alias };
      chatClient = null;
      startFreshConversation();
      if (recommendedMaxTurns && recommendedMaxTurns !== contextTurns) {
        contextTurns = recommendedMaxTurns;
      }
      const startResult = await startServiceForModel(model.alias);
      await refreshCatalogModels();
      statusMessage = `Chatting with ${model.alias} (${shortVariantLabel(variantId)})${serviceQualifier(startResult.result)}`;
      currentView = "chat";
      persistChat();
    } catch (e: any) {
      reportFailure("Load & Chat failed", e);
    } finally {
      release();
    }
  }

  async function downloadVariant(model: any, variantId: string) {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    downloadingVariantIds = { ...downloadingVariantIds, [variantId]: true };
    const release = beginPoolMutation();
    let requestId: number | null = null;
    try {
      statusMessage = `Downloading ${model.alias} variant...`;
      await downloadModel(
        model,
        (p: number) => {
          statusMessage = `Downloading ${model.alias}: ${p.toFixed(1)}%`;
        },
        variantId,
        () => {
          statusMessage = `Downloading ${model.alias}: no progress reported for 60 seconds. Still awaiting the runtime; Flint has not cancelled this request.`;
        },
        (id: number) => {
          requestId = id;
          downloadingVariantRequestIds = { ...downloadingVariantRequestIds, [variantId]: id };
        },
      );
      setModelRuntimeMeta(model.alias, { downloadedAt: new Date().toISOString() });
      statusMessage = `${model.alias} variant downloaded`;
      await refreshCatalogModels();
    } catch (e: any) {
      statusMessage = e?.certainty === "cancelled"
        ? `Download cancelled: ${e?.message || "the native download settled."}`
        : `Download failed: ${e?.message || e}`;
    } finally {
      release();
      const next = { ...downloadingVariantIds };
      delete next[variantId];
      downloadingVariantIds = next;
      if (downloadingVariantRequestIds[variantId] === requestId) {
        const requestIds = { ...downloadingVariantRequestIds };
        delete requestIds[variantId];
        downloadingVariantRequestIds = requestIds;
      }
    }
  }

  function handleDeleteResult(
    deleteResult: { catalogRefreshRequiresRestart?: boolean } | undefined,
    successMessage: string,
  ) {
    if (deleteResult?.catalogRefreshRequiresRestart) {
      statusMessage = `${successMessage}. Restart Flint to refresh the model catalog.`;
      appendAppLog(statusMessage, "warn");
    } else {
      statusMessage = successMessage;
    }
  }

  async function deleteVariant(model: any, variantId: string) {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    try {
      const label = shortVariantLabel(variantId);
      const confirmed = await askConfirm(
        `Delete variant "${label}" of "${model.alias}" from disk?\n\n${variantId}\n\nThis cannot be undone.`,
        "Delete variant",
      );
      if (confirmed !== "yes") {
        if (confirmed === "no") statusMessage = `Delete cancelled for ${label}`;
        return;
      }
      const blockedAfterConfirm = blockedByExclusivePoolRun();
      if (blockedAfterConfirm) {
        statusMessage = blockedAfterConfirm;
        return;
      }
      const release = beginPoolMutation();
      try {
        statusMessage = `Deleting ${model.alias} (${label})...`;
        const isLoadedVariant = loadedPoolEntries.some(
          (e: any) => e.alias === model.alias && e.variantId === variantId,
        );
        if (isLoadedVariant) {
          await sdkUnloadModel(model);
        }
        const result = await sdkDeleteModel(model, variantId);
        const deletedMessage = `${model.alias} variant deleted (${label})`;
        // If no other variants remain cached, clear selection/meta like full delete
        const refreshed = state.models.find((m: ModelInfo) => m.alias === model.alias);
        const anyCached =
          refreshed?.isCached ||
          ((refreshed as any)?.variants || []).some((v: any) => v.cached);
        if (!anyCached) {
          if (selectedModelAlias === model.alias) selectedModelAlias = "";
          if (modelRuntimeMeta[model.alias]) {
            const nextMeta = { ...modelRuntimeMeta };
            delete nextMeta[model.alias];
            modelRuntimeMeta = nextMeta;
            persistChat();
          }
        }
        handleDeleteResult(result, deletedMessage);
      } finally {
        release();
      }

    } catch (e: any) {
      statusMessage = `Delete variant failed: ${e?.message || e}`;
    }
  }

  function accelBadgeInfo(deviceType: string | null, ep: string | null): { label: string; cls: string } {
    const device = deviceType ?? 'CPU';
    const epNorm = (ep ?? 'generic').toLowerCase().replace(/executionprovider$/i, '').trim();
    let epLabel: string;
    let cls: string;
    if (epNorm === 'cuda')                        { epLabel = 'CUDA';      cls = 'ep-cuda';      }
    else if (epNorm === 'qnn')                    { epLabel = 'QNN';       cls = 'ep-qnn';       }
    else if (epNorm === 'dml')                    { epLabel = 'DirectML';  cls = 'ep-dml';       }
    else if (epNorm.includes('openvino'))         { epLabel = 'OpenVINO';  cls = 'ep-openvino';  }
    else if (epNorm === 'webgpu')                 { epLabel = 'WebGPU';    cls = 'ep-webgpu';    }
    else if (epNorm.includes('tensorrt'))         { epLabel = 'TensorRT';  cls = 'ep-tensorrt';  }
    else if (epNorm.includes('vitis'))            { epLabel = 'Vitis';     cls = 'ep-vitis';     }
    else                                          { epLabel = 'Generic';   cls = 'ep-generic';   }
    return { label: `${device} (${epLabel})`, cls };
  }

  function toggleStartup(alias: string, variantId: string | null) {
    if (startupModels[alias] !== undefined) {
      const updated = { ...startupModels };
      delete updated[alias];
      startupModels = updated;
    } else {
      // Capture the currently loaded variant so the right device type reloads on startup
      const activeVariantId = loadedPoolEntries.find((e: any) => e.alias === alias)?.variantId ?? variantId;
      startupModels = { ...startupModels, [alias]: activeVariantId };
    }
    persistChat();
  }

  async function deleteCachedModel(model: any) {
    const blocked = blockedByExclusivePoolRun();
    if (blocked) {
      statusMessage = blocked;
      return;
    }
    try {
      const variantCount = ((model as any).variants || []).filter((v: any) => v.cached).length;
      const confirmed = await askConfirm(
        variantCount > 1
          ? `Delete ALL ${variantCount} cached variants of "${model.alias}" from disk? This cannot be undone.`
          : `Delete cached model "${model.alias}" from disk? This cannot be undone.`,
        "Delete model",
      );
      if (confirmed !== "yes") {
        if (confirmed === "no") statusMessage = `Delete cancelled for ${model.alias}`;
        return;
      }
      const blockedAfterConfirm = blockedByExclusivePoolRun();
      if (blockedAfterConfirm) {
        statusMessage = blockedAfterConfirm;
        return;
      }
      const release = beginPoolMutation();
      try {
        statusMessage = `Deleting ${model.alias}...`;
        if (model.isLoaded) {
          await sdkUnloadModel(model);
        }
        const result = await sdkDeleteModel(model);
        if (selectedModelAlias === model.alias) {
          selectedModelAlias = "";
        }
        if (modelRuntimeMeta[model.alias]) {
          const nextMeta = { ...modelRuntimeMeta };
          delete nextMeta[model.alias];
          modelRuntimeMeta = nextMeta;
          persistChat();
        }
        handleDeleteResult(result, `${model.alias} deleted`);
      } finally {
        release();
      }
    } catch (e: any) {
      // "Delete failed: it may have completed" is a contradiction, so an uncertain outcome
      // states itself rather than being introduced as a failure.
      statusMessage = isUncertainOutcome(e)
        ? e?.message || String(e)
        : `Delete failed: ${e?.message || e}`;
      await refreshCatalogModels().catch(() => {});
    }
  }

  let storedWebConsent = $state(loadStoredWebConsent(
    typeof localStorage === "undefined" ? null : localStorage,
  ));
  let sessionWebConsent = $state(emptySessionWebConsent());
  // One resolver slot drops an in-flight prompt when another conversation reaches
  // consent at the same time, and that send waits forever.
  let webToolsForNewChats = $state(false);
  let webHostBlocklistText = $state("");
  let webToolsDefaultHintShown = $state(false);
  let webBlocklistRejected = $state<string[]>([]);
  let lastContextFit: {
    shortened?: boolean;
    omittedPinned?: number;
    omittedSummaries?: number;
    omittedHistory?: number;
    toolsViable?: boolean;
  } | null = null;

  function contextFitSentence(fit: {
    shortened?: boolean;
    omittedPinned?: number;
    omittedSummaries?: number;
    omittedHistory?: number;
  } | null): string {
    if (!fit) return "";
    const parts: string[] = [];
    if (fit.shortened) parts.push("Page text shortened to fit this model's context");
    const pinned = fit.omittedPinned || 0;
    const summaries = fit.omittedSummaries || 0;
    const history = fit.omittedHistory || 0;
    if (pinned || summaries || history) {
      parts.push(`left ${pinned} pinned, ${summaries} summarized, and ${history} earlier messages out of this request`);
    }
    return parts.length ? `${parts.join(", ")}.` : "";
  }

  function visionHistoryThroughLatestUser(messages: any[]): any[] {
    let latest = -1;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "user") {
        latest = i;
        break;
      }
    }
    const throughLatest = latest < 0 ? messages : messages.slice(0, latest + 1);
    return throughLatest.filter((message) => message?.role !== "tool");
  }

  const webHostBlocklist = $derived(
    mergeBlocklists(BUILT_IN_WEB_BLOCKLIST, parseBlocklistText(webHostBlocklistText).hosts, []),
  );
  // Detects URLs typed or pasted into the chat input that have not been fetched yet.
  let detectedUrls = $derived.by(() =>
    detectFetchableUrls(chatInput, pendingUrlFetches.map((fetch) => fetch.url), webHostBlocklist),
  );
  let webConsentQueue = $state<Array<
    | { kind: "search"; query: string; afterWebText?: boolean; resolve: (choice: SearchChoice | null) => void }
    | {
      kind: "domain";
      host: string;
      url: string;
      conversationId: string;
      redirect: boolean;
      resolve: (choice: DomainChoice | null) => void;
    }
  >>([]);
  const webConsentPrompt = $derived(webConsentQueue[0] ?? null);
  // Allow all URLs follows the conversation that asked, which may be behind the one on screen.
  const webConsentGrantTarget = $derived.by(() => {
    const prompt = webConsentPrompt;
    if (!prompt || prompt.kind !== "domain") return null;
    const requested = findConversation(conversationArchive, prompt.conversationId);
    const visible = findConversation(conversationArchive, threadLoadedFor);
    return allUrlsGrantTarget(
      prompt.conversationId,
      requested?.title,
      threadLoadedFor,
      visible?.title,
    );
  });
  let webConsentDialog = $state<HTMLDivElement | null>(null);
  let webConsentReturnFocus: HTMLElement | null = null;
  // The gesture that answered one prompt must not answer the next one in the queue.
  let consentHeldKeys = new Set<string>();
  let consentPointerLatchUntil = 0;

  function acceptConsentChoice(event: MouseEvent, choice: SearchChoice | DomainChoice | null) {
    // Keyboard activation reports detail 0. A pointer click reports a positive
    // detail, including the second click of a double-click after the button
    // underneath it has been replaced by the next prompt.
    const pointer = event.detail !== 0;
    if (pointer && !consentPointerAllows(consentPointerLatchUntil, performance.now())) return;
    finishWebConsent(choice);
    if (pointer && webConsentQueue.length > 0) {
      consentPointerLatchUntil = latchConsentPointer(performance.now());
    }
  }

  function persistWebConsent(next: StoredWebConsent): boolean {
    const saved = saveStoredWebConsent(typeof localStorage === "undefined" ? null : localStorage, next);
    if (!saved) {
      statusMessage = "Could not save web approvals on this device. The previous choice is unchanged.";
      appendAppLog(statusMessage, "warn");
      return false;
    }
    storedWebConsent = next;
    return true;
  }

  function applyWebConsent(next: { stored: StoredWebConsent; session: SessionWebConsent }) {
    if (next.stored !== storedWebConsent && !persistWebConsent(next.stored)) return;
    sessionWebConsent = next.session;
  }

  function forgetWebApprovals() {
    if (!persistWebConsent(emptyStoredWebConsent())) return;
    sessionWebConsent = emptySessionWebConsent();
  }

  function setWebToolsForNewChats(enabled: boolean) {
    webToolsForNewChats = enabled;
    if (enabled && !webToolsDefaultHintShown) {
      webToolsDefaultHintShown = true;
      statusMessage = "New chats on this device will start with Web search on.";
    }
    persistChat();
  }

  function commitWebBlocklist() {
    webBlocklistRejected = parseBlocklistText(webHostBlocklistText).rejected;
    persistChat();
  }

  function rememberConsentReturnFocus() {
    // The shell becomes inert when this prompt renders, and the browser moves
    // focus off the opener before the dialog effect can read it.
    if (webConsentReturnFocus instanceof HTMLElement && webConsentReturnFocus.isConnected) return;
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return;
    if (webConsentDialog?.contains(active)) return;
    webConsentReturnFocus = active;
  }

  function askSearchApproval(query: string, afterWebText = false): Promise<SearchChoice | null> {
    // A standing grant covers a search only before web text enters this request.
    // The later-turn source index is Flint metadata and does not count.
    if (!afterWebText && searchGranted(storedWebConsent, sessionWebConsent)) return Promise.resolve("session");
    return new Promise((resolve) => {
      rememberConsentReturnFocus();
      webConsentQueue = [...webConsentQueue, { kind: "search", query, afterWebText, resolve }];
    });
  }

  function askDomainApproval(
    host: string,
    url: string,
    conversationId: string,
    redirect = false,
  ): Promise<DomainChoice | null> {
    return new Promise((resolve) => {
      rememberConsentReturnFocus();
      webConsentQueue = [...webConsentQueue, { kind: "domain", host, url, conversationId, redirect, resolve }];
    });
  }

  function finishWebConsent(choice: SearchChoice | DomainChoice | null) {
    const prompt = webConsentQueue[0];
    if (!prompt) return;
    let stored = storedWebConsent;
    let session = sessionWebConsent;
    let resolved: SearchChoice | DomainChoice | null = null;
    if (prompt.kind === "search") {
      const searchChoice = choice === "once" || choice === "session" || choice === "forever" ? choice : null;
      if (searchChoice) {
        const next = grantSearch(stored, session, searchChoice);
        stored = next.stored;
        session = next.session;
      }
      resolved = searchChoice;
    } else {
      const domainChoice = choice === "once" || choice === "session" || choice === "forever" || choice === "all-urls"
        ? choice
        : null;
      if (domainChoice) {
        const next = grantDomain(stored, session, prompt.host, domainChoice, prompt.conversationId);
        stored = next.stored;
        session = next.session;
      }
      resolved = domainChoice;
    }
    applyWebConsent({ stored, session });
    // A one-time choice does not satisfy the next prompt. A session, forever, or
    // all-URL grant does, so those waiting requests must not show another dialog.
    // Use the grant that was kept. A failed save must not cover the next prompt.
    const split = splitCoveredConsentPrompts(storedWebConsent, sessionWebConsent, webConsentQueue.slice(1));
    webConsentQueue = split.remaining;
    prompt.resolve(resolved);
    for (const covered of split.covered) covered.resolve("once");
  }

  $effect(() => {
    const dialog = webConsentDialog;
    const prompt = webConsentQueue[0];
    if (!dialog || !prompt) return;
    if (!(webConsentReturnFocus instanceof HTMLElement) || !webConsentReturnFocus.isConnected) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && !dialog.contains(active)) {
        webConsentReturnFocus = active;
      }
    }
    const grantButton = dialogFocusable(dialog)[0];
    // A held Enter would activate whichever grant button receives focus.
    (consentHeldKeys.size > 0 ? dialog : (grantButton ?? dialog)).focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (!webConsentDialog) return;
      if (event.key === "Enter" || event.key === " " || event.key === "Escape") {
        const gate = consentKeyGate(consentHeldKeys, event.key, event.repeat);
        consentHeldKeys = gate.held;
        if (!gate.allow) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finishWebConsent(null);
        return;
      }
      if (event.key === "Tab") {
        const trap = dialogTabTrap(
          document.activeElement,
          webConsentDialog,
          dialogFocusable(webConsentDialog),
          event.shiftKey,
        );
        if (trap.action === "default") return;
        event.preventDefault();
        trap.element.focus();
        return;
      }
      // Inert does not stop document shortcuts. Plain activation keys still reach
      // the focused consent button. Modified keys, including Ctrl+Space dictation,
      // must not act on the page underneath.
      if ((event.key === "Enter" || event.key === " ") && !event.metaKey && !event.ctrlKey && !event.altKey) return;
      event.stopPropagation();
    };
    const focusGrantAfterGesture = () => {
      const current = webConsentDialog;
      if (!current) return;
      // Space activates on keyup, so wait until that click has chosen.
      queueMicrotask(() => {
        if (consentHeldKeys.size > 0 || webConsentDialog !== current) return;
        dialogFocusable(current)[0]?.focus();
      });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const before = consentHeldKeys.size;
      consentHeldKeys = releaseConsentKey(consentHeldKeys, event.key);
      if (before > 0 && consentHeldKeys.size === 0) focusGrantAfterGesture();
    };
    const onWindowBlur = () => {
      if (consentHeldKeys.size === 0) return;
      // A lost keyup would leave the next Enter suppressed.
      consentHeldKeys = new Set();
      focusGrantAfterGesture();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onWindowBlur);
      if (webConsentQueue.length === 0) {
        consentHeldKeys = new Set();
        consentPointerLatchUntil = 0;
        const back = webConsentReturnFocus;
        webConsentReturnFocus = null;
        // Send is replaced by Stop once the reply starts. Focusing a disabled
        // control drops focus on the document, so wait until Stop is in the DOM.
        void tick().then(() => {
          const target = restoreDialogFocus(back, [
            ...document.querySelectorAll<HTMLElement>("form button.stop"),
          ]);
          target?.focus();
        });
      }
    };
  });

  async function sendMessage(e: Event) {
    e.preventDefault();
    if (webConsentPrompt) return;
    if (benchmarkRunInFlight) {
      statusMessage = "Chat is disabled while a benchmark run is active — it would contend for inference and invalidate the measurements.";
      return;
    }
    if (chatBlockedByLoadedSTT) {
      statusMessage = "Text chat is disabled while an STT model is active. Load a chat model to continue.";
      return;
    }
    if (!selectedModelAlias?.trim()) {
      statusMessage = "Select a chat model first (header picker or Models → Load & Chat).";
      return;
    }
    if (!selectedModelSupportsChat) {
      statusMessage = "Current model does not support chat completions.";
      return;
    }
    if (!canDispatchChat) {
      statusMessage = "The local runtime is not ready yet. Wait for it to finish starting before sending.";
      return;
    }
    if (
      (!chatInput.trim() && attachedImages.length === 0 && attachedTextFiles.length === 0)
    ) return;
    if (!threadLoadedFor || streamsByConversation.has(threadLoadedFor)) return;
    if (imageProcessingCount > 0) {
      statusMessage = "Wait for the attached image to finish preparing before sending.";
      return;
    }
    if (attachmentClassifications.count > 0) {
      statusMessage = "Wait for the attached files to finish preparing before sending.";
      return;
    }
    if (textAttachmentProcessingCount > 0) {
      statusMessage = "Wait for the attached text or code files to finish preparing before sending.";
      return;
    }
    const chatTransport = selectPlaygroundChatTransport(state.ready, canUseDirectChat);
    if (chatTransport === "unavailable") {
      statusMessage = "The local runtime is not ready yet. Wait for it to finish starting before sending.";
      return;
    }
    if (webToolsEnabled && chatTransport !== "sidecar") {
      statusMessage = "Web tools require Flint's supervised runtime transport.";
      return;
    }
    const frequencyPenaltyError = unsupportedFrequencyPenaltyMessage(frequencyPenalty);
    if (frequencyPenaltyError) {
      statusMessage = frequencyPenaltyError;
      return;
    }

    const text = chatInput.trim();
    const allowWebTools = webToolsEnabled;
    const requestModelAlias = selectedModelAlias;
    const requestGeneration = {
      preferredEp: selectedAccelerationPreference === "auto" ? undefined : selectedAccelerationPreference,
      temperature,
      maxTokens,
      topP,
      topK,
      frequencyPenalty,
      presencePenalty,
      randomSeed: randomSeed ?? undefined,
    };
    const nextMessages = [...chatMessages];
    const userCreatedAt = Date.now();

    // Fetched page bodies are request-only. They must never enter `nextMessages`, because that
    // array becomes the persisted conversation archive below.
    // Snapshot every finished chip before send clears the composer. A failure or a page with no
    // readable text must stay on the answer; a dismissed chip or one still loading is not a
    // retrieval outcome for this send.
    const chipAudit = urlChipRetrievalAudit(pendingUrlFetches);
    const doneFetches = pendingUrlFetches.filter((f) => f.status === 'done' && chipTextIsReadable(f.text));
    const sendCloser = createWebCloser();
    const retrievedOn = localRetrievalDate();
    const userAttachedImage = attachedImages.length > 0;
    // One user turn: the fence, then the question. There is no assistant acknowledgement.
    const chipFence = doneFetches.map((fetch) => buildWebEnvelope({
      closer: sendCloser,
      title: fetch.title || fetch.finalUrl || fetch.url,
      url: fetch.finalUrl || fetch.url,
      retrievedOn,
      body: fetch.text || "",
      truncated: fetch.truncated === true,
    })).join("\n\n");
    const questionText = chipFence ? `${chipFence}\n\n${text}` : text;

    let userContent: any = text;
    if ((attachedImages.length > 0 && isVisionModel) || attachedTextFiles.length > 0) {
      userContent = [
        { type: "text", text },
        ...attachedTextFiles,
        ...(isVisionModel
          ? attachedImages.map((url) => ({ type: "image_url", image_url: { url } }))
          : []),
      ];
    }
    nextMessages.push(createTimestampedMessage({
      role: "user",
      content: userContent,
    }, userCreatedAt));
    const stamped = ensureMessageIds(nextMessages as any, (i) => `msg-${Date.now()}-${i}`).messages as any;
    if (attachedImages.length > 0 || attachedTextFiles.length > 0) {
      try {
        const projected = captureThread(
          { archive: conversationArchive, thread: { loadedFor: threadLoadedFor, messages: stamped } },
          { now: Date.now() },
        );
        const archiveChars = serializeArchive(projected.archive).length;
        const otherStorageChars = storageCharsExcluding(localStorage, ARCHIVE_KEY);
        if (!imageAttachmentFitsArchive(archiveChars, otherStorageChars)) {
          attachmentNotice =
            "These attachments would exceed conversation storage. Remove an attachment or delete/export older conversations, then try again.";
          return;
        }
      } catch (error: any) {
        attachmentNotice =
          `Conversation storage could not be checked: ${error?.message || error}. The message was not sent.`;
        return;
      }
    }
    let requestMessages: any[];
    const typedFetchUrls = collectCurrentWebFetchUrls(
      stamped.at(-1),
      doneFetches.map((fetch) => fetch.url),
    );
    // The model decides whether to search. Flint still runs the search, checks
    // permission, and returns the snippets as an untrusted tool result.
    let fetchAllow = new Set<string>([
      ...typedFetchUrls,
      ...resultUrlsForConversation(sessionWebConsent, threadLoadedFor ?? ""),
    ]);
    let offerWebTools = allowWebTools;
    let webToolsSkippedNote = "";
    if (offerWebTools && modelCannotUseWebTools(requestModelAlias)) {
      offerWebTools = false;
      webToolsSkippedNote = WEB_TOOLS_UPSTREAM_NOTE;
    } else if (
      offerWebTools
      && catalogModelForEndpointId(state.models, requestModelAlias || "")?.supportsToolCalling === false
    ) {
      offerWebTools = false;
    }
    // The saved turn stays on `stamped`. The fence is copied onto the last message for this send only.
    const inferenceMessages = chipFence
      ? stamped.map((message: any, index: number) => (
          index === stamped.length - 1
            ? { ...message, content: messageContentWithFence(message.content, questionText) }
            : message
        ))
      : stamped;
    const sendFit = {
      closer: sendCloser,
      roundsRemaining: offerWebTools ? 2 : 0,
      reserveImage: false,
    };
    let openingFit: typeof lastContextFit = null;
    try {
      requestMessages = getMessagesForInference(
        inferenceMessages,
        true,
        chipFence.length > 0,
        offerWebTools,
        sendFit,
      );
      openingFit = lastContextFit;
      // Foundry rejects tool definitions together with image parts. Leave both
      // tools off and answer from the image.
      if (offerWebTools && messagesContainImages(requestMessages)) {
        offerWebTools = false;
        requestMessages = getMessagesForInference(
          inferenceMessages,
          true,
          chipFence.length > 0,
          false,
          { ...sendFit, roundsRemaining: 0 },
        );
        openingFit = lastContextFit;
      }
      if (offerWebTools && openingFit?.toolsViable === false) {
        offerWebTools = false;
        requestMessages = getMessagesForInference(
          inferenceMessages,
          true,
          chipFence.length > 0,
          false,
          { ...sendFit, roundsRemaining: 0 },
        );
        openingFit = lastContextFit;
      }
    } catch (error: any) {
      const message = error?.message || "The attached files could not be included safely.";
      if (attachedImages.length > 0 || attachedTextFiles.length > 0) {
        attachmentNotice = message;
      } else {
        statusMessage = message;
      }
      return;
    }
    chatMessages = stamped;
    // Retire every staged fetch attempt, including in-flight ones: a reply arriving after this
    // send would otherwise mark its chip done and become context and authority for the next one.
    clearUrlFetches();
    chatInput = "";
    clearComposerAttachments(); // clear after queuing for send
    const originId = threadLoadedFor;
    const requestController = new AbortController();
    const assistantId = `asst-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    streamsByConversation.set(originId, { controller: requestController, requestId: null, assistantId });
    abortController = requestController;
    activeStreamRequestId = null;
    syncVisibleStreaming();

    // A settled request must not stay cancellable: the sidecar records cancelled IDs and only a
    // live request's cleanup removes them, so Stop during retrieval would leak a stale entry.
    function releaseSettledRequestId() {
      const stream = streamsByConversation.get(originId);
      if (stream && stream.controller === requestController) stream.requestId = null;
      if (abortController === requestController) activeStreamRequestId = null;
    }

    // Deltas follow originId, not the visible thread. Switching conversations captures the
    // partial assistant turn into the archive; later tokens patch that record instead of the
    // chat now on screen.
    function updateAssistantMessage(patch: Record<string, any>): boolean {
      if (threadLoadedFor === originId) {
        const i = chatMessages.findIndex((m: any) => m.id === assistantId);
        if (i < 0) return false;
        chatMessages[i] = { ...chatMessages[i], ...patch };
        chatMessages = [...chatMessages];
        return true;
      }
      const patched = applyMessagePatch(
        conversationArchive,
        originId,
        assistantId,
        patch,
        Date.now(),
      );
      if (!patched.changed) return false;
      conversationArchive = patched.archive;
      conversationsDirty = true;
      scheduleBackgroundArchiveSave();
      return true;
    }

    // Scroll to bottom
    setTimeout(() => {
      if (messagesContainer)
        messagesContainer.scrollTop = messagesContainer.scrollHeight;
    }, 0);

    let assistantContent = "";
    let webRoundStarted = false;
    let webSources = [...chipAudit.sources];
    let webErrors = [...chipAudit.errors];
    let webQueries: string[] = [];
    let webTextInRequest = chipFence.length > 0 || requestCarriesTextAttachment(stamped);
    let webImageUrl = userAttachedImage
      ? ""
      : (doneFetches.find((fetch) => fetch.imageUrl)?.imageUrl || "");
    const packNote = contextFitSentence(openingFit);
    if (packNote) statusMessage = packNote;
    if (webToolsSkippedNote) statusMessage = webToolsSkippedNote;
    // The audit is a separate, app-controlled field: model Markdown cannot hide or restyle it.
    function fittedWebText(messages: readonly { content?: unknown }[]): string {
      const chunks: string[] = [];
      for (const message of messages) {
        const content = message?.content;
        if (typeof content === "string") {
          chunks.push(content);
          continue;
        }
        if (!Array.isArray(content)) continue;
        for (const part of content) {
          if (!part || typeof part !== "object" || (part as { type?: unknown }).type !== "text") continue;
          const textPart = (part as { text?: unknown }).text;
          if (typeof textPart === "string") chunks.push(textPart);
        }
      }
      return chunks.join("\n");
    }
    const webAuditPatch = () => {
      const sources = sourcesWithOwnBudgetShortened(webSources, fittedWebText(requestMessages));
      const webAudit = buildWebAudit(sources, webErrors, webQueries);
      return webAudit ? { webAudit } : {};
    };
    try {
      chatMessages = [...chatMessages, createTimestampedMessage({
        role: "assistant",
        content: "",
        id: assistantId,
        ...(modelPrefillsThink(requestModelAlias) ? { prefilledThink: true } : {}),
      })];

      // Sidecar IPC runs native ChatSession inference independently of the optional HTTP service.
      // Keep the direct client only as the development fallback when no service endpoint exists.
      if (chatTransport === "sidecar") {
        const authorizeFetch = async (url: string, hop: "request" | "redirect" = "request") => {
          if (requestController.signal.aborted) return false;
          if (typedFetchUrls.has(url)) return true;
          const host = hostnameOf(url);
          if (!host) return false;
          if (domainGranted(storedWebConsent, sessionWebConsent, host, originId ?? "")) return true;
          const choice = await askDomainApproval(host, url, originId ?? "", hop === "redirect");
          return choice !== null && !requestController.signal.aborted;
        };
        const authorizeSearch = async (query: string) => {
          if (requestController.signal.aborted) return false;
          const choice = await askSearchApproval(query, webTextInRequest);
          return choice !== null && !requestController.signal.aborted;
        };
        const typedHosts = new Set(
          [...typedFetchUrls].map((url) => hostnameOf(url)).filter((host): host is string => Boolean(host)),
        );
        const authorizeImage = async (url: string, hop: "request" | "redirect" = "request") => {
          const host = hostnameOf(url);
          if (hop === "request" && host && typedHosts.has(host)) return true;
          return authorizeFetch(url, hop);
        };
        const publishRequestId = (requestId: number) => {
          const stream = streamsByConversation.get(originId);
          if (stream && stream.controller === requestController) stream.requestId = requestId;
          if (threadLoadedFor === originId) activeStreamRequestId = requestId;
        };
        // Two tool rounds, then a tool-free answer. A fetch is checked against the
        // allowlist from before that round, so a URL found by a search in the same
        // response waits for the next round. Allow all URLs omits the list. The
        // helper still requires public HTTPS.
        const maxWebToolRounds = 2;
        let webToolRounds = 0;
        let contentToolAnswer = false;
        let retriedWithoutTools = false;
        let roundMaxChars = 20_000;
        let data: any;
        while (true) {
          const sendTools = offerAnotherWebToolRound({
            offerWebTools,
            webToolRounds,
            maxWebToolRounds,
            contentToolAnswer,
          });
          const roundsRemaining = sendTools ? Math.max(0, maxWebToolRounds - webToolRounds) : 0;
          const latestKeep = [...requestMessages].reverse().findIndex((message: { role?: string }) => message?.role === "user");
          const latestKeepAt = latestKeep < 0 ? 0 : requestMessages.length - 1 - latestKeep;
          const keptHead = requestMessages.slice(0, Math.min(1, latestKeepAt));
          const occupied = Math.ceil(
            estimateTokensForMessages([...keptHead, ...requestMessages.slice(latestKeepAt)]) * 1.15,
          ) + (sendTools ? webToolSchemaTokens() : 0);
          const plan = plannedWebFit({
            contextTokens: currentModelContextLength,
            maxTokens,
            roundsRemaining,
            occupiedTokens: occupied,
            schemaTokens: sendTools ? webToolSchemaTokens() : 0,
            reserveImage: Boolean(webImageUrl) && isVisionModel && !userAttachedImage,
          });
          if (sendTools && plan.toolsViable === false) {
            offerWebTools = false;
            if (webToolRounds === 0) {
              requestMessages = getMessagesForInference(
                inferenceMessages,
                true,
                chipFence.length > 0,
                false,
                { ...sendFit, roundsRemaining: 0 },
              );
            }
            continue;
          }
          roundMaxChars = plan.maxChars;
          const fitted = repackToolRequest({
            messages: requestMessages,
            budgetTokens: plan.promptTokens,
            closer: sendCloser,
            bodyChars: plan.maxChars,
          });
          if (fitted.contextFull) {
            throw new Error("This send does not fit this model's context. Shorten the latest message or choose a model that reports a larger context.");
          }
          requestMessages = fitted.messages;
          const fittedNote = contextFitSentence(fitted);
          if (fittedNote) statusMessage = fittedNote;
          if (webToolsSkippedNote) statusMessage = webToolsSkippedNote;
          const toolChoice = sendTools ? "auto" : undefined;
          try {
            data = await chatCompletionStream(
              requestModelAlias,
              requestMessages,
              (delta: string) => {
                if (requestController.signal.aborted) return;
                assistantContent += delta;
                updateAssistantMessage({ content: assistantContent });
              },
              {
                ...requestGeneration,
                tools: sendTools ? WEB_TOOL_DEFINITIONS : undefined,
                toolChoice,
              },
              publishRequestId,
            );
          } catch (error) {
            const retryWithoutTools = offerWebTools
              && webToolRounds === 0
              && !retriedWithoutTools
              && !requestController.signal.aborted
              && webToolTemplateCrash(error);
            if (!retryWithoutTools) throw error;
            retriedWithoutTools = true;
            offerWebTools = false;
            webToolsSkippedNote = WEB_TOOLS_UPSTREAM_NOTE;
            assistantContent = "";
            updateAssistantMessage({ content: "" });
            requestMessages = getMessagesForInference(
              inferenceMessages,
              true,
              chipFence.length > 0,
              false,
              { ...sendFit, roundsRemaining: 0 },
            );
            statusMessage = webToolsSkippedNote;
            continue;
          }
          if (requestController.signal.aborted) {
            if (webRoundStarted) {
              updateAssistantMessage({
                content: replyWithNote(
                  assistantContent,
                  "[Stopped after web retrieval. The partial response may already have been saved.]",
                  modelPrefillsThink(requestModelAlias),
                ),
                ...webAuditPatch(),
              });
            } else if (webSources.length > 0 || webErrors.length > 0) {
              updateAssistantMessage({
                content: replyWithNote(
                  assistantContent || assistantContentSoFar(assistantId),
                  "[Stopped after web retrieval. The partial response may already have been saved.]",
                  modelPrefillsThink(requestModelAlias),
                ),
                ...webAuditPatch(),
              });
            }
            return;
          }
          let rawCalls = data?.choices?.[0]?.message?.tool_calls;
          if ((!Array.isArray(rawCalls) || rawCalls.length === 0) && offerWebTools) {
            const lifted = contentWebToolCalls(
              data?.choices?.[0]?.message?.content,
              usedToolCallIds(requestMessages),
            );
            const message = data?.choices?.[0]?.message;
            if (lifted && message) {
              rawCalls = lifted;
              message.content = null;
              // The chat template requires a function call while tools remain offered.
              contentToolAnswer = true;
            }
          }
          const hasCalls = Array.isArray(rawCalls) && rawCalls.length > 0;
          if (!offerWebTools || !hasCalls) break;
          if (!sendTools) {
            throw new Error("The model requested another web tool round after the two-round limit.");
          }
          webToolRounds += 1;
          webRoundStarted = true;
          releaseSettledRequestId();
          assistantContent = "";
          const searching = rawCalls.some((call: any) => call?.function?.name === "web_search");
          updateAssistantMessage({
            content: searching ? "Searching the public web..." : "Consulting the public web...",
          });
          const fetchAllowlist = allUrlsGranted(sessionWebConsent, originId ?? "") ? undefined : fetchAllow;
          const executed = await executeWebToolCalls(
            rawCalls,
            executeWebTool,
            fetchAllowlist,
            requestController.signal,
            authorizeFetch,
            authorizeSearch,
            {
              closer: sendCloser,
              retrievedOn,
              alreadyIncluded: new Set(doneFetches.map((fetch) => fetch.finalUrl || fetch.url)),
              blocklist: webHostBlocklist,
              scrubCorpus: searchScrubCorpus(requestMessages),
              maxChars: roundMaxChars,
              maxCalls: plan.maxToolCalls,
              onActivity: (event) => {
                const line = event.kind === "search"
                  ? `Searching the public web: ${event.query}`
                  : `Reading ${event.host}`;
                updateAssistantMessage({ content: line });
              },
            },
          );
          if (executed.resultUrls.length > 0) {
            const resultUrls = new Set(executed.resultUrls);
            sessionWebConsent = rememberResultUrls(sessionWebConsent, originId ?? "", resultUrls);
            fetchAllow = new Set([...fetchAllow, ...resultUrls]);
          }
          webSources = [...webSources, ...executed.sources];
          webErrors = [...webErrors, ...executed.errors];
          webQueries = [...webQueries, ...executed.queries];
          if (!webImageUrl && !userAttachedImage && executed.imageUrls[0]) {
            webImageUrl = executed.imageUrls[0];
          }
          for (const message of executed.toolMessages) {
            if (typeof message.content === "string" && message.content.includes(sendCloser)) {
              webTextInRequest = true;
            }
          }
          if (executed.sources.length > 0) webTextInRequest = true;
          if (requestController.signal.aborted) {
            updateAssistantMessage({
              content: "[Stopped after web retrieval. An already-started network request may have completed.]",
              ...webAuditPatch(),
            });
            return;
          }
          const roundText = data?.choices?.[0]?.message?.content;
          requestMessages = [
            ...requestMessages,
            {
              role: "assistant",
              content: typeof roundText === "string"
                ? assistantStoredText(roundText, modelPrefillsThink(requestModelAlias))
                : (roundText ?? null),
              tool_calls: executed.toolCalls,
            },
            ...executed.toolMessages,
          ];
        }
        const endpointAcceleration = String(data?.acceleration?.active || "").trim();
        if (endpointAcceleration && requestModelAlias) {
          setModelRuntimeMeta(requestModelAlias, { lastUsedAcceleration: endpointAcceleration });
        }
        assistantContent = data?.choices?.[0]?.message?.content || assistantContent;
        releaseSettledRequestId();
        let stoppedBeforeVision = false;
        if (webImageUrl && !userAttachedImage && isVisionModel && !requestController.signal.aborted) {
          const imageHost = hostnameOf(webImageUrl) || webImageUrl;
          updateAssistantMessage({ content: `Reading an image from ${imageHost}` });
          const image = await executeWebImage(
            webImageUrl,
            executeWebTool,
            authorizeImage,
            webHostBlocklist,
            requestController.signal,
          );
          if (requestController.signal.aborted) {
            stoppedBeforeVision = true;
          } else if (!("error" in image) && image.dataBase64) {
            try {
              const bytes = Uint8Array.from(atob(image.dataBase64), (char) => char.charCodeAt(0));
              const file = new File([bytes], "page-image", { type: image.mediaType || "application/octet-stream" });
              const jpeg = await compactImageAttachment(file, { forceJpeg: true });
              if (requestController.signal.aborted) {
                stoppedBeforeVision = true;
              } else {
                let visionContent = "";
                const vision = await chatCompletionStream(
                  requestModelAlias,
                  withVisionImage(visionHistoryThroughLatestUser(requestMessages), toolContentsWithCloser(requestMessages, sendCloser), jpeg),
                  (delta: string) => {
                    if (requestController.signal.aborted) return;
                    visionContent += delta;
                    updateAssistantMessage({ content: visionContent });
                  },
                  { ...requestGeneration },
                  publishRequestId,
                );
                assistantContent = vision?.choices?.[0]?.message?.content || visionContent || assistantContent;
              }
            } catch {
              if (requestController.signal.aborted) stoppedBeforeVision = true;
              // A vision failure keeps the text answer. The fence still names the page.
            }
          }
        }
        if (stoppedBeforeVision) {
          assistantContent = replyWithNote(
            assistantContent,
            "[Stopped after web retrieval. The partial response may already have been saved.]",
            modelPrefillsThink(requestModelAlias),
          );
        }
        assistantContent = assistantStoredText(assistantContent, modelPrefillsThink(requestModelAlias));
        updateAssistantMessage({ content: assistantContent, ...webAuditPatch() });
        setTimeout(() => {
          if (messagesContainer)
            messagesContainer.scrollTop = messagesContainer.scrollHeight;
        }, 5);
      } else {
        // Fallback to direct client (dev only). This transport reads generation params from
        // client.settings, not completion args -- see the sidecar's identical pattern in
        // createSessionChatClient/createChatClient. Apply them before completion so this path
        // does not silently ignore the Playground's settings when the endpoint is unavailable.
        if (chatClient.settings) {
          chatClient.settings.temperature = temperature;
          chatClient.settings.maxTokens = maxTokens;
          chatClient.settings.topP = topP;
          chatClient.settings.topK = topK;
          // The session client never serializes frequency penalty. Clear a reused client
          // so an older nonzero value cannot linger on that object.
          chatClient.settings.frequencyPenalty = undefined;
          chatClient.settings.presencePenalty = presencePenalty === 0 ? undefined : presencePenalty;
          chatClient.settings.randomSeed = randomSeed ?? undefined;
        }
        for await (const chunk of chatClient.completeStreamingChat(requestMessages)) {
          if (requestController.signal.aborted) break;
          const delta = chunk.choices?.[0]?.delta?.content || "";
          if (delta) {
            assistantContent += delta;
            updateAssistantMessage({ content: assistantContent });
          }
        }
        assistantContent = assistantStoredText(assistantContent, modelPrefillsThink(requestModelAlias));
        updateAssistantMessage({ content: assistantContent, ...webAuditPatch() });
      }
      if (webToolsSkippedNote) statusMessage = webToolsSkippedNote;
    } catch (err: any) {
      if (!requestController.signal.aborted) {
        const failureMessage = replyWithNote(
          assistantContent || assistantContentSoFar(assistantId),
          webToolTemplateCrash(err)
            ? "This model cannot use web search yet. The upstream template fails when tools are sent, so this reply stopped."
            : `[Error: ${err?.message || err}]`,
          modelPrefillsThink(requestModelAlias),
        );
        updateAssistantMessage({
          isError: true,
          prefilledThink: false,
          content: failureMessage,
          ...webAuditPatch(),
        });
      } else if (webRoundStarted || webSources.length > 0 || webErrors.length > 0) {
        updateAssistantMessage({
          content: replyWithNote(
            assistantContent,
            "[Stopped during web retrieval. An already-started network request may have completed.]",
            modelPrefillsThink(requestModelAlias),
          ),
          ...webAuditPatch(),
        });
      }
    } finally {
      const stream = streamsByConversation.get(originId);
      if (stream && stream.controller === requestController) {
        streamsByConversation.delete(originId);
      }
      if (abortController === requestController) {
        abortController = null;
        activeStreamRequestId = null;
      }
      flushBackgroundArchiveSave();
      syncVisibleStreaming();
    }
  }

  /**
   * Model text cleaned with the same spill evidence as the screen, then Flint's own note.
   * The note is appended after that cleanup so a trailing role word cannot hide it.
   */
  function replyWithNote(modelText: string, note: string, prefilledThink: boolean): string {
    const body = assistantStoredText(modelText, prefilledThink);
    return body ? `${body}\n\n${note}` : note;
  }

  /** Current text of an in-flight assistant message, for appending an error to. */
  function assistantContentSoFar(assistantId: string): string {
    const msg = chatMessages.find((m: any) => m.id === assistantId);
    return String(msg?.content || "");
  }

  async function stopGeneration() {
    // Stop the visible conversation's stream only. A generation still running in another
    // conversation keeps going in its archive until that chat is opened and Stopped, or deleted.
    const originId = threadLoadedFor;
    const stream = originId ? streamsByConversation.get(originId) : null;
    if (!stream) return;
    const requestId = stream.requestId;
    stream.controller.abort();
    streamsByConversation.delete(originId);
    if (abortController === stream.controller) {
      abortController = null;
      activeStreamRequestId = null;
    }
    syncVisibleStreaming();
    if (requestId != null) {
      // Provable only before the request is written. After that the sidecar is asked to stop,
      // which streaming honours at the next chunk and a non-streamed completion cannot honour
      // at all — so the claim below is about what Flint shows, not about the model.
      const abandoned = cancelBeforeDispatch(requestId);
      if (abandoned) {
        statusMessage = "Generation cancelled before it started";
        return;
      }
      try {
        await cancelChatRequest(requestId);
      } catch (e: any) {
        statusMessage = `Stop warning: ${e?.message || e}`;
        return;
      }
      statusMessage = "Stopped. A response already under way may still finish in the background.";
      return;
    }
    statusMessage = "Generation stopped by user";
  }


  /**
   * Builds the messages array to send to the model.
   *
   * Key design decisions for local inference:
   * - We NEVER mutate the full `chatMessages` (user can always see full history).
   * - We apply a sliding window based on `contextTurns` to keep token usage reasonable.
   * - We normalize to strict user/assistant alternation for model compatibility.
   * - This directly affects latency + energy use, even on powerful local hardware.
   */
  function getMessagesForInference(
    sourceMessages: any[] = chatMessages,
    rejectInvalidTextAttachments = false,
    includeUntrustedWebContent = false,
    includeWebToolInstruction = false,
    fit?: { closer?: string; roundsRemaining?: number; reserveImage?: boolean },
  ): any[] {
    // Remove any trailing empty assistant placeholder (from streaming setup)
    let history = [...sourceMessages];
    if (history.length > 0) {
      if (isEmptyAssistantPlaceholder(history[history.length - 1])) {
        history = history.slice(0, -1);
      }
    }

    // Filter out condensed raw messages (keep summaries and pinned and recent)
    // This keeps the inference payload small while full thread stays readable.
    const effectiveHistory = history.filter((m: any) => {
      if (m.condensed && !m.isSummary && !m.pinned) return false;
      if (m.isError) return false;
      return true;
    });

    // === Step 5: Respect pinned messages ===
    const maxRecent = Math.max(2, contextTurns * 2);
    let combined = selectPinnedAndRecentMessages(effectiveHistory, maxRecent);

    // Latest user turn drives optional Flint fact-sheet expansion (token-efficient).
    let latestUserText = "";
    for (let i = combined.length - 1; i >= 0; i--) {
      if (combined[i]?.role === "user") {
        latestUserText = contentToPlainText(combined[i].content);
        break;
      }
    }
    const baseSystem = buildFlintAwareSystemPrompt(
      systemPrompt,
      latestUserText,
      { webToolsEnabled: includeWebToolInstruction },
    );
    let effectiveSystem = includeWebToolInstruction
      ? webToolSystemInstruction(baseSystem, fit?.closer)
      : includeUntrustedWebContent
        ? webContentSystemInstruction(baseSystem, fit?.closer)
        : baseSystem;
    const sourceBullets = webSourceIndex(effectiveHistory);
    if (sourceBullets) {
      effectiveSystem = `${effectiveSystem}\n\n${WEB_SOURCE_INDEX_NOTE}`;
      const closer = fit?.closer;
      if (closer) {
        combined = prependTextToLatestUser(combined, fenceWebSourceIndex(sourceBullets, closer));
        if (!effectiveSystem.includes(webCloserInstruction(closer))) {
          effectiveSystem = `${effectiveSystem}\n\n${webCloserInstruction(closer)}`;
        }
      }
    }
    if (fit) {
      const latestKept = [...combined].reverse().find((message) => message?.role === "user");
      const occupied = Math.ceil(
        (estimateTokens(effectiveSystem) + estimateTokensForMessages(latestKept ? [latestKept] : [])) * 1.15,
      ) + (includeWebToolInstruction ? webToolSchemaTokens() : 0);
      const plan = plannedWebFit({
        contextTokens: currentModelContextLength,
        maxTokens,
        roundsRemaining: fit.roundsRemaining ?? 0,
        occupiedTokens: occupied,
        schemaTokens: includeWebToolInstruction ? webToolSchemaTokens() : 0,
        reserveImage: fit.reserveImage,
      });
      const packed = packContextMessages({
        messages: combined,
        systemPrompt: effectiveSystem,
        budgetTokens: plan.promptTokens,
        closer: fit.closer,
        bodyChars: plan.maxChars,
      });
      lastContextFit = { ...packed, toolsViable: plan.toolsViable };
      if (packed.contextFull) {
        throw new Error("This send does not fit this model's context. Shorten the latest message or choose a model that reports a larger context.");
      }
      combined = packed.messages;
    } else {
      lastContextFit = null;
    }

    return normalizeForAlternatingChat(
      combined.map((m: any) => ({
        role: m.role,
        // Role words left behind by a chat template must not be replayed as the model's reply.
        content: m.role === "assistant" && typeof m.content === "string"
          ? assistantStoredText(m.content, m.prefilledThink === true)
          : m.content,
      })),
      {
        systemInstruction: effectiveSystem,
        rejectInvalidTextAttachments,
        rejectInvalidImageAttachments: rejectInvalidTextAttachments,
      },
    );
  }

  /**
   * === Step 2: Auto / Manual Summarization ===
   * Non-destructive version: keeps the full thread for reading.
   * Marks older messages as `condensed` and inserts a summary message.
   * Full history remains accessible via the "Full thread" toggle.
   */
  async function compactConversationWithSummary(turnsToKeep = 6) {
    if (isSummarizing) {
      statusMessage = "A summarization is already in progress.";
      return;
    }
    if (benchmarkRunInFlight) {
      statusMessage = "Summarization is disabled while a benchmark run is active — it would contend for inference.";
      return;
    }
    if (chatMessages.length < turnsToKeep * 2 + 4) {
      statusMessage = "Not enough history to summarize yet.";
      return;
    }
    if (!state.endpoint && !chatClient) {
      statusMessage = "Need a loaded model + service to summarize.";
      return;
    }

    const splitIndex = chatMessages.length - turnsToKeep * 2;
    const oldMessages = chatMessages.slice(0, splitIndex);
    // Identity anchor: after the await the thread may have grown, so a stored index would
    // splice at the wrong place and drop whatever arrived in the meantime.
    const boundaryMessage = oldMessages[oldMessages.length - 1];
    const epoch = chatThreadEpoch;

    const summaryPrompt = `You are a precise conversation summarizer.
Summarize the following conversation history concisely in 4-8 sentences.
Focus on: key facts the user shared, important decisions, open questions, user goals/preferences, and any code or specific details worth remembering.
Output only the summary text, no preamble.`;

    // `textOnly`: the output here is a text summary, so an image contributes nothing while
    // costing a base64 payload — and the SDK fallback below rejects non-string content outright,
    // so a thread containing images would otherwise fail and silently degrade to condense.
    const summaryMessages = normalizeForAlternatingChat(
      oldMessages.map((m: any) => ({
        role: m.role,
        content: m.role === "assistant" && typeof m.content === "string"
          ? assistantStoredText(m.content, m.prefilledThink === true)
          : m.content,
      })),
      { systemInstruction: summaryPrompt, textOnly: true },
    );

    statusMessage = "Summarizing older context...";
    let summary = "";

    isSummarizing = true;
    try {
      const endpoint = state.endpoint;
      if (endpoint) {
        const data = await chatCompletion(selectedModelAlias, summaryMessages, {
          maxTokens: 600,
          temperature: 0.3,
          preferredEp: selectedAccelerationPreference === "auto" ? undefined : selectedAccelerationPreference,
        });
        summary = data.choices?.[0]?.message?.content || "";
      } else if (chatClient) {
        // Fallback non-stream (best effort)
        try {
          const result: any = await (chatClient as any).completeChat?.(summaryMessages) || {};
          summary = result.choices?.[0]?.message?.content || "";
        } catch (e: any) {
          // Swallowed deliberately — the caller falls back to condense — but not silently, or a
          // persistently failing summarizer looks like a model that simply never summarizes.
          console.warn("Summarization via SDK client failed:", e);
        }
      }
    } catch (e: any) {
      isSummarizing = false;
      if (chatThreadEpoch !== epoch) return;
      statusMessage = `Summarization failed: ${e?.message || e}. Using condense instead.`;
      // Non-destructive fallback
      oldMessages.forEach((m: any) => { if (!m.pinned && !m.isSummary) m.condensed = true; });
      chatMessages = [...chatMessages];
      return;
    }
    isSummarizing = false;
    summary = assistantStoredText(summary, modelPrefillsThink(selectedModelAlias));

    // The thread was replaced while the summary was being generated — it belongs nowhere now.
    if (chatThreadEpoch !== epoch) return;

    if (!summary.trim()) {
      statusMessage = "Summary was empty. Condensed instead.";
      oldMessages.forEach((m: any) => { if (!m.pinned && !m.isSummary) m.condensed = true; });
      chatMessages = [...chatMessages];
      return;
    }

    // Locate the boundary in the *live* thread rather than trusting the pre-await index, so
    // turns added while the summary was generating are preserved.
    const insertAt = boundaryMessage ? chatMessages.indexOf(boundaryMessage) + 1 : 0;
    if (insertAt <= 0) {
      statusMessage = "Summary discarded — the conversation changed while it was generating.";
      return;
    }

    const summaryMessage = createTimestampedMessage({
      role: "assistant",
      content: `[Previous conversation summary — ${oldMessages.length} earlier messages]:\n${summary.trim()}`,
      isSummary: true,
    });

    // Mark old non-pinned non-summary messages as condensed (they stay in the array for full thread)
    oldMessages.forEach((m: any) => {
      if (!m.pinned && !m.isSummary) m.condensed = true;
    });

    chatMessages = [
      ...chatMessages.slice(0, insertAt),
      summaryMessage,
      ...chatMessages.slice(insertAt),
    ];
    statusMessage = "Conversation compacted with summary. Full thread still available via toggle.";
  }

  /** Adds images to the composer; returns what could not be attached, for the caller to report. */
  async function addImageFiles(
    files: File[],
    ownerConversation = threadLoadedFor,
    ownerEpoch = imageAttachmentEpoch,
    ownerClearEpoch = imageClearEpoch,
  ): Promise<string[]> {
    const problems: string[] = [];
    const failed = new Set<File>();
    // Room is rechecked before each file, so a failed image leaves its slot to the next one.
    let overflow = 0;
    const skippedForRoom = await prepareImageBatch(
      files,
      () => preparedImageStillOwned(
        ownerConversation,
        threadLoadedFor,
        ownerEpoch,
        imageAttachmentEpoch,
        isVisionModel,
      ),
      compactImageAttachment,
      (dataUrl) => {
        if (attachedImages.length < MAX_ATTACHED_IMAGES) {
          attachedImages = [...attachedImages, dataUrl];
        } else {
          overflow += 1;
        }
      },
      (file, error) => {
        failed.add(file);
        problems.push((error as Error)?.message || `Image ${file.name} could not be prepared.`);
      },
      () => {
        imageProcessingCount += 1;
      },
      () => {
        imageProcessingCount = settlePreparationCount(
          imageProcessingCount,
          preparationScopeIsCurrent(
          ownerConversation,
          threadLoadedFor,
          ownerEpoch,
          imageAttachmentEpoch,
          ),
        );
      },
      () => attachedImages.length < MAX_ATTACHED_IMAGES,
    );
    // Added after the await: `overflow += await …` would read overflow first and lose late
    // overflows counted by onPrepared meanwhile.
    overflow += skippedForRoom;
    // A capability change retires the preparation without clearing the composer (the clear
    // epoch is unchanged): the images already attached were cleared and the rest discarded, so
    // name them all, whether or not vision has since been restored. Files that had already
    // failed keep their own error; a model change would not have fixed them.
    if (
      threadLoadedFor === ownerConversation
      && imageClearEpoch === ownerClearEpoch
      && imageAttachmentEpoch !== ownerEpoch
    ) {
      const lost = files.filter((file) => !failed.has(file));
      if (lost.length === 0) return problems;
      return [
        ...problems,
        isVisionModel
          ? rejectedAttachmentNotice({ needsVision: [], unsupported: [], modelChanged: lost })
          : rejectedAttachmentNotice({ needsVision: lost, unsupported: [] }),
      ];
    }
    if (overflow > 0) {
      problems.push(
        `${overflow} image${overflow === 1 ? " was" : "s were"} not attached: up to ${MAX_ATTACHED_IMAGES} images per message.`,
      );
    }
    return problems;
  }

  function attachImage() {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true; // support multi-image
    input.onchange = (e: any) => {
      const files: FileList = e.target.files;
      if (!files) return;
      void admitAttachmentFiles(Array.from(files));
    };
    input.click();
  }

  function removeImage(index: number) {
    attachedImages = attachedImages.filter((_, i) => i !== index);
    attachmentNotice = "";
  }

  function clearImages() {
    imageAttachmentEpoch += 1;
    imageClearEpoch += 1;
    attachmentNoticeEpoch += 1;
    imageProcessingCount = 0;
    attachedImages = [];
    attachmentNotice = "";
  }

  function clearTextAttachments() {
    textAttachmentEpoch += 1;
    attachmentNoticeEpoch += 1;
    textAttachmentProcessingCount = 0;
    attachedTextFiles = [];
    attachmentNotice = "";
  }

  function clearComposerAttachments() {
    attachmentClassifications = resetScopedPreparations(attachmentClassifications);
    clearImages();
    clearTextAttachments();
  }

  /** Adds text files to the composer; returns what could not be attached, for the caller to report. */
  async function addTextFiles(
    files: File[],
    ownerConversation = threadLoadedFor,
    ownerEpoch = textAttachmentEpoch,
  ): Promise<string[]> {
    const problems: string[] = [];
    if (!preparationScopeIsCurrent(ownerConversation, threadLoadedFor, ownerEpoch, textAttachmentEpoch)) {
      return problems;
    }
    textAttachmentProcessingCount += 1;
    try {
      const remaining = Math.max(0, MAX_ATTACHED_TEXT_FILES - attachedTextFiles.length);
      const batch = await prepareTextAttachmentBatch(files, remaining, {
        canAccept: (prepared, candidate) =>
          mergePreparedTextAttachments(attachedTextFiles, [...prepared, candidate]).added.length
            === prepared.length + 1,
      });
      if (threadLoadedFor !== ownerConversation || textAttachmentEpoch !== ownerEpoch) return [];
      problems.push(...batch.errors);
      if (threadLoadedFor !== ownerConversation || textAttachmentEpoch !== ownerEpoch) return [];
      const merged = mergePreparedTextAttachments(attachedTextFiles, batch.prepared);
      attachedTextFiles = merged.attachments;
      const rejectedCount = merged.rejectedCount + batch.rejectedCount + batch.overflow;
      if (rejectedCount > 0) {
        problems.push(
          `${rejectedCount} file${rejectedCount === 1 ? " was" : "s were"} not attached because the count or 256 KB total limit was reached.`,
        );
      }
      return problems;
    } finally {
      textAttachmentProcessingCount = settlePreparationCount(
        textAttachmentProcessingCount,
        preparationScopeIsCurrent(
          ownerConversation,
          threadLoadedFor,
          ownerEpoch,
          textAttachmentEpoch,
        ),
      );
    }
  }

  // Unfiltered on purpose: `accept` cannot express exact names (Dockerfile, Makefile), and it is
  // only a hint anyway. Picked files take the same byte-based admission as dropped and pasted
  // ones, which names anything it refuses.
  async function onTextFilesSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = "";
    await admitAttachmentFiles(files);
  }

  function removeTextAttachment(index: number) {
    attachedTextFiles = attachedTextFiles.filter((_, current) => current !== index);
    attachmentNotice = "";
  }

  // URL fetch helpers
  let urlFetchAttemptSeq = 0;

  async function queueUrlFetch(url: string) {
    if (!isFetchableUrl(url, webHostBlocklist)) {
      const host = hostnameOf(url);
      statusMessage = host && hostBlocked(host, webHostBlocklist)
        ? "This host is blocked on this device."
        : `Not a fetchable URL: ${url}`;
      return;
    }
    if (pendingUrlFetches.some(f => f.url === url)) return;
    const activeCount = pendingUrlFetches.filter(f => !f.error?.includes('dismissed')).length;
    if (activeCount >= MAX_URL_CONTEXTS) {
      statusMessage = `Attach at most ${MAX_URL_CONTEXTS} web pages to one message.`;
      return;
    }
    urlFetchAttemptSeq += 1;
    pendingUrlFetches = [...pendingUrlFetches, { url, status: 'pending', attempt: urlFetchAttemptSeq }];
  }

  /** Hide a detected URL without fetching it. Dismissals are chips too, so they need an attempt id. */
  function dismissDetectedUrl(url: string) {
    urlFetchAttemptSeq += 1;
    pendingUrlFetches = [
      ...pendingUrlFetches,
      { url, attempt: urlFetchAttemptSeq, status: 'error', error: 'dismissed' },
    ];
  }

  // Concurrent fetches share the spinner; a plain boolean would be cleared by whichever
  // request finished first while the others were still running.
  let inFlightUrlFetches = 0;

  /**
   * Patch a chip by attempt id. Matching on the URL alone is not enough: the user can remove a
   * chip mid-fetch and re-queue the same URL, and the old response would then patch — or
   * resurrect — that newer chip.
   */
  function patchUrlFetch(attempt: number, patch: Record<string, any>) {
    const i = pendingUrlFetches.findIndex(f => f.attempt === attempt);
    if (i < 0) return; // removed, or retired by send — drop the late result
    pendingUrlFetches[i] = { ...pendingUrlFetches[i], ...patch };
    pendingUrlFetches = [...pendingUrlFetches];
  }

  async function executeFetch(url: string) {
    const chip = pendingUrlFetches.find(f => f.url === url);
    if (!chip) return;
    const attempt = chip.attempt;
    patchUrlFetch(attempt, { status: 'fetching' });
    inFlightUrlFetches += 1;
    isFetchingUrl = true;
    try {
      let pending = url;
      for (let hop = 0; hop <= MAX_CROSS_ORIGIN_REDIRECTS; hop += 1) {
        // Read the blocklist on this hop. A host blocked after the chip was queued is refused.
        const decision = decideChipFetchHop(pending, webHostBlocklist, hop);
        if (!decision.ok) {
          patchUrlFetch(attempt, { status: 'error', error: decision.error });
          return;
        }
        const result = await fetchUrl(pending, MAX_URL_CONTEXT_CHARS);
        if (result?.operation === 'redirect') {
          if (hop === MAX_CROSS_ORIGIN_REDIRECTS) {
            patchUrlFetch(attempt, { status: 'error', error: 'Too many redirects' });
            return;
          }
          const next = canonicalFetchUrl(result.url);
          if (!next) {
            patchUrlFetch(attempt, {
              status: 'error',
              error: 'Public web fetch returned an unexpected result',
            });
            return;
          }
          pending = next;
          continue;
        }
        patchUrlFetch(attempt, {
          status: 'done',
          finalUrl: result.url,
          title: result.title,
          text: result.text,
          truncated: result.truncated,
          imageUrl: Array.isArray(result.imageUrls) ? result.imageUrls[0] : undefined,
          error: undefined,
        });
        return;
      }
      patchUrlFetch(attempt, { status: 'error', error: 'Too many redirects' });
    } catch (e: any) {
      patchUrlFetch(attempt, { status: 'error', error: e?.message || String(e) });
    } finally {
      inFlightUrlFetches = Math.max(0, inFlightUrlFetches - 1);
      isFetchingUrl = inFlightUrlFetches > 0;
    }
  }

  function removeUrlFetch(url: string) {
    pendingUrlFetches = pendingUrlFetches.filter(f => f.url !== url);
  }

  function clearUrlFetches() {
    pendingUrlFetches = [];
  }

  // One admission path for picker, drop, and paste. Classification reads each file's leading
  // bytes, so ownership is captured before that await: a conversation switch during it must
  // not attach the files to the conversation that was switched to.
  async function admitAttachmentFiles(files: File[]) {
    const conversation = threadLoadedFor;
    const imageClear = imageClearEpoch;
    const textEpoch = textAttachmentEpoch;
    const noticeEpoch = attachmentNoticeEpoch;
    // A notice describes the admissions since the composer was last idle; concurrent
    // admissions append to it instead of overwriting one another.
    if (attachmentAdmissionsInFlight === 0) attachmentNotice = "";
    attachmentAdmissionsInFlight += 1;
    try {
      // Capability is applied after the heads are read: the model may change meanwhile, and a
      // raster must then be refused by name rather than dropped or wrongly refused.
      const classification = beginScopedPreparation(attachmentClassifications);
      attachmentClassifications = classification.next;
      let classified;
      try {
        classified = await partitionAttachmentFiles(files, isVisionModel);
      } finally {
        attachmentClassifications = settleScopedPreparation(
          attachmentClassifications,
          classification.generation,
        );
      }
      const partitioned = withVisionCapability(classified, isVisionModel);
      if (threadLoadedFor !== conversation) return;
      const { images, texts } = partitioned;
      // Each batch runs only if its own attachments were not cleared meanwhile; a stale batch
      // must not touch the current counters or error state. Image preparation is owned from
      // here, so it takes the current epoch rather than one a capability change has retired.
      const [imageProblems, textProblems] = await Promise.all([
        images.length > 0 && imageClearEpoch === imageClear
          ? addImageFiles(images, conversation, imageAttachmentEpoch, imageClear)
          : [],
        texts.length > 0 && textAttachmentEpoch === textEpoch
          ? addTextFiles(texts, conversation, textEpoch)
          : [],
      ]);
      if (threadLoadedFor !== conversation || attachmentNoticeEpoch !== noticeEpoch) return;
      const notice = [rejectedAttachmentNotice(partitioned), ...imageProblems, ...textProblems]
        .filter(Boolean)
        .join(" ");
      if (notice) attachmentNotice = attachmentNotice ? `${attachmentNotice} ${notice}` : notice;
    } finally {
      attachmentAdmissionsInFlight -= 1;
    }
  }

  // Drag & drop support for local attachments.
  function handleDragOver(e: DragEvent) {
    const files = Array.from(e.dataTransfer?.items || []);
    if (!isVisionModel && !files.some((item) => item.kind === "file")) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'copy';
  }
  function handleDrop(e: DragEvent) {
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length === 0) return;
    e.preventDefault();
    void admitAttachmentFiles(files);
  }

  // Pasted files take the same byte-based admission as dropped ones.
  function handlePaste(e: ClipboardEvent) {
    const files = clipboardAttachmentFiles(e.clipboardData?.items || []);
    if (files.length === 0) return;
    e.preventDefault();
    void admitAttachmentFiles(files);
  }

  // Audio functions
  async function toggleRecording() {
    if (isRecording) {
      // Stop
      if (mediaRecorder) {
        mediaRecorder.stop();
      }
      isRecording = false;
      statusMessage = "Recording stopped";
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
        });
        mediaRecorder = new MediaRecorder(stream);
        audioChunks = [];

        mediaRecorder.ondataavailable = (event) => {
          if (event.data.size > 0) audioChunks.push(event.data);
        };

        mediaRecorder.onstop = () => {
          audioBlob = new Blob(audioChunks, { type: "audio/webm" });
          // Stop tracks
          stream.getTracks().forEach((track) => track.stop());
          statusMessage = "Recording saved. Ready to transcribe.";
        };

        // Use timeslice so we get regular chunks even for long recordings.
        // The final Blob from all chunks will contain the full audio.
        mediaRecorder.start(1000);
        isRecording = true;
        audioBlob = null;
        statusMessage = "Recording...";
      } catch (err) {
        statusMessage = `Mic error: ${err}`;
      }
    }
  }

  async function toggleDictation() {
    if (isDictating) {
      if (dictationMediaRecorder && dictationMediaRecorder.state !== 'inactive') {
        dictationMediaRecorder.stop();
      }
      return;
    }

    if (benchmarkRunInFlight) {
      statusMessage = "Dictation is disabled while a benchmark run is active — it would contend for inference.";
      return;
    }

    const sttAlias = effectiveSTTModelAlias || 'whisper-tiny';

    // Identify this recording *before* the first await. `getUserMedia` and transcription both
    // outlive the recorder, so two starts can be pending at once and a finalizer or rolling
    // pass from an earlier session must never write into a later one — they all share
    // dictationInterim / dictationChunks / dictationStream. The chat epoch is captured here so
    // the transcript belongs to the conversation the user was dictating *into*.
    dictationSession += 1;
    const session = dictationSession;
    const startEpoch = chatThreadEpoch;
    const isCurrent = () => session === dictationSession;

    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isCurrent()) {
        // A newer start superseded us while the permission prompt was open.
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const recorder = new MediaRecorder(stream);
      dictationStream = stream;
      dictationMediaRecorder = recorder;
      dictationChunks = [];
      dictationInterim = '';
      rollingOwner = 0;

      recorder.ondataavailable = (event) => {
        if (!isCurrent()) return;
        if (event.data.size > 0) {
          dictationChunks = [...dictationChunks, event.data];
          if (rollingOwner === 0) triggerRollingTranscription(sttAlias, session);
        }
      };

      recorder.onstop = async () => {
        // Stop the stream this session captured, never the global one — that may belong to a
        // newer session by now.
        stream?.getTracks().forEach((t) => t.stop());
        if (!isCurrent()) return;

        isDictating = false;
        const chunks = dictationChunks;
        dictationChunks = [];
        if (chunks.length === 0) {
          dictationInterim = '';
          return;
        }
        if (benchmarkRunInFlight) {
          statusMessage = 'Dictation discarded — a benchmark run started while recording.';
          dictationInterim = '';
          return;
        }
        try {
          dictationTranscribingCount++;
          const fullBlob = new Blob(chunks, { type: 'audio/webm' });
          const wavBlob = await convertAudioBlobToWav(fullBlob);
          const res = await transcribeAudio(wavBlob, sttAlias, transcriptionLanguage, 'dictation.wav', { temperature: 0 });
          const text = getTranscriptTextFromResult(res);
          if (!text) {
            // nothing to place
          } else if (!isCurrent()) {
            statusMessage = 'Dictation discarded — a newer recording started while it was transcribing.';
          } else if (chatThreadEpoch !== startEpoch) {
            statusMessage = 'Dictation discarded — the chat changed while it was transcribing.';
          } else {
            chatInput = chatInput ? `${chatInput} ${text}` : text;
          }
        } catch (err) {
          if (isCurrent()) statusMessage = `Dictation failed: ${err}`;
        } finally {
          dictationTranscribingCount--;
          if (isCurrent()) dictationInterim = '';
        }
      };

      recorder.start(2000);
      isDictating = true;
    } catch (err) {
      stream?.getTracks().forEach((t) => t.stop());
      if (!isCurrent()) return; // a newer session owns the shared state now
      dictationStream = null;
      dictationMediaRecorder = null;
      dictationChunks = [];
      dictationInterim = '';
      isDictating = false;
      statusMessage = `Dictation mic error: ${err}`;
    }
  }

  async function triggerRollingTranscription(sttAlias: string, session: number) {
    if (session !== dictationSession) return;
    if (rollingOwner !== 0 || dictationChunks.length === 0) return;
    if (benchmarkRunInFlight) return;
    rollingOwner = session;
    dictationTranscribingCount++;
    const snapshotLen = dictationChunks.length;
    try {
      const windowChunks = dictationChunks.length <= 2
        ? dictationChunks
        : [dictationChunks[0], ...dictationChunks.slice(-2)]; // retain WebM initialization
      const blob = new Blob(windowChunks, { type: 'audio/webm' });
      const wavBlob = await convertAudioBlobToWav(blob);
      const res = await transcribeAudio(wavBlob, sttAlias, transcriptionLanguage, 'dictation-interim.wav', { temperature: 0 });
      const text = getTranscriptTextFromResult(res);
      if (text && isDictating && session === dictationSession) dictationInterim = text;
    } catch (error) {
      if (session === dictationSession && isDictating) {
        statusMessage = `Live dictation preview unavailable: ${error}`;
      }
    } finally {
      dictationTranscribingCount--;
      // Release only our own lock: a stale pass must not unlock the current session.
      if (rollingOwner === session) rollingOwner = 0;
      if (isDictating && session === dictationSession && dictationChunks.length > snapshotLen) {
        triggerRollingTranscription(sttAlias, session);
      }
    }
  }

  async function uploadAudioFile() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "audio/*,.wav,.mp3,.webm,.m4a";
    input.onchange = async (e: any) => {
      const file = e.target.files?.[0];
      if (file) {
        audioBlob = file;
        statusMessage = `File selected: ${file.name}`;
      }
    };
    input.click();
  }

  // Convert any audio Blob the browser can decode into 16 kHz mono 16-bit WAV.
  // The ONNX Runtime GenAI decoder used by many Foundry Local Whisper models
  // is strict and commonly fails with "Cannot detect audio stream format"
  // on WebM/Opus, MP3, etc.
  //
  // A canonical WAV file needs no real codec — it is raw PCM in a RIFF container — so we parse
  // it ourselves first. Some WebView2/Chromium builds reject WAV bytes that other players (and
  // even a differently-versioned browser on the same machine) decode without complaint; our own
  // parser sidesteps that instead of surfacing the browser's opaque "Unable to decode audio
  // data" for a file that is not actually malformed. `decodeAudioData` remains the path for
  // every other container (WebM/Opus, MP3, ...), which we cannot parse ourselves.
  async function getMono16kBuffer(blob: Blob): Promise<AudioBuffer> {
    const AudioContextClass = (window.AudioContext || (window as any).webkitAudioContext);
    const audioCtx = new AudioContextClass();
    try {
      const arrayBuffer = await blob.arrayBuffer();
      const format = sniffAudioFormat(new Uint8Array(arrayBuffer));
      let decoded: AudioBuffer;

      if (format === 'wav') {
        try {
          const pcm = await decodeWavPcmYielding(arrayBuffer);
          decoded = audioCtx.createBuffer(pcm.channelData.length, pcm.channelData[0].length, pcm.sampleRate);
          pcm.channelData.forEach((channel, i) => decoded.copyToChannel(channel, i));
        } catch (parseError) {
          // A WAV-sniffed file our own parser could not read (unsupported sample format, or
          // genuinely corrupt) — fall back to the browser decoder rather than failing outright.
          decoded = await audioCtx.decodeAudioData(arrayBuffer);
        }
      } else {
        try {
          decoded = await audioCtx.decodeAudioData(arrayBuffer);
        } catch (decodeError) {
          const label = format === 'unknown' || format === 'empty' ? 'this audio file' : `${format.toUpperCase()} audio`;
          throw new Error(
            `Unable to decode ${label}: the browser's audio decoder rejected it. ` +
              'Convert it to 16-bit PCM WAV (e.g. `ffmpeg -i input.mp3 -acodec pcm_s16le output.wav`) and try again.',
          );
        }
      }

      const targetRate = 16000;
      const targetLength = Math.max(1, Math.ceil(decoded.duration * targetRate));
      const offlineCtx = new OfflineAudioContext(1, targetLength, targetRate);

      const source = offlineCtx.createBufferSource();
      source.buffer = decoded;
      source.connect(offlineCtx.destination);
      source.start(0);

      return await offlineCtx.startRendering();
    } finally {
      try {
        await audioCtx.close();
      } catch (closeError) {
        console.warn("Failed to close AudioContext after audio normalization decode", closeError);
      }
    }
  }

  async function convertAudioBlobToWav(blob: Blob): Promise<Blob> {
    const rendered = await getMono16kBuffer(blob);
    const wavBuffer = await audioBufferToWav(rendered);
    return new Blob([wavBuffer], { type: "audio/wav" });
  }

  async function audioBufferToWav(buffer: AudioBuffer): Promise<ArrayBuffer> {
    const numChannels = buffer.numberOfChannels;
    const sampleRate = buffer.sampleRate;
    const bitDepth = 16;
    const bytesPerSample = bitDepth / 8;
    const blockAlign = numChannels * bytesPerSample;
    const dataLength = buffer.length * blockAlign;
    const bufferLength = 44 + dataLength;
    const arrayBuffer = new ArrayBuffer(bufferLength);
    const view = new DataView(arrayBuffer);

    writeString(view, 0, "RIFF");
    view.setUint32(4, 36 + dataLength, true);
    writeString(view, 8, "WAVE");
    writeString(view, 12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, bitDepth, true);
    writeString(view, 36, "data");
    view.setUint32(40, dataLength, true);

    const channels: Float32Array[] = [];
    for (let ch = 0; ch < numChannels; ch++) {
      channels.push(buffer.getChannelData(ch));
    }
    let offset = 44;
    const framesPerYield = 32768;
    for (let i = 0; i < buffer.length; i++) {
      if (i > 0 && i % framesPerYield === 0) await yieldToMainThread();
      for (let ch = 0; ch < numChannels; ch++) {
        const sample = Math.max(-1, Math.min(1, channels[ch][i]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }
    return arrayBuffer;
  }

  function writeString(view: DataView, offset: number, str: string) {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  }

  /**
   * Chunk long audio into ~28s segments (with overlap) and transcribe each.
   * This is required because many local Whisper implementations (including the
   * ONNX/GenAI backend used here) only reliably process a limited prefix
   * when given very long single files.
   */
  function normalizeTranscriptText(value: string): string {
    return value.replace(/\s+/g, " ").trim();
  }

  function getTranscriptTextFromResult(result: any): string {
    if (typeof result?.text === "string" && result.text.trim()) {
      return normalizeTranscriptText(result.text);
    }
    if (Array.isArray(result?.segments)) {
      return normalizeTranscriptText(
        result.segments.map((s: any) => s?.text || s?.transcript || "").join(" ")
      );
    }
    return "";
  }

  async function transcribeLongAudio(
    audioBlob: Blob,
    model: string,
    language = 'auto',
    fileNameBase = 'audio',
    onProgress?: (current: number, total: number) => void,
    options?: { temperature?: number; preferredEp?: string }
  ): Promise<any> {
    const mono = await getMono16kBuffer(audioBlob);
    const sr = 16000;
    const total = mono.length;
    const plan = await planSegmentationAsync(mono.getChannelData(0), sr);
    const windows = plan.windows;
    const totalChunks = windows.length;
    const processed = await processTranscriptionWindows(windows, async (windowPlan, idx) => {
      const sampleRange = transcriptionWindowSampleRange(windowPlan, sr, total);
      if (!sampleRange) {
        return { status: 'unprocessed' as const };
      }
      const { startSample, length: len } = sampleRange;

      const data = new Float32Array(len);
      mono.copyFromChannel(data, 0, startSample);

      // Small temp context just to build AudioBuffer for the chunk WAV
      const tmpCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const chunkBuf = tmpCtx.createBuffer(1, len, sr);
      chunkBuf.copyToChannel(data, 0);
      try { tmpCtx.close?.(); } catch {}

      const wavBlob = new Blob([await audioBufferToWav(chunkBuf)], { type: 'audio/wav' });

      if (benchmarkRunInFlight) {
        return { status: 'interrupted' as const };
      }

      try {
        const res = await transcribeAudio(wavBlob, model, language, `${fileNameBase}_part${idx}.wav`, options);
        const t = getTranscriptTextFromResult(res);
        return { status: 'success' as const, text: t };
      } catch (e) {
        // Counted, not just logged. A swallowed segment leaves a silent hole in the transcript,
        // and reporting the result as complete would assert something this loop cannot know.
        console.warn('Chunk transcription failed', e);
        return { status: 'failed' as const, uncertain: isUncertainOutcome(e) };
      }
    }, {
      shouldInterrupt: () => benchmarkRunInFlight,
      onProgress: ({ current, total }) => onProgress?.(current, total),
    });
    return {
      ...assembleLongAudioTranscript(processed.outcomes),
      totalChunks,
      timingStrategy: plan.timingStrategy,
      interruptionReason: processed.interrupted ? 'a benchmark run became active' : undefined,
    };
  }

  async function getAudioDuration(blob: Blob): Promise<number> {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioContextClass) {
      return 0;
    }

    const ctx = new AudioContextClass();
    try {
      const buf = await blob.arrayBuffer();
      // Prefer our own WAV parser: it does not depend on the browser decoder, which some
      // WebView2/Chromium builds reject WAV bytes for that other players decode fine.
      if (sniffAudioFormat(new Uint8Array(buf)) === 'wav') {
        try {
          return getWavDurationSeconds(buf);
        } catch {
          // Fall through to the browser decoder below.
        }
      }
      const decoded = await ctx.decodeAudioData(buf);
      return decoded.duration;
    } catch (error) {
      console.warn("Failed to determine audio duration", error);
      return 0;
    } finally {
      try {
        await ctx.close();
      } catch (closeError) {
        console.warn("Failed to close AudioContext after duration decode", closeError);
      }
    }
  }

  async function doTranscribe() {
    const sttAlias = effectiveSTTModelAlias || "whisper-tiny";

    if (!audioBlob) {
      statusMessage = "Record or upload audio first.";
      return;
    }

    if (benchmarkRunInFlight) {
      statusMessage = "Transcription is disabled while a benchmark run is active — it would contend for inference.";
      return;
    }

    isTranscribing = true;
    transcription = "";
    transcriptionSegments = [];
    transcriptionGaps = [];
    emptyRecognitionRanges = [];
    overlapOnlyRanges = [];
    statusMessage = `Transcribing with ${sttAlias} via sidecar...`;

    try {
      // Ensure the local service is running with an STT-capable model. Deliberately NOT
      // startSvc: a restart would evict the user's chat models mid-session.
      await ensureServiceRunning(
        sttAlias,
        selectedAccelerationPreference === "auto" ? undefined : selectedAccelerationPreference,
        { convenience: true },
      );

      const dur = await getAudioDuration(audioBlob);
      statusMessage = dur > 90
        ? "Normalizing long audio (chunking for full transcription)..."
        : "Normalizing audio to WAV...";

      // The ONNX Runtime GenAI audio decoder used by Foundry Local Whisper models
      // is extremely strict ("Cannot detect audio stream format"). We always
      // decode + re-encode to 16 kHz mono WAV before sending.
      //
      // For long audio we split into overlapping chunks because the model
      // backend often only returns the beginning when given one huge file.
      let result: any;
      if (dur > 90) {
        transcriptionProgress = null;
        statusMessage = "Transcribing long audio in overlapping chunks...";
        result = await transcribeLongAudio(audioBlob, sttAlias, transcriptionLanguage, 'audio', (cur, tot) => {
          transcriptionProgress = { current: cur, total: tot };
          statusMessage = formatTranscriptionProgress(transcriptionProgress);
        }, {
          temperature: 0,
          preferredEp: selectedAccelerationPreference === "auto" ? undefined : selectedAccelerationPreference
        });
      } else {
        const sendBlob = await convertAudioBlobToWav(audioBlob);

        if (benchmarkRunInFlight) {
          throw new Error('Transcription cancelled — a benchmark run became active.');
        }

        result = await transcribeAudio(
          sendBlob,
          sttAlias,
          transcriptionLanguage,
          "audio.wav",
          {
            temperature: 0,
            preferredEp: selectedAccelerationPreference === "auto" ? undefined : selectedAccelerationPreference
          }
        );
      }

      // Extract the most complete text possible.
      // Some results put full transcript in .text, others have segments for long audio.
      const transcribed = getTranscriptTextFromResult(result);
      transcription = transcribed || (
        dur > 90
          ? Number(result?.failedChunks || 0) >= Number(result?.totalChunks || 0)
            ? "No transcript text is available because no audio window has a confirmed successful result."
            : "No text was recognized in the successfully processed audio windows."
          : JSON.stringify(result, null, 2)
      );
      if (dur > 90) {
        transcriptionSegments = Array.isArray(result?.segments) ? result.segments : [];
        transcriptionGaps = Array.isArray(result?.gaps) ? result.gaps : [];
        emptyRecognitionRanges = Array.isArray(result?.emptyRecognitionRanges)
          ? result.emptyRecognitionRanges
          : [];
        overlapOnlyRanges = Array.isArray(result?.overlapOnlyRanges)
          ? result.overlapOnlyRanges
          : [];
        showTimestampedTranscript = true;
      }

      // Helpful for debugging long audio: the backend may return duration or segments
      // even if .text is partial.
      if (result && typeof result.duration === 'number') {
        console.log(`[transcription] model reported audio duration: ${result.duration}s`);
      }
      transcriptionProgress = null;
      const path = result?.transcriptionPath ? ` via ${result.transcriptionPath}` : "";
      if (dur > 90) {
        statusMessage = buildLongAudioCompletionStatus(result, path);
      } else {
        statusMessage = `Transcription complete (via sidecar${path})`;
      }
    } catch (err: any) {
      transcription = `Error: ${err.message || err}`;
      statusMessage = "Transcription failed";
      transcriptionProgress = null;
    } finally {
      isTranscribing = false;
    }
  }

  async function copyTranscriptionToClipboard() {
    if (!transcription) return;
    try {
      await navigator.clipboard.writeText(transcription);
      statusMessage = "Transcription copied to clipboard";
    } catch (e: any) {
      statusMessage = `Failed to copy transcription: ${e?.message || e}`;
    }
  }

  function currentTranscriptExportState(): TranscriptExportState {
    return {
      segments: transcriptionSegments,
      gaps: transcriptionGaps,
      emptyRecognitionRanges,
      overlapOnlyRanges,
    };
  }

  function hasTimestampExportData(): boolean {
    return (
      transcriptionSegments.length > 0 ||
      transcriptionGaps.length > 0 ||
      emptyRecognitionRanges.length > 0 ||
      overlapOnlyRanges.length > 0
    );
  }

  // The cURL snippet needs bash or zsh; PowerShell is the default where that is not available.
  let snippetLanguage = $state<SnippetLanguage>(detectPlatform() === "windows" ? "powershell" : "curl");

  async function copyRequestAsCode() {
    const thread = snippetThread(systemPrompt, chatMessages);
    const unavailable = snippetUnavailableReason(
      thread,
      chatMessages.some((m: any) => m.role === "user" && !m.isError)
    );
    if (unavailable) {
      statusMessage = unavailable;
      return;
    }
    if (!selectedModelAlias) {
      statusMessage = "Pick a chat model first: the copied request needs a model name.";
      return;
    }
    const { messages } = thread;
    // A loaded build is named by its own id: the router answers an alias only through Flint's
    // loopback autoload, so a caller elsewhere would otherwise get a 404.
    const model = snippetModelName(selectedModelAlias, loadedPoolEntries);
    const code = snippetWithDisclaimer(snippetLanguage, buildRequestSnippet(snippetLanguage, {
      endpoint: state.endpoint || "",
      model,
      messages,
      temperature,
      topP,
      maxTokens,
    }));
    try {
      await navigator.clipboard.writeText(code);
      const label = SNIPPET_LANGUAGES.find((l) => l.id === snippetLanguage)?.label ?? snippetLanguage;
      statusMessage = snippetCopyNotice(label, thread, state.endpoint || "", { alias: selectedModelAlias, name: model });
    } catch (e: any) {
      statusMessage = `Failed to copy request: ${e?.message || e}`;
    }
  }

  async function copyTimestampedTranscript() {
    const text = buildTimestampedText(currentTranscriptExportState());
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      statusMessage = "Timestamped transcript copied with Flint-derived timing metadata";
    } catch (e: any) {
      statusMessage = `Failed to copy transcript: ${e?.message || e}`;
    }
  }

  function downloadTranscription() {
    if (!transcription) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const fileName = `flint-transcription-${stamp}.txt`;
    const blob = new Blob([transcription], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    URL.revokeObjectURL(url);
    statusMessage = `Transcription downloaded: ${fileName}`;
  }

  function downloadCaptions(format: "srt" | "vtt") {
    const artifact = buildCaptionArtifact(format, currentTranscriptExportState());
    if (!artifact) {
      statusMessage = "No timed transcript text is available to export";
      return;
    }
    downloadCaptionArtifact(artifact);
    // The page is not told whether the browser accepted a download, so this reports
    // what Flint requested rather than claiming the file was saved.
    statusMessage =
      artifact.contents.length > 1
        ? `Download requested: ${artifact.fileName}, containing the captions and their derived-timing note`
        : `Download requested: ${artifact.fileName}`;
  }
</script>

<main class="app" inert={webConsentPrompt ? true : undefined}>
  <header class="header">
    <div class="brand" data-tooltip="Foundry Local Interface">
      <img class="brand-logo" src="/favicon.png" alt="Flint logo" />
      <strong>Flint</strong>
    </div>

    <div class="status-bar">
      {#if state.ready}
        <span class="status ready">● Connected</span>
        {#if state.eps.length}
          <span class="accel" title="Execution providers">
            {state.eps.filter((e) => e.isRegistered).length}/{state.eps.length} accel
          </span>
        {/if}
        {#if loadedPoolEntries.length > 0}
          <span class="loaded-models" aria-label="Loaded models">
            <Icon name="monitor" size={14} />
            {#each loadedPoolEntries as entry, i (entry.variantId || entry.alias + i)}
              <span
                class="current-model"
                class:is-chat={selectedModelAlias === entry.alias}
                title={poolEntryTooltip(entry)}
              >
                <span class="cm-alias">{entry.alias}</span>
                {#if entry.variantId}
                  <span class="cm-variant">{shortPoolVariantLabel(entry.variantId)}</span>
                {/if}
                {#if selectedModelAlias === entry.alias}
                  <span class="local-badge">chat</span>
                {:else}
                  <span class="local-badge muted-badge">local</span>
                {/if}
              </span>
            {/each}
          </span>
        {:else if selectedModelAlias}
          <span class="current-model" title="Selected for chat (not currently loaded in the pool)">
            <Icon name="monitor" size={14} /> {selectedModelAlias}
            <span class="local-badge muted-badge">selected</span>
          </span>
        {/if}
        {#if state.endpoint}
          <span class="endpoint">{state.endpoint}</span>
        {/if}
      {:else if state.error}
        <span
          class="status error"
          title={state.error}
        >● {state.error.split("\n")[0]}</span>
      {:else}
        <span class="status">Connecting...</span>
      {/if}

      {#if state.serviceRunning}
        <span class="service-badge running">● Service ON</span>
      {:else if state.ready && serviceStarting}
        <button class="tiny" disabled>
          <span class="inline-spinner" aria-hidden="true"></span>
          Starting…
        </button>
      {:else if state.ready && state.runtime?.service === 'unknown'}
        <span class="service-badge unknown" title="Flint cannot tell whether the local service is running.">● Service unknown</span>
        <button class="tiny" onclick={startLocalService} disabled={serviceTransitionBusy || benchmarkRunInFlight}>Start Service</button>
      {:else if state.ready}
        <button class="tiny" onclick={startLocalService} disabled={serviceTransitionBusy || benchmarkRunInFlight}>Start Service</button>
      {/if}

      <span class="status-msg" title={statusMessage}>{statusMessage}</span>
    </div>

    <div class="header-actions">
      <button onclick={loadModels} disabled={!state.ready || isLoadingModels}>
        {isLoadingModels ? "Refreshing..." : "Refresh Catalog"}
      </button>

      <!-- Theme toggle -->
      <button
        class="theme-toggle"
        onclick={() => theme = theme === 'dark' ? 'light' : 'dark'}
        title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      >
        <svg
          class="theme-toggle-icon"
          viewBox="0 0 24 24"
          fill="none"
          stroke="var(--fg)"
          stroke-width="1.75"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          {#if theme === 'dark'}
            <circle cx="12" cy="12" r="4"/>
            <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>
          {:else}
            <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>
          {/if}
        </svg>
      </button>
    </div>
  </header>

  {#if watchAlerts.length > 0}
    <!-- One banner for every alerting device: a model load pushes RAM and VRAM at the same
         time, and stacking a banner per device would bury the point. -->
    <div class="memory-alert" role="status">
      <Icon name="monitor" size={16} />
      <div class="memory-alert-text">
        <strong>High memory usage — {formatAlertSummary(watchAlerts)}</strong>
        <span>{formatAlertAdvice(loadedPoolEntries.length)}</span>
      </div>
      <button class="small" onclick={() => (currentView = "monitor")}>Open Monitor</button>
      <button class="small secondary" onclick={dismissWatchAlerts}>Dismiss</button>
    </div>
  {/if}

  {#if benchmarkExclusiveStuck}
    <!-- Global, not Benchmark-view-only: this blocks external OpenAI-shaped gateway clients
         (503s), not just something visible from inside the app. Retries automatically in the
         background; this button is for a user actively watching who wants an immediate attempt. -->
    <div class="memory-alert" role="status">
      <Icon name="monitor" size={16} />
      <div class="memory-alert-text">
        <strong>Benchmark gateway lock could not be released</strong>
        <span>External API clients may still receive 503s. Retrying automatically in the background.</span>
      </div>
      <button class="small" onclick={retryBenchmarkExclusiveRelease}>Retry now</button>
    </div>
  {/if}

  {#if loadFailureNotice}
    <!-- Long recovery advice does not fit the one-line status bar, which would clip it. -->
    <div class="memory-alert failure-notice" role="alert">
      <Icon name="monitor" size={16} />
      <div class="memory-alert-text">
        <strong>{loadFailureNotice.title}</strong>
        <span>{loadFailureNotice.advice}</span>
      </div>
      <button class="small secondary" onclick={() => (loadFailureNotice = null)}>Dismiss</button>
    </div>
  {/if}

  <div class="body">
    <nav class="sidebar" class:collapsed={sidebarCollapsed}>
      <button
        class="nav-item collapse-toggle"
        onclick={() => (sidebarCollapsed = !sidebarCollapsed)}
        aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        title={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
      >
        <svg
          class="collapse-icon"
          class:collapsed={sidebarCollapsed}
          viewBox="0 0 24 24"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" stroke="currentColor" stroke-width="1.8" />
          <path d="M9.5 5.5V18.5" stroke="currentColor" stroke-width="1.8" />
          <path d="M13 8.5H17.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          <path d="M13 12H17.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          <path d="M13 15.5H17.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
        </svg>
      </button>

      <div class="nav-section">
        <span class="nav-section-label">Build</span>
        <button
          class="nav-item"
          class:active={currentView === "chat" || currentView === "audio"}
          onclick={() => (currentView = playgroundLastView)}
          title="Playground — Chat and Voice"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg class="nav-icon-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <rect x="4" y="5" width="16" height="11" rx="3" stroke="currentColor" stroke-width="1.8" />
              <path d="M9 16L7.5 19.5L12.5 16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M8 10.5H16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </span>
          <span class="nav-label">Playground</span>
        </button>
        <button
          class="nav-item"
          class:active={currentView === "compare"}
          onclick={() => (currentView = "compare")}
          title="Model Arena — run models side-by-side"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg class="nav-icon-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M6 4.5h4.5v4H6zM6 15.5h4.5v4H6zM15 10h4.5v4H15z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>
              <path d="M10.5 6.5h2.2c1.2 0 2.3.8 2.7 2l.5 1.5M10.5 17.5h2.2c1.2 0 2.3-.8 2.7-2l.5-1.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>
              <path d="M18 8.1l1.5 1.9-2.2.8M18 15.9l1.5-1.9-2.2-.8" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </span>
          <span class="nav-label">Model Arena</span>
        </button>
        {#if benchmarkPreviewEnabled}
          <button
            class="nav-item"
            class:active={currentView === "benchmark"}
            onclick={() => (currentView = "benchmark")}
            title="Benchmark Preview — measured, repeatable multi-model runs"
          >
            <span class="nav-icon" aria-hidden="true">
              <svg class="nav-icon-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                <path d="M5 19V11M12 19V5M19 19V14" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
            </span>
            <span class="nav-label">Benchmark</span>
          </button>
        {/if}
      </div>

      <div class="nav-section">
        <span class="nav-section-label">Discover</span>
        <button
          class="nav-item"
          class:active={currentView === "models"}
          onclick={() => (currentView = "models")}
          aria-label="Models"
          title="Models"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg class="nav-icon-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M12 3.5L19 7.5L12 11.5L5 7.5L12 3.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
              <path d="M5 7.5V16.5L12 20.5L19 16.5V7.5" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" />
              <path d="M12 11.5V20.5" stroke="currentColor" stroke-width="1.8" />
            </svg>
          </span>
          <span class="nav-label">Models</span>
        </button>
      </div>

      <div class="nav-section">
        <span class="nav-section-label">Operate</span>
        <button
          class="nav-item"
          class:active={currentView === "monitor"}
          onclick={() => { currentView = "monitor"; refreshMonitorNow(); }}
          title="Monitor"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg class="nav-icon-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <rect x="3" y="4" width="18" height="13" rx="2" stroke="currentColor" stroke-width="1.8" />
              <path d="M8 20H16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              <path d="M12 17V20" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              <path d="M7 12.5L9.5 10L12 12L15 8.5L17 10.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </span>
          <span class="nav-label">Monitor</span>
        </button>
        <button
          class="nav-item"
          class:active={currentView === "diagnostics"}
          onclick={() => (currentView = "diagnostics")}
          title="Diagnostics"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg class="nav-icon-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M5 17L9 13L12 15L16.5 9.5L19 12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              <path d="M4.5 19.5H19.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              <circle cx="7.5" cy="8" r="1" fill="currentColor" />
              <circle cx="12" cy="10.5" r="1" fill="currentColor" />
              <circle cx="16.5" cy="6.5" r="1" fill="currentColor" />
            </svg>
          </span>
          <span class="nav-label">Diagnostics</span>
        </button>
        <button
          class="nav-item"
          class:active={currentView === "integrations"}
          onclick={() => (currentView = "integrations")}
          title="Integrations"
        >
          <span class="nav-icon" aria-hidden="true">
            <Icon name="zap" size={20} />
          </span>
          <span class="nav-label">Integrations</span>
        </button>
      </div>

      <div class="nav-section">
        <span class="nav-section-label">Manage</span>
        <button
          class="nav-item"
          class:active={currentView === "settings"}
          onclick={() => (currentView = "settings")}
          aria-label="Settings"
          title="Settings"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg class="nav-icon-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle cx="12" cy="12" r="2.8" stroke="currentColor" stroke-width="1.8"/>
              <path d="M10.29 3.86 8.64 4.86l.26 1.5A6.8 6.8 0 0 0 7.4 7.4L5.9 7.14l-1 1.72 1.07 1.08A6.7 6.7 0 0 0 5.86 12a6.7 6.7 0 0 0 .11 1.06L4.9 14.14l1 1.72 1.5-.26c.36.37.77.7 1.22.98l-.26 1.5 1.72 1L10.86 18c.37.09.75.14 1.14.14.39 0 .77-.05 1.14-.14l.68.98 1.72-1-.26-1.5c.45-.28.86-.61 1.22-.98l1.5.26 1-1.72-1.07-1.08c.07-.35.11-.7.11-1.06 0-.36-.04-.71-.11-1.06l1.07-1.08-1-1.72-1.5.26A6.8 6.8 0 0 0 16.1 7.4l.26-1.5-1.72-1-.68.98A6.8 6.8 0 0 0 12 5.86c-.39 0-.77.05-1.14.14l-.57-.14Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
            </svg>
          </span>
          <span class="nav-label">Settings</span>
        </button>
        <button
          class="nav-item"
          class:active={currentView === "help"}
          onclick={() => (currentView = "help")}
          title="Help"
        >
          <span class="nav-icon" aria-hidden="true">
            <svg class="nav-icon-svg" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.8" />
              <path d="M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.8-1.1 1.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              <circle cx="12" cy="16.5" r="0.9" fill="currentColor" stroke="none" />
            </svg>
          </span>
          <span class="nav-label">Help</span>
        </button>
      </div>

      <div class="sidebar-footer">
        <div class="privacy">On-device inference</div>
      </div>
    </nav>

    <section class="content">
      {#if storageError}
        <div class="storage-error" role="alert">
          <span class="storage-error-text">{storageError}</span>
          <button type="button" class="storage-error-dismiss" onclick={dismissStorageError} aria-label="Dismiss storage warning">
            Dismiss
          </button>
        </div>
      {/if}
      {#if conversationsAtRisk}
        <div class="storage-risk" role="status">
          <span class="storage-risk-text">
            {#if !conversationsWritable}
              Flint could not read some saved conversations, so nothing will be saved this
              session. The original data is untouched, but it is stored inside Flint's own
              application data — reinstalling Flint or clearing its data will delete it.
            {:else if settingsUnreadable}
              Saved settings could not be read. Older versions of Flint kept conversations in that
              same record, so it may hold messages that exist nowhere else — and it is stored
              inside Flint's own application data, which reinstalling or clearing will delete.
            {:else if conversationsBackedUp}
              Some saved conversation data could not be read, and a copy of the original was kept
              inside Flint's application data. Reinstalling Flint or clearing its data will delete
              that copy.
            {:else}
              Flint could not list its own stored data, so it cannot tell whether earlier recovery
              copies are still present. Anything that is would be inside Flint's application data,
              which reinstalling or clearing will delete.
            {/if}
            Export a file to somewhere Flint does not control before doing either.
          </span>
          <button
            type="button"
            class="storage-risk-action"
            disabled={exportBusy}
            onclick={exportConversations}
          >
            {exportBusy ? "Saving…" : "Export a copy"}
          </button>
        </div>
      {/if}
      {#if exportError}
        <div class="storage-error" role="alert">
          <span class="storage-error-text">{exportError}</span>
          <button type="button" class="storage-error-dismiss" onclick={() => (exportError = null)} aria-label="Dismiss export error">
            Dismiss
          </button>
        </div>
      {/if}
      {#if exportNotice}
        <div class="storage-notice" class:caution={exportNoticeTone === "caution"} role="status">
          <span class="storage-error-text">{exportNotice}</span>
          <button type="button" class="storage-error-dismiss" onclick={() => (exportNotice = null)} aria-label="Dismiss export message">
            Dismiss
          </button>
        </div>
      {/if}
      {#if uncaughtError}
        <div class="storage-error" role="alert">
          <span class="storage-error-text">
            Something went wrong in the interface. {uncaughtError}
          </span>
          <button type="button" class="storage-error-dismiss" onclick={() => (uncaughtError = null)} aria-label="Dismiss error">
            Dismiss
          </button>
        </div>
      {/if}
      {#if showFirstRunCoach}
        <div class="first-run-coach" role="region" aria-label="Getting started with Flint">
          <div class="first-run-head">
            <div>
              <h3>Get started with Flint</h3>
              <p class="first-run-lede">
                Local models via Foundry Local — broader catalog than the CLI alone, without writing your own wrapper.
              </p>
            </div>
            <button type="button" class="first-run-dismiss" onclick={dismissFirstRunCoach} aria-label="Dismiss getting started">
              Skip
            </button>
          </div>
          <ol class="first-run-steps">
            <li class:done={state.ready}>
              <strong>Local runtime</strong>
              {#if state.ready}
                <span class="first-run-ok">Ready — sidecar connected (bundled Node preferred)</span>
              {:else if state.error}
                <span class="first-run-bad">Not ready — see the notice below or Help → Troubleshooting</span>
              {:else}
                <span class="muted">Starting bundled Node + Foundry sidecar…</span>
              {/if}
            </li>
            <li class:done={firstRunHasModel}>
              <strong>Get a model</strong>
              {#if state.ready && catalogCheckPresentation === "checked" && state.models.length === 0}
                <span class="first-run-bad">Catalog is empty — check the network, then Models → Retry.</span>
              {:else if state.ready && catalogCheckPresentation === "disabled"}
                <span class="muted">Catalog check is off — open Models and refresh when you want to browse or download.</span>
              {:else if state.ready && state.models.length === 0 && catalogCheckPresentation === "failed"}
                <span class="first-run-bad">Catalog check failed — open Models to retry.</span>
              {:else if state.ready && state.models.length === 0 && catalogCheckPresentation === "loading"}
                <span class="muted">Checking the model catalog…</span>
              {:else if state.ready && state.models.length === 0 && catalogCheckPresentation === "pending"}
                <span class="muted">Catalog has not been checked yet — open Models to refresh.</span>
              {:else}
                <span class="muted">Download a small starter from Models (hardware-aware picks appear when available).</span>
              {/if}
              <button type="button" class="small" onclick={() => (currentView = "models")}>Open Models</button>
            </li>
            <li class:done={firstRunHasChatReady}>
              <strong>Chat locally</strong>
              <span class="muted">Load a chat model, then send a message.</span>
              <button type="button" class="small" onclick={() => (currentView = "chat")} disabled={!firstRunHasModel}>Open Chat</button>
            </li>
            <li class:done={firstRunServiceOn}>
              <strong>Optional: endpoint for other tools</strong>
              <span class="muted">Start the service (Diagnostics), then copy snippets from Integrations. Client URL is usually loopback; WSL2 NAT clients use Settings → Network → WSL clients.</span>
              <button type="button" class="small" onclick={() => (currentView = "diagnostics")}>Diagnostics</button>
              <button type="button" class="small secondary" onclick={() => (currentView = "integrations")}>Integrations</button>
            </li>
          </ol>
          <div class="first-run-foot">
            <button type="button" class="link-like" onclick={() => (currentView = "help")}>Open Help</button>
            {#if firstRunHasModel && firstRunHasChatReady}
              <button type="button" class="small" onclick={dismissFirstRunCoach}>Done — hide this</button>
            {/if}
          </div>
        </div>
      {/if}

      {#if currentView === "models"}
        <div class="view models-view">
          <h2>Model Catalog</h2>

          {#if !state.ready}
            <div class="notice">
              {#if state.error}
                <p>
                  <strong>Could not start Foundry Local</strong>
                </p>
                <pre class="error-guidance">{state.error}</pre>
                <p class="small muted">
                  Foundry Local runtime is bundled. Release builds also ship a
                  <strong>bundled Node</strong> binary for the JS sidecar; PATH Node is a
                  fallback (dev / incomplete install). See Help → Troubleshooting.
                </p>
                <button onclick={init}>Retry</button>
              {:else}
                <div class="startup-status" role="status" aria-live="polite">
                  <span class="startup-spinner" aria-hidden="true"></span>
                  <strong>Starting sidecar + bundled Foundry Local runtime...</strong>
                </div>
                <p>
                  Checking Node.js, then starting the sidecar for model management
                  and the local service.
                </p>
              {/if}
            </div>
          {:else}
            <div class="toolbar">
              <input
                type="text"
                placeholder="Search models (alias or family)..."
                bind:value={searchTerm}
              />
              <label class="sort-label" for="model-sort">Sort</label>
              <select
                id="model-sort"
                value={modelSortMode}
                onchange={(e) => setModelSortMode((e.currentTarget as HTMLSelectElement).value)}
              >
                <option value="name">Model name</option>
                <option value="family">Model family</option>
                <option value="updated">Last updated</option>
              </select>
              <span class="count">{filteredModels.length} models</span>
              {#if state.models.length > 0}
                <span class="catalog-refresh-status" class:error={catalogCheckPresentation === "failed"}>
                  {#if catalogCheckPresentation === "loading"}
                    Refreshing catalog…
                  {:else if catalogCheckPresentation === "failed"}
                    Refresh failed: {state.catalogError || "The catalog request did not complete."}
                  {:else if catalogCheckPresentation === "disabled"}
                    {#if state.catalogRefreshedAt}
                      Catalog updates are set to manual. Last refreshed {formatCatalogRefreshTime(state.catalogRefreshedAt)}.
                    {:else}
                      Catalog updates are set to manual. The catalog has not been refreshed this session.
                    {/if}
                  {:else if catalogCheckPresentation === "pending"}
                    Catalog has not been refreshed this session.
                  {:else}
                    Last refreshed {formatCatalogRefreshTime(state.catalogRefreshedAt)}.
                  {/if}
                </span>
                <button
                  type="button"
                  class="small secondary"
                  onclick={() => loadModels()}
                  disabled={isLoadingModels}
                >
                  {catalogCheckPresentation === "failed" ? "Retry" : "Refresh catalog"}
                </button>
              {/if}
              {#if filteredModels.length === 0 && state.models.length > 0}
                <p class="muted" style="flex-basis:100%;">No models match this search.</p>
              {/if}
              <button
                class="secondary"
                onclick={() => { byomOpen = true; }}
                title="Add an ONNX model folder that is not in the Foundry catalog"
              >
                Add model folder…
              </button>
            </div>

            <div class="accel-panel">
              <div class="accel-panel-row">
                <label for="accel-pref">Preferred acceleration</label>
                <select
                  id="accel-pref"
                  bind:value={selectedAccelerationPreference}
                  onchange={(e) =>
                    setAccelerationPreference(
                      (e.currentTarget as HTMLSelectElement).value,
                    )}
                >
                  <option value="auto">Auto (runtime decides)</option>
                  {#each state.eps as ep (ep.name)}
                    <option value={ep.name}>
                      {ep.name} {ep.isRegistered ? "• ready" : "• detected"}
                    </option>
                  {/each}
                </select>
                <button onclick={() => ensureHardwareAccel({ forceRerun: true })} disabled={!state.ready || providerRecheckBusy}>
                  Install / Update Accelerators
                </button>
                <button
                  class="secondary accel-recheck"
                  onclick={recheckProviders}
                  disabled={!state.ready || providerRecheckBusy}
                  title="Register failed providers again. CUDA and WebGPU are removed from the cache and downloaded again first."
                >
                  {providerRecheckBusy ? "Rechecking…" : "Recheck Providers"}
                </button>
              </div>
              {#if state.eps.length}
                <div class="ep-status-list">
                  {#each state.eps as ep (ep.name)}
                    <span class="ep-pill" class:ready={ep.isRegistered}>
                      {ep.name} • {ep.isRegistered ? "ready" : "not ready"}
                    </span>
                  {/each}
                </div>
              {/if}
              {#if runtimeGpuPanelVisible({ choiceCount: runtimeGpuOptions.length, current: runtimeGpu, appliedAtLaunch: runtimeGpuApplied, saveFailed: runtimeGpuSaveFailed })}
                <div class="accel-panel-row">
                  <label for="runtime-gpu">CUDA GPU</label>
                  <select
                    id="runtime-gpu"
                    value={runtimeGpu}
                    onchange={(e) => setRuntimeGpu((e.currentTarget as HTMLSelectElement).value)}
                  >
                    <option value="">
                      {runtimeGpuAppliedSource === "inherited"
                        ? "Inherited CUDA visibility"
                        : "No Flint override (inherit environment)"}
                    </option>
                    {#each runtimeGpuOptions as gpu (gpu.deviceId)}
                      <option value={gpu.deviceId}>{gpu.label}</option>
                    {/each}
                    {#if runtimeGpu && !runtimeGpuOptions.some((g) => g.deviceId === runtimeGpu)}
                      <option value={runtimeGpu}>{runtimeGpu} (saved)</option>
                    {/if}
                  </select>
                </div>
                <p class="muted">
                  Limits which NVIDIA GPU CUDA can use; DirectML and WebGPU are not affected. If CUDA fails with
                  “No requested allocator available” while more than one GPU is installed, pick one here.
                  {#if runtimeGpuAppliedSource === "inherited"}
                    The current runtime inherited CUDA_VISIBLE_DEVICES={runtimeGpuApplied || "(empty)"}.
                  {/if}
                  {#if runtimeGpuRestartRequired(runtimeGpu, runtimeGpuApplied, runtimeGpuAppliedSource)}
                    Restart Flint for this to take effect.
                  {/if}
                  {#if runtimeGpuSaveFailed}
                    The choice could not be saved.
                  {/if}
                </p>
              {/if}
            </div>

            {#if modelUpdateCount > 0}
              <div class="model-update-notice">
                <strong>{modelUpdateCount} model update{modelUpdateCount === 1 ? "" : "s"} available</strong>
                <span>
                  Updates are matched to the downloaded acceleration variant, so CPU, GPU, and NPU artifacts are checked independently.
                </span>
              </div>
            {/if}

            {#if recommendedStarters.length > 0}
              <div class="recommendations">
                <h3>Recommended for your hardware</h3>
                <div class="hardware-info">
                  {state.eps.length} execution providers detected • {state.eps.filter(
                    (e) => e.isRegistered,
                  ).length} ready
                  {#if state.acceleratorsReady}
                    (accelerated){/if}
                  • preference:
                  {selectedAccelerationPreference === "auto"
                    ? "auto"
                    : selectedAccelerationPreference}
                </div>
                <div class="starter-options">
                  {#each recommendedStarters as model (model.alias)}
                    <div class="starter-card">
                      <div>
                        <strong>{model.alias}</strong>
                        {#if (model as any).info?.fileSizeMb}
                          <span class="size"
                            >~{(model as any).info.fileSizeMb} MB</span
                          >
                        {/if}
                      </div>
                      <div class="actions">
                        <button
                          onclick={() => useStarterModel(model)}
                          disabled={isLoadingRecommendations || benchmarkRunInFlight}
                        >
                          {#if !model.isCached}
                            Download & Start
                          {:else if !model.isLoaded}
                            Load & Use
                          {:else}
                            Use Now
                          {/if}
                        </button>
                      </div>
                    </div>
                  {/each}
                </div>
                <small
                  >Hardware-aware small models (1-3 options). Pick one to get
                  started quickly.</small
                >
                {#if recommendedStarters.length > 0 && !recommendedStarters.some((m) => m.isCached || m.isLoaded)}
                  <div style="margin-top:8px">
                    <button
                      disabled={benchmarkRunInFlight}
                      onclick={() => useStarterModel(recommendedStarters[0])}
                    >
                      Quick Start with {recommendedStarters[0].alias}
                    </button>
                  </div>
                {/if}
              </div>
            {/if}

            {#if loadedPoolEntries.length}
              <div class="pool-panel">
                <div class="pool-panel-header">
                  <h3>Running ({loadedPoolEntries.length} model{loadedPoolEntries.length !== 1 ? 's' : ''})</h3>
                  {#if state.poolStats}
                    <span class="pool-mem">
                      {state.poolStats.usedMemMb} MB used &nbsp;·&nbsp; {state.poolStats.freeMemMb} MB free of {state.poolStats.totalMemMb} MB
                    </span>
                  {/if}
                </div>
                <div class="pool-table">
                  {#each loadedPoolEntries as entry (entry.alias)}
                    {@const shortVariant = entry.variantId?.split(':')[0]?.split('-').slice(-3).join('-') ?? '—'}
                    {@const tokens = state.poolStats?.tokenTotals?.find((t) => t.alias === entry.alias)}
                    <div class="pool-row">
                      <span class="pool-alias">{entry.alias}</span>
                      <span class="pool-variant" title={entry.variantId}>{shortVariant}</span>
                      <span class="badge" class:loaded={entry.isLoaded === true} class:warn={entry.isLoaded === false}>
                        {entry.isLoaded === true ? 'Loaded' : entry.isLoaded === false ? 'Evicted' : 'Active'}
                      </span>
                      {#if tokens}
                        <span class="pool-tokens" title="Session tokens in / out">↑{tokens.tokensIn} ↓{tokens.tokensOut}</span>
                      {/if}
                      <button class="small danger-btn" disabled={benchmarkRunInFlight} onclick={() => unloadModel({ alias: entry.alias })}>Unload</button>
                    </div>
                  {/each}
                </div>
              </div>
            {/if}

            {#if catalogCheckPresentation === "loading" && state.models.length === 0}
              <p>Loading catalog...</p>
            {:else if filteredModels.length === 0}
              <div class="empty-state-card">
                {#if state.models.length === 0 && catalogCheckPresentation === "disabled"}
                  <h3>Catalog updates are set to manual</h3>
                  <p>Click Refresh catalog when you want to browse models or check for updates.</p>
                  <button type="button" onclick={() => loadModels()}>Refresh catalog</button>
                {:else if state.models.length === 0 && catalogCheckPresentation === "failed"}
                  <h3>Model catalog check failed</h3>
                  <p>{state.catalogError || "The catalog request did not complete."}</p>
                  <button type="button" onclick={() => loadModels()}>Retry catalog</button>
                {:else if state.models.length === 0 && catalogCheckPresentation === "pending"}
                  <h3>Catalog has not been refreshed</h3>
                  <p>Click Refresh catalog to contact Microsoft's Foundry Local model catalog.</p>
                  <button type="button" onclick={() => loadModels()}>Refresh catalog</button>
                {:else if state.models.length === 0}
                  <h3>No models in the catalog yet</h3>
                  <p>Wait for Foundry Local to finish loading the catalog, or retry if something failed.</p>
                  <button type="button" onclick={() => loadModels()}>Refresh catalog</button>
                {:else}
                  <h3>No models match “{searchTerm}”</h3>
                  <p>Clear the search or try a family name (for example phi, whisper, qwen).</p>
                  <button type="button" class="secondary" onclick={() => (searchTerm = "")}>Clear search</button>
                {/if}
              </div>
            {:else}
              <div class="model-grid">
                {#each filteredModels as model, index (model.alias)}
                  {#if modelSortMode === "family" && (index === 0 || modelFamilyLabel(filteredModels[index - 1]) !== modelFamilyLabel(model))}
                    <h3 class="family-heading">{modelFamilyLabel(model) || "Other"}</h3>
                  {/if}
                  <div class="model-card">
                    <div class="model-header">
                      <strong title={getShortModelDescription(model)}>
                        {model.alias}
                      </strong>
                      <span class="badges">
                        {#if model.isCached}<span class="badge cached"
                            >Downloaded</span
                          >{/if}
                        {#if model.isLoaded}<span class="badge loaded"
                            >Loaded</span
                          >{/if}
                        {#if (model as any).updates?.length}
                          <span class="badge update">
                            {(model as any).updates.length} update{(model as any).updates.length === 1 ? "" : "s"}
                          </span>
                        {/if}
                      </span>
                    </div>

                    <div class="model-meta">
                      <span title="Model file size (reported by catalog)">Size: {formatSizeLabel(model)}</span>
                      <span title="Estimated in-memory runtime footprint for local inference">
                        Memory: {estimateMemoryRequirement(model)}
                      </span>
                      <span title="When this model was last updated in the catalog">
                        Updated: {formatModelUpdated(model)}
                      </span>
                      {#if getFamilyLabel(model)}
                        <span>
                          Family:
                          <span class="meta-badges">
                            <span class="meta-badge">{getFamilyLabel(model)}</span>
                          </span>
                        </span>
                      {/if}
                      <span title="Device build types Flint can identify in this model's catalog variants. This is not the accelerators installed on this PC.">
                        Available as:
                        <span class="meta-badges">
                          {#each publishedAccelerationLabels(model.variants) as accel}
                            <span class="meta-badge">{accel}</span>
                          {:else}
                            <span class="meta-badge">Unknown</span>
                          {/each}
                        </span>
                      </span>
                      {#if model.isCached}
                        <span title="What is currently downloaded for this model">
                          Downloaded artifact:
                          <span class="meta-badges">
                            <span class="meta-badge">Model weights</span>
                          </span>
                        </span>
                        <span>Downloaded at: {formatMetaTimestamp(modelRuntimeMeta[model.alias]?.downloadedAt)}</span>
                        <span>Last used acceleration: {modelRuntimeMeta[model.alias]?.lastUsedAcceleration || "Unknown"}</span>
                      {/if}
                      {#if normalizeCapabilities(model).length}
                        <span>
                          Capabilities:
                          <span class="meta-badges">
                            {#each normalizeCapabilities(model) as cap}
                              <span class="meta-badge">{cap}</span>
                            {/each}
                          </span>
                        </span>
                      {/if}
                      <span class="model-short-desc" title={getShortModelDescription(model)}>
                        {getShortModelDescription(model)}
                      </span>
                    </div>

                    {#if (model as any).variants?.length > 0}
                      <div class="variant-section">
                        <button
                          class="variant-toggle"
                          onclick={() => { variantPanelOpen[model.alias] = !variantPanelOpen[model.alias]; }}
                        >
                          {#if (model as any).variants.length === 1}
                            1 variant
                          {:else}
                            {(model as any).variants.length} variants
                          {/if}
                          &nbsp;{variantPanelOpen[model.alias] ? '▲' : '▼'}
                        </button>
                        {#if variantPanelOpen[model.alias]}
                          <div class="variant-list">
                            {#each (model as any).variants as variant (variant.id)}
                              {@const isCurrentlyLoaded = loadedPoolEntries.some((e) => e.variantId === variant.id)}
                              {@const badge = accelBadgeInfo(variant.deviceType, variant.executionProvider)}
                              {@const isCurrentChat =
                                selectedModelAlias === model.alias && isCurrentlyLoaded}
                              <div class="variant-row" class:variant-active={isCurrentlyLoaded}>
                                <span class="accel-badge {badge.cls}" title={variant.id}>{badge.label}</span>
                                {#if variant.fileSizeMb}
                                  <span class="variant-size">{Math.round(variant.fileSizeMb)} MB</span>
                                {/if}
                                {#if variant.cached}
                                  <span class="badge small cached">Downloaded</span>
                                {/if}
                                {#if variant.update}
                                  <span
                                    class="badge small update"
                                    title={`Newer compatible ${badge.label} variant: v${variant.update.latestVersion}`}
                                  >
                                    v{variant.update.latestVersion} available
                                  </span>
                                {/if}
                                {#if isCurrentlyLoaded}
                                  <span class="badge small loaded">Running</span>
                                {/if}
                                {#if isCurrentChat}
                                  <span class="badge small current-chat-badge">Chat</span>
                                {/if}
                                <span class="variant-actions">
                                  {#if variant.update}
                                    <button
                                      class="small update-btn"
                                      onclick={() => {
                                        const requestId = downloadingVariantRequestIds[variant.update.latestVariantId];
                                        if (requestId) void requestDownloadCancellation(requestId);
                                        else void downloadVariant(model, variant.update.latestVariantId);
                                      }}
                                      disabled={benchmarkRunInFlight || (
                                        downloadingVariantIds[variant.update.latestVariantId]
                                        && !downloadingVariantRequestIds[variant.update.latestVariantId]
                                      )}
                                    >
                                      {downloadingVariantIds[variant.update.latestVariantId]
                                        ? (downloadingVariantRequestIds[variant.update.latestVariantId] ? 'Cancel download' : 'Starting…')
                                        : 'Download update'}
                                    </button>
                                  {/if}
                                  {#if !variant.cached}
                                    <button
                                      class="small"
                                      onclick={() => {
                                        const requestId = downloadingVariantRequestIds[variant.id];
                                        if (requestId) void requestDownloadCancellation(requestId);
                                        else void downloadVariant(model, variant.id);
                                      }}
                                      disabled={benchmarkRunInFlight || (
                                        downloadingVariantIds[variant.id]
                                        && !downloadingVariantRequestIds[variant.id]
                                      )}
                                    >
                                      {downloadingVariantIds[variant.id]
                                        ? (downloadingVariantRequestIds[variant.id] ? 'Cancel download' : 'Starting…')
                                        : 'Download'}
                                    </button>
                                  {:else}
                                    {#if !isCurrentlyLoaded}
                                      <button class="small" disabled={benchmarkRunInFlight} onclick={() => loadVariant(model, variant.id)}>Load</button>
                                    {/if}
                                    {#if modelSupportsChat(model)}
                                      {#if isCurrentlyLoaded && isCurrentChat}
                                        <button class="small" onclick={() => (currentView = 'chat')}>Open chat</button>
                                      {:else if isCurrentlyLoaded}
                                        <button class="small primary-chat" onclick={() => loadAndChatVariant(model, variant.id)}>Chat</button>
                                      {:else}
                                        <button class="small primary-chat" disabled={benchmarkRunInFlight} onclick={() => loadAndChatVariant(model, variant.id)}>Load &amp; Chat</button>
                                      {/if}
                                    {/if}
                                    <button
                                      class="small danger-btn"
                                      title={`Delete ${variant.id} from disk`}
                                      disabled={benchmarkRunInFlight}
                                      onclick={() => deleteVariant(model, variant.id)}
                                    >Delete</button>
                                  {/if}
                                </span>
                              </div>
                            {/each}
                          </div>
                        {/if}
                      </div>
                    {/if}

                    <div class="model-actions">
                      {#if selectedModelAlias === model.alias}
                        <span class="current-badge">CURRENT</span>
                      {/if}

                      {#if !model.isCached}
                        <button
                          onclick={() => {
                            const requestId = downloadingModelRequestIds[model.alias];
                            if (requestId) void requestDownloadCancellation(requestId);
                            else {
                              void downloadAndTrack(model).catch((e: any) => {
                                statusMessage = e?.certainty === "cancelled"
                                  ? `Download cancelled: ${e?.message || "the native download settled."}`
                                  : `Download failed: ${e?.message || e}`;
                              });
                            }
                          }}
                          disabled={benchmarkRunInFlight || (
                            downloadingModelAliases[model.alias] && !downloadingModelRequestIds[model.alias]
                          )}
                        >
                          {downloadingModelAliases[model.alias]
                            ? (downloadingModelRequestIds[model.alias] ? 'Cancel download' : 'Starting…')
                            : 'Download'}
                        </button>
                      {/if}

                      {#if model.isCached && !model.isLoaded}
                        <button disabled={benchmarkRunInFlight} onclick={() => { void loadModelAndMaybeStart(model).catch(() => {}); }}
                          >Load</button
                        >
                        {#if modelSupportsChat(model)}
                          <button disabled={benchmarkRunInFlight} onclick={() => loadAndSelect(model)}
                            >Load & Chat</button
                          >
                        {/if}
                      {/if}

                      {#if model.isLoaded}
                        {#if selectedModelAlias !== model.alias}
                          {#if modelSupportsChat(model)}
                            <button onclick={() => selectAndChat(model)}
                              >Chat with this</button
                            >
                          {/if}
                        {/if}
                        <button disabled={benchmarkRunInFlight} onclick={() => unloadModel(model)}
                          >Unload</button
                        >
                      {/if}

                      {#if model.isCached && model.isLoaded && selectedModelAlias !== model.alias}
                        {#if modelSupportsChat(model)}
                          <button
                            onclick={() => selectAndChat(model)}
                            class="primary-chat">Set as Current Chat</button
                          >
                        {/if}
                      {/if}

                      {#if modelSupportsAudio(model)}
                        <button onclick={() => useSTTModelForAudio(model)} class="stt-btn">Use for Audio</button>
                      {/if}

                      {#if model.isCached}
                        <button class="danger-btn" disabled={benchmarkRunInFlight} onclick={() => deleteCachedModel(model)}>Delete</button>
                      {/if}

                      <label class="startup-toggle" title="Load this model automatically when Flint starts">
                        <input
                          type="checkbox"
                          checked={startupModels[model.alias] !== undefined}
                          onchange={() => toggleStartup(model.alias, null)}
                        />
                        Load on startup{#if startupModels[model.alias]}&nbsp;<span class="startup-variant-hint">({startupModels[model.alias]?.split(':')[0]?.split('-').slice(-2).join('-')})</span>{/if}
                      </label>

                      {#if isLocalModel(model) && modelSupportsChat(model)}
                        <button
                          class="secondary"
                          onclick={() => openTemplateEditor(model)}
                          title="View or edit the prompt template Flint wrote for this model"
                        >
                          Prompt template
                        </button>
                      {/if}

                      <button
                        class="secondary"
                        onclick={() => (modelDetailsAlias = model.alias)}
                      >
                        Details
                      </button>
                    </div>
                  </div>
                {/each}
              </div>

              {#if byomOpen}
                <div
                  class="model-modal-overlay"
                  role="presentation"
                  onclick={() => { byomOpen = false; resetByom(); }}
                  onkeydown={(e) => { if (e.key === 'Escape') { byomOpen = false; resetByom(); } }}
                >
                  <div
                    class="model-modal byom-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Add a model folder"
                    tabindex="-1"
                    onclick={(e) => e.stopPropagation()}
                    onkeydown={(e) => { if (e.key === 'Escape') { byomOpen = false; resetByom(); } }}
                  >
                    <div class="modal-header">
                      <h3>Add a model folder</h3>
                      <button type="button" aria-label="Close" onclick={() => { byomOpen = false; resetByom(); }}><Icon name="x" size={14} /></button>
                    </div>
                    <div class="modal-body">
                      <p class="small muted">
                        Foundry Local runs <strong>ONNX</strong> models built for onnxruntime-genai — a folder
                        with <code>genai_config.json</code> and a tokenizer. GGUF files will not work.
                      </p>

                      <div class="byom-row">
                        <button type="button" onclick={pickByomFolder} disabled={byomInspecting || !!byomBusy}>
                          Choose folder…
                        </button>
                        <span class="byom-path" title={byomFolder}>{byomFolder || "No folder selected"}</span>
                      </div>

                      {#if byomInspecting}
                        <p class="small">Checking folder…</p>
                      {/if}

                      {#if byomError}
                        <pre class="error-guidance">{byomError}</pre>
                      {/if}

                      {#if byomReport}
                        {#if !byomReport.ok}
                          <div class="byom-verdict bad">
                            <strong>This folder cannot be used</strong>
                            <ul>
                              {#each byomReport.reasons as reason}<li>{reason}</li>{/each}
                            </ul>
                            {#if byomReport.hints?.length}
                              <strong>What you can do instead</strong>
                              <ul>
                                {#each byomReport.hints as hint}<li>{hint}</li>{/each}
                              </ul>
                              <p class="tiny">
                                Step-by-step:
                                <a href="https://github.com/joelst/flint/blob/main/docs/BYOM_RECIPES.md" target="_blank" rel="noopener noreferrer">BYOM recipes</a>
                                &middot;
                                <a href="https://github.com/microsoft/onnxruntime-genai/blob/main/src/python/py/models/README.md" target="_blank" rel="noopener noreferrer">model builder README</a>
                              </p>
                            {/if}
                          </div>
                        {:else}
                          <div class="byom-verdict good">
                            <strong>Looks like a usable ONNX model</strong>
                            <div class="byom-facts">
                              <span>Architecture: {byomReport.detected.architecture || "unknown"}</span>
                              <span>Context: {byomReport.detected.contextLength ?? "unknown"}</span>
                              <span>Size: {(byomReport.sizeBytes / (1024 * 1024)).toFixed(0)} MB</span>
                              {#if byomReport.nested}
                                <span title={byomReport.modelDir}>Found in a subfolder</span>
                              {/if}
                            </div>
                          </div>
                          {#if byomReport.warnings?.length}
                            <ul class="byom-warnings">
                              {#each byomReport.warnings as w}<li>{w}</li>{/each}
                            </ul>
                          {/if}

                          <div class="byom-row">
                            <label for="byom-name">Name</label>
                            <input id="byom-name" type="text" bind:value={byomName} placeholder="my-model" />
                          </div>

                          {#if byomReport.detected.task === "embeddings"}
                            <p class="small muted">Embedding model — no chat prompt template is required.</p>
                          {:else}
                          <div class="byom-template">
                            <button
                              type="button"
                              class="variant-toggle"
                              onclick={() => (byomTemplateOpen = !byomTemplateOpen)}
                            >
                              Prompt template &nbsp;{byomTemplateOpen ? "▲" : "▼"}
                            </button>
                            <span
                              class="badge small"
                              class:cached={byomReport.detected.templateConfident}
                              class:update={!byomReport.detected.templateConfident}
                            >
                              {byomReport.detected.templateConfident ? "Detected" : "Guessed"}
                            </span>
                            <span class="small muted">{byomReport.detected.templateSource}</span>
                          </div>

                          {#if byomTemplateOpen && byomTemplate}
                            <p class="small muted">
                              Foundry replaces <code>&#123;Content&#125;</code> with the message text. A template
                              without it loads normally but silently drops what you type.
                            </p>
                            <div class="byom-row">
                              <label for="byom-preset">Start from</label>
                              <select
                                id="byom-preset"
                                value={byomPreset}
                                onchange={(e) => applyByomPreset((e.currentTarget as HTMLSelectElement).value)}
                              >
                                <option value="" disabled>Choose a family…</option>
                                {#each Object.entries(byomReport.presets || TEMPLATE_PRESETS) as [key, preset]}
                                  <option value={key}>{(preset as any).label}</option>
                                {/each}
                              </select>
                            </div>
                            {#each TEMPLATE_ROLES as role}
                              <div class="byom-tpl-field">
                                <label for={`byom-tpl-${role}`}>{role}</label>
                                <textarea id={`byom-tpl-${role}`} rows="2" bind:value={byomTemplate[role]}></textarea>
                              </div>
                            {/each}
                            {#if byomTemplateCheck && !byomTemplateCheck.ok}
                              <ul class="byom-errors">
                                {#each byomTemplateCheck.errors as err}<li>{err}</li>{/each}
                              </ul>
                            {:else if byomTemplateCheck?.warnings?.length}
                              <ul class="byom-warnings">
                                {#each byomTemplateCheck.warnings as w}<li>{w}</li>{/each}
                              </ul>
                            {/if}
                          {/if}
                          {/if}
                        {/if}
                      {/if}
                    </div>
                    <div class="modal-footer byom-footer">
                      <button
                        type="button"
                        onclick={() => runByomImport("copy")}
                        disabled={!byomReport?.ok || !byomName.trim() || !!byomBusy || (byomTemplateCheck && !byomTemplateCheck.ok)}
                        title="Copy the folder into Flint's model cache"
                      >
                        {byomBusy === "copy" ? "Copying…" : "Copy into Flint"}
                      </button>
                      <button
                        type="button"
                        class="secondary"
                        onclick={() => runByomImport("link")}
                        disabled={!byomReport?.ok || !byomName.trim() || !!byomBusy || !byomReport?.detected?.hasInferenceModel}
                        title={byomReport && !byomReport.detected?.hasInferenceModel
                          ? "Linking cannot add the missing inference_model.json, because the folder is never written to. Copy instead."
                          : "Register the folder where it is, without copying it"}
                      >
                        {byomBusy === "link" ? "Linking…" : "Link in place"}
                      </button>
                      <button type="button" class="secondary" onclick={() => { byomOpen = false; resetByom(); }}>Cancel</button>
                    </div>
                  </div>
                </div>
              {/if}

              {#if templateEditAlias}
                <div
                  class="model-modal-overlay"
                  role="presentation"
                  onclick={() => { templateEditAlias = null; templateEdit = null; }}
                  onkeydown={(e) => { if (e.key === 'Escape') { templateEditAlias = null; templateEdit = null; } }}
                >
                  <div
                    class="model-modal byom-modal"
                    role="dialog"
                    aria-modal="true"
                    aria-label={`Prompt template for ${templateEditAlias}`}
                    tabindex="-1"
                    onclick={(e) => e.stopPropagation()}
                    onkeydown={(e) => { if (e.key === 'Escape') { templateEditAlias = null; templateEdit = null; } }}
                  >
                    <div class="modal-header">
                      <h3>Prompt template — {templateEditAlias}</h3>
                      <button type="button" aria-label="Close" onclick={() => { templateEditAlias = null; templateEdit = null; }}><Icon name="x" size={14} /></button>
                    </div>
                    <div class="modal-body">
                      {#if templateEditError}
                        <pre class="error-guidance">{templateEditError}</pre>
                      {/if}
                      {#if templateEdit}
                        {#if templateEditSource}
                          <p class="small muted">Current source: {templateEditSource}</p>
                        {/if}
                        <div class="byom-row">
                          <label for="tpl-preset">Start from</label>
                          <select
                            id="tpl-preset"
                            onchange={(e) => {
                              const key = (e.currentTarget as HTMLSelectElement).value;
                              const preset = templateEditPresets[key];
                              if (preset?.template) templateEdit = { ...preset.template };
                            }}
                          >
                            <option value="" selected disabled>Choose a family…</option>
                            {#each Object.entries(templateEditPresets) as [key, preset]}
                              <option value={key}>{(preset as any).label}</option>
                            {/each}
                          </select>
                        </div>
                        {#each TEMPLATE_ROLES as role}
                          <div class="byom-tpl-field">
                            <label for={`tpl-${role}`}>{role}</label>
                            <textarea id={`tpl-${role}`} rows="2" bind:value={templateEdit[role]}></textarea>
                          </div>
                        {/each}
                        {#if templateEditCheck && !templateEditCheck.ok}
                          <ul class="byom-errors">
                            {#each templateEditCheck.errors as err}<li>{err}</li>{/each}
                          </ul>
                        {:else if templateEditCheck?.warnings?.length}
                          <ul class="byom-warnings">
                            {#each templateEditCheck.warnings as w}<li>{w}</li>{/each}
                          </ul>
                        {/if}
                        <p class="small muted">
                          Reload the model after saving — a loaded model keeps the template it started with.
                        </p>
                      {/if}
                    </div>
                    <div class="modal-footer byom-footer">
                      <button
                        type="button"
                        onclick={saveTemplateEdit}
                        disabled={!templateEdit || templateEditSaving || (templateEditCheck && !templateEditCheck.ok)}
                      >
                        {templateEditSaving ? "Saving…" : "Save template"}
                      </button>
                      <button type="button" class="secondary" onclick={() => { templateEditAlias = null; templateEdit = null; }}>Cancel</button>
                    </div>
                  </div>
                </div>
              {/if}

              {#if modelDetailsAlias}
                {@const detailModel = state.models.find((m: any) => m.alias === modelDetailsAlias)}
                {#if detailModel}
                  {@const tryIt = tryItAvailability(detailModel, { benchmarkActive: benchmarkRunInFlight, selfTestActive: endpointSelfTestBusy })}
                  {@const tryItVariants = cachedTryItVariantIds(detailModel)}
                  <div
                    class="model-modal-overlay"
                    role="presentation"
                    onclick={() => (modelDetailsAlias = null)}
                    onkeydown={(e) => { if (e.key === 'Escape') modelDetailsAlias = null; }}
                  >
                    <div
                      class="model-modal"
                      role="dialog"
                      aria-modal="true"
                      aria-label={`${detailModel.alias} details`}
                      tabindex="-1"
                      onclick={(e) => e.stopPropagation()}
                      onkeydown={(e) => { if (e.key === 'Escape') modelDetailsAlias = null; }}
                    >
                      <div class="modal-header">
                        <h3>{detailModel.alias}</h3>
                        <button type="button" aria-label="Close model details" onclick={() => (modelDetailsAlias = null)}><Icon name="x" size={14} /></button>
                      </div>
                      <div class="modal-body model-detail-grid">
                        <div><strong>Task:</strong> {(detailModel as any).task || (detailModel as any).info?.task || "Unknown"}</div>
                        <div><strong>Family:</strong> {(detailModel as any).family || (detailModel as any).info?.family || "Unknown"}</div>
                        <div><strong>Size:</strong> {formatSizeLabel(detailModel)}</div>
                        <div><strong>Estimated memory:</strong> {estimateMemoryRequirement(detailModel)}</div>
                        <div><strong>Updated:</strong> {formatModelUpdated(detailModel)}</div>
                        <div><strong>Context (catalog):</strong> {formatContextLength(detailModel)}</div>
                        <div>
                          <strong>Tool calling (catalog):</strong>
                          {detailModel.supportsToolCalling === true
                            ? "Declared supported"
                            : detailModel.supportsToolCalling === false
                              ? "Declared unsupported"
                              : "Unknown"}
                        </div>
                        <div>
                          <strong>Flint-verified:</strong>
                          {#if lastFlintVerified}
                            {@const verifiedRows = (lastFlintVerified.aliases ?? []).filter((row) =>
                              catalogModelForEndpointId(state.models, row.modelId)?.alias === detailModel.alias)}
                            {#if verifiedRows.length}
                              {#each verifiedRows as row}
                                <div>
                                  {row.modelId}:
                                  {#if row.kind === "embed"}
                                    embeddings {row.embeddings ? "yes" : "no"}
                                  {:else if row.kind === "speech"}
                                    speech {row.speech ? "yes" : "no"}
                                  {:else}
                                    chat {row.chat ? "yes" : "no"} ·
                                    stream {row.stream ? "yes" : "no"} ·
                                    tools {row.tools}
                                  {/if}
                                </div>
                              {/each}
                              <span class="muted small">{new Date(lastFlintVerified.ranAt).toLocaleString()}</span>
                            {:else}
                              Not verified in this session — Diagnostics → Test local endpoint
                            {/if}
                          {:else}
                            Not verified in this session — Diagnostics → Test local endpoint
                          {/if}
                        </div>
                        <div><strong>Downloaded artifact:</strong> {detailModel.isCached ? "Model weights" : "Not downloaded"}</div>
                        <div><strong>Downloaded at:</strong> {formatMetaTimestamp(modelRuntimeMeta[detailModel.alias]?.downloadedAt)}</div>
                        <div><strong>Last used acceleration:</strong> {modelRuntimeMeta[detailModel.alias]?.lastUsedAcceleration || "Unknown"}</div>
                        <div>
                          <strong>Compatible updates:</strong>
                          {(detailModel as any).updates?.length || 0}
                        </div>
                        <div>
                          <strong>Published builds:</strong>
                          <span class="meta-badges">
                            {#each publishedAccelerationLabels(detailModel.variants) as accel}
                              <span class="meta-badge">{accel}</span>
                            {:else}
                              <span class="meta-badge">Unknown</span>
                            {/each}
                          </span>
                        </div>
                        <div>
                          <strong>Capabilities:</strong>
                          {#if normalizeCapabilities(detailModel).length}
                            <span class="meta-badges">
                              {#each normalizeCapabilities(detailModel) as cap}
                                <span class="meta-badge">{cap}</span>
                              {/each}
                            </span>
                          {:else}
                            Unknown
                          {/if}
                        </div>
                        <div><strong>Acceleration fit:</strong> {describeAccelerationFit(detailModel, selectedAccelerationPreference)}</div>
                        <div>
                          <strong>Description:</strong>
                          {getShortModelDescription(detailModel)}
                        </div>
                        {#if hostPlatform === "macos"}
                          <div class="small">
                            macOS note: Apple GPU acceleration depends on CoreML/Metal provider availability in your local runtime.
                          </div>
                        {/if}
                        {#if tryIt.kind}
                          {#key detailModel.alias}
                            <NonGenerativeTryIt
                              kind={tryIt.kind}
                              modelAlias={detailModel.alias}
                              cachedVariantIds={tryItVariants}
                              disabledReason={tryIt.disabledReason}
                              onRank={(model, variantId, request) => runTryItPoolMutation(() => rankCandidates(model, request, variantId))}
                              onDecide={(model, variantId, request) => runTryItPoolMutation(() => decide(model, request, variantId))}
                            />
                          {/key}
                        {/if}
                      </div>
                      <div class="modal-footer">
                        <span class="small">
                          Memory and acceleration values are guidance estimates for local planning.
                        </span>
                      </div>
                    </div>
                  </div>
                {/if}
              {/if}
            {/if}
          {/if}
        </div>
      {:else if currentView === "chat"}
        <svelte:boundary onerror={(error) => reportViewRenderFailure("Playground (Chat)", error)}>
        <div class="view chat-view">
          <div class="playground-subnav" role="group" aria-label="Playground mode">
            <button type="button" class:active={currentView === "chat"} aria-pressed={currentView === "chat"} onclick={() => (currentView = "chat")}>Chat</button>
            <button type="button" class:active={currentView === "audio"} aria-pressed={currentView === "audio"} onclick={() => (currentView = "audio")}>Voice</button>
          </div>
          <div class="chat-container">
            <ConversationSidebar
              {conversations}
              {currentConversationId}
              collapsed={conversationListCollapsed}
              onToggleCollapsed={() => {
                conversationListCollapsed = !conversationListCollapsed;
                persistChat();
              }}
              onNewChat={createNewConversation}
              onSelectConversation={selectConversation}
              onDeleteConversation={deleteConversation}
              onExport={exportConversations}
              {exportBusy}
            />

            <div class="chat-main">
              {#if chatBlockedByLoadedSTT}
                <div class="notice" style="margin: 12px; padding: 12px;">
                  <strong>{loadedAudioModel?.alias}</strong> is currently active for audio transcription.
                  Text chat is temporarily disabled. Load a chat model from the Models view to continue.
                </div>
              {:else if chatModelUnavailable}
                <div class="notice" style="margin: 12px; padding: 12px;">
                  This conversation used <strong>{selectedModelAlias}</strong>, which is not
                  installed on this computer. Download it from the Models view, or pick another
                  model above — the choice is saved to this conversation.
                </div>
              {:else if !selectedModelSupportsChat}
                <div class="notice" style="margin: 12px; padding: 12px;">
                  <strong>{selectedModelAlias}</strong> is an STT/audio-only model and does not support chat completions.
                  Use Playground → Voice or select a chat model from the Models view.
                </div>
              {/if}
              <div class="chat-header">
                <div class="chat-header-left">
                  <h2>Chat</h2>
                  <label class="chat-model-picker">
                    <span class="chat-model-label">Model</span>
                    <select
                      value={selectedModelAlias}
                      disabled={isStreaming || chatPickerModels.length === 0}
                      class:unavailable={chatModelUnavailable}
                      title="Model used for this chat. Loaded models are preferred; choosing an unloaded model will load it."
                      onchange={(e) => setChatModel((e.currentTarget as HTMLSelectElement).value)}
                    >
                      {#if chatModelUnavailable}
                        <!-- Rendered independently of the list: with no installed chat models at
                             all the picker would otherwise drop the conversation's stored choice
                             and show a blank selection for a model it still intends to use. -->
                        <option value={selectedModelAlias} disabled>
                          {selectedModelAlias} (not installed)
                        </option>
                      {:else if chatPickerModels.length === 0}
                        <option value="">No chat models available</option>
                      {:else if !selectedModelAlias}
                        <option value="">Select model…</option>
                      {/if}
                      {#each chatPickerModels as m (m.alias)}
                        <option value={m.alias}>
                          {m.alias}{m.isLoaded ? "" : " (not loaded)"}
                        </option>
                      {/each}
                    </select>
                  </label>
                </div>
                <div class="chat-header-actions">
                  <label
                    class="chat-web-search"
                    title={webToolsCallingUnsupported
                      ? "This model does not report tool calling."
                      : modelCannotUseWebTools(selectedModelAlias)
                        ? "Gemma 4 cannot use web search until an upstream fix. This chat answers without it."
                        : "Let the model search the public web and read allowed pages for this conversation. The first search still asks you to allow it."}
                  >
                    <input
                      id="web-tools-enabled"
                      type="checkbox"
                      checked={webToolsEnabled}
                      onchange={(event) =>
                        commitChatSettings({
                          webToolsEnabled: (event.currentTarget as HTMLInputElement).checked,
                        })}
                      disabled={isStreaming || webToolsCallingUnsupported}
                    />
                    Web search
                  </label>
                  <button
                    type="button"
                    class="compact-btn full-thread-btn"
                    onclick={() => commitChatSettings({ showFullHistory: !showFullHistory })}
                    title="Toggle between compact (recommended for inference) and full uncondensed thread"
                  >
                    {#if showFullHistory}<Icon name="scroll" size={13} /> Compact{:else}<Icon name="book" size={13} /> Full thread{/if}
                  </button>

                  {#if chatMessages.length > contextTurns * 2 + 4}
                    <button
                      type="button"
                      class="compact-btn"
                      title="Mark older messages as condensed (they stay in full thread view)"
                      onclick={() => {
                        // Non-destructive: mark old non-pinned as condensed instead of deleting
                        const keep = contextTurns * 2;
                        const toCondense = chatMessages.slice(0, -keep).filter((m: any) => !m.pinned && !m.isSummary);
                        toCondense.forEach((m: any) => { m.condensed = true; });
                        chatMessages = [...chatMessages];
                        statusMessage = `Older messages condensed (view full thread to read them)`;
                      }}
                    >
                      Condense old
                    </button>
                    <span
                      class="disabled-tip"
                      title={benchmarkRunInFlight
                        ? "Disabled while a benchmark run is active."
                        : isSummarizing
                          ? "A summarization is already in progress."
                          : "Use the model to summarize older turns into a compact memory note. Allows continuing long chats efficiently."}
                    >
                      <button
                        type="button"
                        class="compact-btn summarize-btn"
                        title={benchmarkRunInFlight
                          ? "Disabled while a benchmark run is active."
                          : isSummarizing
                            ? "A summarization is already in progress."
                            : "Use the model to summarize older turns into a compact memory note. Allows continuing long chats efficiently."}
                        disabled={isStreaming || benchmarkRunInFlight || isSummarizing}
                        onclick={() => compactConversationWithSummary(Math.max(4, Math.floor(contextTurns / 2)))}
                      >
                        Summarize &amp; Compact
                      </button>
                    </span>
                  {/if}
                  <span
                    class="copy-as-code disabled-tip"
                    title={chatMessages.some((m: any) => m.role === "user")
                      ? `Copy the visible conversation as a runnable request against Flint's OpenAI-compatible endpoint. ${SNIPPET_REPLAY_LIMITATION}`
                      : "Send a message first."}
                  >
                    <select
                      aria-label="Request language"
                      bind:value={snippetLanguage}
                    >
                      {#each SNIPPET_LANGUAGES as lang}<option value={lang.id}>{lang.label}</option>{/each}
                    </select>
                    <button
                      type="button"
                      class="compact-btn"
                      disabled={!chatMessages.some((m: any) => m.role === "user")}
                      onclick={copyRequestAsCode}
                    >Copy as code</button>
                  </span>
                  <button
                    onclick={() => (currentView = "models")}
                    class="secondary small"
                    title="Open the model catalog"
                  >Catalog</button>
                </div>
              </div>

              <div class="messages" bind:this={messagesContainer}>
                {#if chatMessages.length === 0}
                  <div class="empty-state-card empty-chat-card">
                    {#if !selectedModelAlias}
                      <h3>No chat model selected</h3>
                      <p>Load a chat-capable model, then pick it here — or open the catalog to download one.</p>
                      <div class="empty-state-actions">
                        <button type="button" onclick={() => (currentView = "models")}>Open Models</button>
                        {#if chatPickerModels.length > 0}
                          <button
                            type="button"
                            class="secondary"
                            onclick={() => setChatModel(chatPickerModels[0].alias)}
                          >Use {chatPickerModels[0].alias}</button>
                        {/if}
                      </div>
                    {:else if chatModelUnavailable}
                      <h3>This conversation's model isn't installed</h3>
                      <p><strong>{selectedModelAlias}</strong> is not available on this computer. Download it, or choose another model in the header — the choice is saved to this conversation.</p>
                      <button type="button" onclick={() => (currentView = "models")}>Open Models</button>
                    {:else if chatBlockedByLoadedSTT || !selectedModelSupportsChat}
                      <h3>Chat isn’t available with the current model</h3>
                      <p>Switch to a chat-capable model from the catalog (STT-only models stay on Playground → Voice).</p>
                      <button type="button" onclick={() => (currentView = "models")}>Open Models</button>
                    {:else}
                      <h3>Start a conversation</h3>
                      <p><strong>{selectedModelAlias}</strong> is ready locally. Type below — nothing leaves your machine by default.</p>
                      <button
                        type="button"
                        class="secondary"
                        onclick={() => {
                          const el = document.querySelector(".chat-input textarea, .chat-input input, textarea.chat-textarea") as HTMLElement | null;
                          el?.focus();
                        }}
                      >Focus message box</button>
                    {/if}
                  </div>
                {:else}
                  <!--
                    Keyed by message identity, not position. An unkeyed each reuses the item
                    effect for whatever message later occupies the index, and a boundary only
                    leaves its failed state when it is reset or its effect is destroyed — so an
                    index key would keep showing the error for an unrelated message after a
                    conversation switch. `idx:` prefixes the positional fallback so a message
                    without an id can never collide with another message's numeric id.
                  -->
                  {#each chatMessages as msg, i (msg.id ?? `idx:${i}`)}
                    {#if showFullHistory || !msg.condensed || msg.isSummary}
                      <div class="message {msg.role}" class:summary={!!msg.isSummary} class:pinned={!!msg.pinned} class:condensed={msg.condensed && !showFullHistory}>
                        <div class="role">
                          {#if msg.isSummary}<Icon name="note" size={15} />{:else if msg.role === "user"}<Icon name="user" size={15} />{:else}<Icon name="bot" size={15} />{/if}
                          {#if msg.role !== 'system'}
                            <button
                              type="button" aria-label={msg.pinned ? "Unpin message" : "Pin message"}
                              class="pin-btn"
                              class:pinned={!!msg.pinned}
                              title={msg.pinned ? "Unpin (this message will be subject to normal trimming)" : "Pin this message — it will always be included in context"}
                              onclick={() => {
                                msg.pinned = !msg.pinned;
                                chatMessages = [...chatMessages]; // force update
                              }}
                            >
                              <Icon name={msg.pinned ? "pin" : "pin-off"} size={13} />
                            </button>
                          {/if}
                        </div>
                        <div class="content">
                          {#if msg.isSummary}
                            <div class="summary-label">Conversation memory</div>
                          {/if}
                          {#if msg.condensed && !showFullHistory}
                            <div class="condensed-hint">(condensed — switch to full thread to read)</div>
                          {/if}
                          <!--
                            Per-message boundary. A message that always fails to render is the
                            case the view-level boundary cannot recover from: retrying re-renders
                            the same saved message, so the Playground would fail again on every
                            attempt and on every restart. Isolating each message keeps the rest
                            of the thread, the composer, and Stop usable, and confines the damage
                            to the one message that caused it.
                          -->
                          <svelte:boundary
                            onerror={(error) => reportMessageRenderFailure(msg.id ?? i, error)}
                          >
                            <MessageRenderer
                              content={msg.content}
                              webAudit={msg.webAudit}
                              createdAt={msg.createdAt}
                              timestampNow={messageTimestampNow}
                              previewImagePartIndexes={chatImagePreviewPartIndexes[i] ?? []}
                              role={msg.role}
                              isStreaming={isStreaming && msg.id === activeStreamAssistantId}
                              assumeReasoning={currentModelTags.includes("reasoning")}
                              prefilledThink={replyUsesPrefilledThink({
                                stamped: msg.prefilledThink === true,
                                isError: msg.isError === true,
                              })}
                              messageKey={`${threadLoadedFor}:${msg.id ?? i}`}
                            />
                            {#snippet failed(error, reset)}
                              <div class="message-render-error" role="note">
                                This message could not be displayed.
                                <span class="small">{formatErrorDetail(error)}</span>
                                <span class="small">
                                  The message itself was not changed by this failure, and the rest
                                  of the conversation is still usable.
                                </span>
                                <!--
                                  Streaming replaces this message in place, so its key does not
                                  change and the boundary stays failed for the rest of the reply.
                                  Retry re-renders whatever is stored now, which is how a message
                                  that failed mid-stream becomes readable once it is complete.
                                -->
                                <button type="button" class="link-btn" onclick={reset}>
                                  Try this message again
                                </button>
                              </div>
                            {/snippet}
                          </svelte:boundary>
                        </div>
                      </div>
                    {/if}
                  {/each}
                {/if}
                {#if isStreaming}
                  <div class="message assistant streaming">
                    <div class="role"><Icon name="bot" size={15} /></div>
                    <div class="content">
                      <span class="typing-indicator"></span>
                    </div>
                  </div>
                {/if}
              </div>

              {#snippet personaControl()}
              <!-- Persona selector (replaces direct system prompt input) -->
              <div class="persona-control">
                {#if currentPersonaName}
                  <span class="persona-chip" title="Active persona">{currentPersonaName}</span>
                {/if}
                <button
                  type="button"
                  class="persona-btn"
                  title="Choose persona (system prompt preset)"
                  disabled={isStreaming}
                  bind:this={personaBtnEl}
                  onclick={() => {
                    const next = !showPersonaMenu;
                    showPersonaMenu = next;
                    if (next) queueMicrotask(positionPersonaMenu);
                  }}
                >
                  <Icon name="masks" size={16} label="Choose persona" />
                </button>

                {#if showPersonaMenu}
                  <div
                    class="persona-menu"
                    class:up={personaMenuDirection === 'up'}
                    role="menu"
                    tabindex="-1"
                    style="position: fixed; top: {personaMenuPos.top}px; left: {personaMenuPos.left}px;"
                  >
                    <div class="persona-menu-header">
                      Choose persona
                      <span class="hint">({currentModelTags.join(", ")} model)</span>
                    </div>
                    <div class="persona-menu-items">
                      {#each sortedPersonasForUI as p (p.id)}
                        <button
                          type="button"
                          class="persona-item"
                          class:matches={scorePersonaForModel(p, currentModelTags) > 1.5}
                          onclick={() => {
                            commitChatSettings({ systemPrompt: p.prompt });
                            showPersonaMenu = false;
                            statusMessage = `Persona: ${p.name}`;
                          }}
                        >
                          <span class="p-name">{p.name}</span>
                          {#if p.description}
                            <span class="p-desc">{p.description}</span>
                          {/if}
                          {#if p.tags?.length}
                            <span class="p-tags">{p.tags.join(" ")}</span>
                          {/if}
                        </button>
                      {/each}
                    </div>
                    <div class="persona-menu-footer">
                      <button type="button" class="manage-link" onclick={() => { showPersonaMenu = false; showPersonaManager = true; }}>
                        Manage personas…
                      </button>
                    </div>
                  </div>
                {/if}
              </div>
              {/snippet}

              {#snippet generationSettings()}
              <!-- Context management -->
              <div class="context-control">
                <label for="ctx-select" title={`How many recent turns are sent with the next message (${MIN_CONTEXT_TURNS}-${MAX_CONTEXT_TURNS})`}>Context</label>
                <span class="context-range-bound">{MIN_CONTEXT_TURNS}</span>
                <input
                  type="range"
                  id="ctx-select"
                  min={MIN_CONTEXT_TURNS}
                  max={MAX_CONTEXT_TURNS}
                  step="1"
                  value={clampContextTurns(contextTurns)}
                  oninput={(e) => {
                    contextTurns = Number((e.currentTarget as HTMLInputElement).value);
                  }}
                  onchange={(e) =>
                    commitChatSettings({
                      contextTurns: Number((e.currentTarget as HTMLInputElement).value),
                    })}
                  title={`Keep last N turns (${MIN_CONTEXT_TURNS}-${MAX_CONTEXT_TURNS}). Model context: ${currentModelContextLength ? currentModelContextLength + ' tokens' : 'unknown'}. Lower = faster & lower energy.`}
                  disabled={isStreaming}
                />
                <span class="context-range-bound">{MAX_CONTEXT_TURNS}</span>
                <span class="context-turns-value">{clampContextTurns(contextTurns)} turns</span>
                <span
                  class="context-estimate"
                  title="Rough token count for this turn. Smaller means a faster, cheaper reply."
                >
                  ~{estimatedContextTokens} tokens
                  {#if contextUsagePercent !== null}
                    <span class="usage-pct" class:high={contextUsagePercent > 70}>({contextUsagePercent}%)</span>
                  {/if}
                </span>
                {#if currentModelContextLength}
                  <span class="context-model-info" title="Model's reported context window">
                    / ~{Math.round(currentModelContextLength / 1024)}k
                  </span>
                  {#if recommendedMaxTurns && Math.abs(contextTurns - recommendedMaxTurns) > 1}
                    <button
                      type="button"
                      class="recommend-btn"
                      onclick={applyRecommendedContext}
                      title={`Use recommended ${recommendedMaxTurns} turns for this model`}
                    >Recommended: {recommendedMaxTurns}</button>
                  {/if}
                {/if}

                <!-- Usage meter -->
                {#if contextUsagePercent !== null}
                  <div class="context-meter" title="Approximate % of model context used by current trimmed history">
                    <div class="meter-bar">
                      <div
                        class="meter-fill"
                        style="width: {contextUsagePercent}%"
                        class:warn={contextUsagePercent > 70}
                        class:danger={contextUsagePercent > 85}
                      ></div>
                    </div>
                  </div>
                  {#if contextUsagePercent > 70}
                    <span class="context-warn" title="High context usage may slow responses and use more power. Consider trimming, summarizing, or lowering turns.">
                      <Icon name="warning" size={13} /> High
                    </span>
                  {/if}
                {/if}
              </div>

              <div class="web-tools-control">
                {#if storedWebConsent.searchForever || storedWebConsent.domainsForever.length > 0 || sessionWebConsent.search || sessionWebConsent.allUrlsByConversation.size > 0 || sessionWebConsent.domains.size > 0}
                  <button type="button" class="small secondary" onclick={forgetWebApprovals}>
                    Ask again for search and sites
                  </button>
                  <span>This does not clear the blocklist or the new-chat default.</span>
                {/if}
              </div>

              <!-- Generation parameters: how sampling settings affect model output -->
              <div class="genparams-panel">
                    <label for="genparams-temperature" title="Higher = more varied output (0-2)">Temperature</label>
                    <input
                      type="range"
                      id="genparams-temperature"
                      min="0"
                      max="2"
                      step="0.05"
                      value={temperature}
                      oninput={(e) => {
                        temperature = Number((e.currentTarget as HTMLInputElement).value);
                      }}
                      onchange={(e) =>
                        commitChatSettings({
                          temperature: Number((e.currentTarget as HTMLInputElement).value),
                        })}
                      disabled={isStreaming}
                    />
                    <span class="genparams-value">{temperature.toFixed(2)}</span>

                    <label for="genparams-maxtokens" title="Maximum tokens generated per reply. This does not change how much memory the loaded model uses.">Max tokens</label>
                    <input
                      type="number"
                      id="genparams-maxtokens"
                      min="1"
                      step="1"
                      value={maxTokens}
                      oninput={(e) => {
                        const value = Number((e.currentTarget as HTMLInputElement).value);
                        if (Number.isInteger(value) && value > 0) maxTokens = value;
                      }}
                      onchange={(e) => {
                        const value = Number((e.currentTarget as HTMLInputElement).value);
                        if (Number.isInteger(value) && value > 0) {
                          commitChatSettings({ maxTokens: value });
                        } else {
                          e.currentTarget.value = String(maxTokens);
                        }
                      }}
                      disabled={isStreaming}
                    />
                    {#if modelPrefillsThink(selectedModelAlias)}
                      <span class="genparams-note">This model reasons before it answers. The ceiling starts at 8192. Raising Max tokens does not load more of the model into memory.</span>
                    {/if}

                    <label for="genparams-topp" title="Nucleus sampling threshold (0-1]">Top-p</label>
                    <input
                      type="range"
                      id="genparams-topp"
                      min="0.01"
                      max="1"
                      step="0.01"
                      value={topP}
                      oninput={(e) => {
                        topP = Number((e.currentTarget as HTMLInputElement).value);
                      }}
                      onchange={(e) =>
                        commitChatSettings({
                          topP: Number((e.currentTarget as HTMLInputElement).value),
                        })}
                      disabled={isStreaming}
                    />
                    <span class="genparams-value">{topP.toFixed(2)}</span>

                    <label for="genparams-topk" title="Restrict sampling to the top K candidate tokens">Top-k</label>
                    <input
                      type="number"
                      id="genparams-topk"
                      min="1"
                      step="1"
                      value={topK}
                      oninput={(e) => {
                        const value = Number((e.currentTarget as HTMLInputElement).value);
                        if (Number.isInteger(value) && value > 0) topK = value;
                      }}
                      onchange={(e) => {
                        const value = Number((e.currentTarget as HTMLInputElement).value);
                        if (Number.isInteger(value) && value > 0) {
                          commitChatSettings({ topK: value });
                        } else {
                          e.currentTarget.value = String(topK);
                        }
                      }}
                      disabled={isStreaming}
                    />

                    <label for="genparams-freqpenalty" title="Foundry Local does not support nonzero frequency penalties; set this to 0 before sending.">Frequency penalty</label>
                    <input
                      type="range"
                      id="genparams-freqpenalty"
                      min="-2"
                      max="2"
                      step="0.1"
                      value={frequencyPenalty}
                      oninput={(e) => {
                        frequencyPenalty = Number((e.currentTarget as HTMLInputElement).value);
                      }}
                      onchange={(e) =>
                        commitChatSettings({
                          frequencyPenalty: Number((e.currentTarget as HTMLInputElement).value),
                        })}
                      disabled={isStreaming}
                    />
                    <span class="genparams-value">{frequencyPenalty.toFixed(1)}</span>

                    <label for="genparams-prespenalty" title="Penalize tokens that have already appeared at all (-2 to 2)">Presence penalty</label>
                    <input
                      type="range"
                      id="genparams-prespenalty"
                      min="-2"
                      max="2"
                      step="0.1"
                      value={presencePenalty}
                      oninput={(e) => {
                        presencePenalty = Number((e.currentTarget as HTMLInputElement).value);
                      }}
                      onchange={(e) =>
                        commitChatSettings({
                          presencePenalty: Number((e.currentTarget as HTMLInputElement).value),
                        })}
                      disabled={isStreaming}
                    />
                    <span class="genparams-value">{presencePenalty.toFixed(1)}</span>

                    <label for="genparams-seed" title="Fixed sampling seed for reproducible output; leave blank for non-deterministic generation">Seed</label>
                    <input
                      type="number"
                      id="genparams-seed"
                      step="1"
                      placeholder="random"
                      value={randomSeed ?? ''}
                      oninput={(e) => {
                        const raw = (e.currentTarget as HTMLInputElement).value.trim();
                        if (raw === '') { randomSeed = null; return; }
                        const value = Number(raw);
                        if (Number.isSafeInteger(value)) randomSeed = value;
                      }}
                      onchange={(e) => {
                        const raw = (e.currentTarget as HTMLInputElement).value.trim();
                        if (raw === '') { commitChatSettings({ randomSeed: null }); return; }
                        const value = Number(raw);
                        if (Number.isSafeInteger(value)) {
                          commitChatSettings({ randomSeed: value });
                        } else {
                          e.currentTarget.value = randomSeed == null ? '' : String(randomSeed);
                        }
                      }}
                      disabled={isStreaming}
                    />
              </div>
              {/snippet}

              <div class="chat-controls">
                <!-- URL fetch chips: appear when the user types/pastes a URL -->
                {#if detectedUrls.length > 0 || pendingUrlFetches.length > 0}
                  <div class="url-fetch-bar">
                    {#each detectedUrls as url (url)}
                      <span class="url-chip detected">
                        <span class="chip-label" title={url}>{new URL(url).hostname}</span>
                        <button type="button" onclick={() => queueUrlFetch(url)} title="Fetch this page as context">
                          <Icon name="download" size={11} /> Fetch
                        </button>
                        <button type="button" class="chip-dismiss" onclick={() => dismissDetectedUrl(url)} title="Dismiss">
                          <Icon name="x" size={10} />
                        </button>
                      </span>
                    {/each}
                    {#each pendingUrlFetches.filter(f => f.status !== 'error' || !f.error?.includes('dismissed')) as fetch (fetch.url)}
                      <span
                        class="url-chip"
                        class:fetching={fetch.status === 'fetching'}
                        class:done={fetch.status === 'done'}
                        class:error={fetch.status === 'error'}
                        title={fetch.url}
                      >
                        {#if fetch.status === 'pending'}
                          <span class="chip-label">{new URL(fetch.url).hostname}</span>
                          <button type="button" onclick={() => executeFetch(fetch.url)} disabled={isFetchingUrl} title="Fetch now">
                            <Icon name="download" size={11} /> Fetch
                          </button>
                        {:else if fetch.status === 'fetching'}
                          <Icon name="loader" size={11} class="spin" />
                          <span class="chip-label">Fetching {new URL(fetch.url).hostname}…</span>
                        {:else if fetch.status === 'done'}
                          <Icon name="check" size={11} />
                          <span class="chip-label" title={fetch.title || fetch.url}>{fetch.title || new URL(fetch.url).hostname}</span>
                          <span class="chip-meta">{Math.round((fetch.text?.length ?? 0) / 1000)}k chars</span>
                        {:else}
                          <Icon name="warning" size={11} />
                          <span class="chip-label chip-error" title={fetch.error}>{new URL(fetch.url).hostname} failed</span>
                        {/if}
                        <button type="button" class="chip-dismiss" onclick={() => removeUrlFetch(fetch.url)} title="Remove">
                          <Icon name="x" size={10} />
                        </button>
                      </span>
                    {/each}
                    {#if pendingUrlFetches.some(f => f.status === 'done')}
                      <span class="url-fetch-hint">Context will be injected on send</span>
                    {/if}
                  </div>
                {/if}

                {#if isVisionModel}
                  {#if attachedImages.length > 0}
                    <div class="vision-attach">
                      <div class="image-strip">
                        {#each attachedImages as img, i (i)}
                          <span class="thumb">
                            <img src={img} alt="attached" />
                            <button type="button" onclick={() => removeImage(i)} class="mini" title="Remove image">
                              <Icon name="x" size={10} />
                            </button>
                          </span>
                        {/each}
                      </div>
                      <button type="button" onclick={clearImages} class="mini" disabled={isStreaming}>Clear all</button>
                    </div>
                  {/if}
                {/if}
              </div>

              <input
                bind:this={textFileInput}
                id="chat-file-input"
                type="file"
                multiple
                class="visually-hidden"
                tabindex="-1"
                aria-hidden="true"
                disabled={isStreaming || composerAttachmentsFull}
                onchange={onTextFilesSelected}
              />

              {#if !selectedModelAlias && !chatBlockedByLoadedSTT}
                <div class="notice" style="margin-bottom: 8px;">
                  <p><strong>No chat model loaded.</strong> Open Models, download a chat-capable model, then Load &amp; Chat.</p>
                  <button type="button" class="small" onclick={() => (currentView = "models")}>Open Models</button>
                </div>
              {/if}

              {#if isDictating || dictationInterim}
                <div class="dictation-preview">
                  <span class="dictation-indicator" class:pulsing={isDictating}><Icon name="mic" size={14} /></span>
                  {#if dictationInterim}
                    <span class="dictation-interim">{dictationInterim}</span>
                  {:else}
                    <span class="dictation-hint">Listening…</span>
                  {/if}
                </div>
              {/if}

              {#if attachedTextFiles.length > 0}
                <div class="file-attachment-strip" aria-label="Attached text and code files">
                  {#each attachedTextFiles as part, index (`${part.file.name}-${index}`)}
                    <span class="file-attachment-chip" title={`${part.file.text.length.toLocaleString()} characters`}>
                      <Icon name="folder" size={14} />
                      <span>{part.file.name}</span>
                      <button
                        type="button"
                        class="mini"
                        onclick={() => removeTextAttachment(index)}
                        aria-label={`Remove ${part.file.name}`}
                        disabled={isStreaming}
                      >×</button>
                    </span>
                  {/each}
                  <button type="button" class="link-btn" onclick={clearTextAttachments} disabled={isStreaming}>
                    Clear files
                  </button>
                </div>
              {/if}
              {#if attachmentNotice}
                <div class="attachment-warning" role="status">{attachmentNotice}</div>
              {:else if textAttachmentProcessingCount > 0}
                <div class="attachment-warning" role="status">
                  Preparing {textAttachmentProcessingCount} text or code file{ textAttachmentProcessingCount === 1 ? "" : "s" }…
                </div>
              {/if}

              <form class="chat-input" onsubmit={sendMessage} ondrop={handleDrop} ondragover={handleDragOver} ondragenter={handleDragOver}>
                {#if benchmarkRunInFlight}
                  <div style="width:100%; padding: 8px; font-size:0.8rem; color:var(--muted);">
                    Chat is disabled while a benchmark run is active.
                  </div>
                {:else if chatBlockedByLoadedSTT}
                  <div style="width:100%; padding: 8px; font-size:0.8rem; color:var(--muted);">
                    Text chat is disabled while STT model <strong>{loadedAudioModel?.alias}</strong> is active.
                  </div>
                {:else if !selectedModelSupportsChat}
                  <div style="width:100%; padding: 8px; font-size:0.8rem; color:var(--muted);">Chat disabled for current model.</div>
                {/if}
                <div class="chat-input-left">
                  {@render personaControl()}
                  <button
                    type="button"
                    class="file-attach-btn"
                    onclick={() => textFileInput?.click()}
                    title="Attach files"
                    aria-label="Attach files"
                    disabled={isStreaming || composerAttachmentsFull}
                  >
                    <Icon name="folder" size={16} />
                  </button>
                  {#if isVisionModel}
                    <button
                      type="button"
                      class="image-attach-btn"
                      class:at-limit={attachedImages.length >= MAX_ATTACHED_IMAGES}
                      onclick={attachImage}
                      disabled={isStreaming || imageProcessingCount > 0 || attachedImages.length >= MAX_ATTACHED_IMAGES}
                      title={attachedImages.length >= MAX_ATTACHED_IMAGES
                        ? `Maximum of ${MAX_ATTACHED_IMAGES} images attached`
                        : `Attach images (${attachedImages.length} of ${MAX_ATTACHED_IMAGES} attached)`}
                      aria-label={attachedImages.length >= MAX_ATTACHED_IMAGES
                        ? `Maximum of ${MAX_ATTACHED_IMAGES} images attached`
                        : `Attach images, ${attachedImages.length} of ${MAX_ATTACHED_IMAGES} attached`}
                    >
                      {#if imageProcessingCount > 0}
                        <Icon name="loader" size={14} class="spin" />
                      {:else}
                        <Icon name="camera" size={14} />
                        {#if attachedImages.length >= MAX_ATTACHED_IMAGES}
                          <span class="image-limit-count">{attachedImages.length}/{MAX_ATTACHED_IMAGES}</span>
                        {/if}
                      {/if}
                    </button>
                  {/if}
                  <button
                    type="button"
                    class="dictation-btn"
                    class:active={isDictating}
                    onclick={toggleDictation}
                    title={isDictating ? "Stop dictation (finalizes transcript)" : "Dictate into chat (requires STT model)"} aria-label={isDictating ? "Stop dictation" : "Start dictation"}
                    disabled={isStreaming || (benchmarkRunInFlight && !isDictating)}
                  >
                    {#if isDictating}<Icon name="stop" size={14} />{:else}<Icon name="mic" size={14} />{/if}
                  </button>
                </div>
                <input
                  bind:value={chatInput}
                  placeholder={isDictating ? "Dictating… (click Stop to finish)" : "Type your message..."}
                  disabled={benchmarkRunInFlight || chatBlockedByLoadedSTT || !selectedModelSupportsChat || !canDispatchChat || isStreaming}
                  onkeydown={(e) => { if ((isMac ? e.metaKey : e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendMessage(e); } }}
                  onpaste={handlePaste}
                />
                <button
                  type="button"
                  class="composer-settings-btn"
                  onclick={() => (showGenParamsPanel = !showGenParamsPanel)}
                  title={showGenParamsPanel ? "Hide generation settings" : "Generation settings"}
                  aria-label={showGenParamsPanel ? "Hide generation settings" : "Generation settings"}
                  aria-expanded={showGenParamsPanel}
                  aria-controls="composer-settings-drawer"
                  disabled={isStreaming}
                >
                  <Icon name="settings" size={16} />
                </button>
                <button
                  type="submit"
                  aria-label="Send message"
                  disabled={benchmarkRunInFlight || chatBlockedByLoadedSTT || !selectedModelSupportsChat || (!chatInput.trim() && attachedImages.length === 0 && attachedTextFiles.length === 0) || imageProcessingCount > 0 || textAttachmentProcessingCount > 0 || attachmentClassifications.count > 0 || !canDispatchChat || isStreaming}
                >
                  {#if isStreaming}<Icon name="loader" size={15} class="spin" />{:else}<Icon name="send" size={15} />{/if}
                </button>
                {#if isStreaming}
                  <button type="button" onclick={stopGeneration} class="stop"
                    ><Icon name="stop" size={14} /> Stop</button
                  >
                {/if}
              </form>
              {#if showGenParamsPanel}
                <div id="composer-settings-drawer" class="composer-settings-drawer">
                  {@render generationSettings()}
                </div>
              {/if}

              <!-- Persona Manager Modal -->
              {#if showPersonaManager}
                <div
                  class="persona-modal-overlay"
                  role="presentation"
                  onclick={closePersonaManager}
                  onkeydown={(e) => { if (e.key === 'Escape') closePersonaManager(); }}
                >
                  <div
                    class="persona-modal"
                    role="dialog"
                    aria-modal="true"
                    tabindex="-1"
                    onclick={(e) => e.stopPropagation()}
                    onkeydown={(e) => { if (e.key === 'Escape') closePersonaManager(); }}
                  >
                    <div class="modal-header">
                      <h3>Manage Personas</h3>
                      <button type="button" aria-label="Close persona manager" onclick={closePersonaManager}><Icon name="x" size={14} /></button>
                    </div>

                    <div class="modal-body">
                      <p class="small">Predefined personas are built-in. Your custom ones are saved locally.</p>

                      <h4>Current personas</h4>
                      <div class="persona-list-manage">
                        {#each allPersonas as p}
                          <div class="persona-row">
                            <div>
                              <strong>{p.name}</strong>
                              {#if p.description}<span class="small"> — {p.description}</span>{/if}
                              <div class="small mono">{p.prompt.slice(0, 80)}{p.prompt.length > 80 ? "…" : ""}</div>
                            </div>
                            <div class="persona-row-actions">
                              <button type="button" onclick={() => { choosePersona(p); }}>Use</button>
                              <button type="button" onclick={() => startEditPersona(p)}>Edit</button>
                              {#if !PREDEFINED_PERSONAS.some((pp) => pp.id === p.id)}
                                <button type="button" class="danger" onclick={() => deleteCustomPersona(p.id)}>Delete</button>
                              {/if}
                            </div>
                          </div>
                        {/each}
                      </div>

                      <h4>{editingPersona ? "Edit persona" : "Add custom persona"}</h4>
                      <div class="add-form">
                        <input
                          bind:value={managerNewName}
                          placeholder="Name (e.g. My Coding Expert)"
                        />
                        <textarea
                          bind:value={managerNewPrompt}
                          placeholder="You are ... (the full system prompt)"
                          rows="3"
                        ></textarea>
                        <div class="form-actions">
                          <button type="button" onclick={saveEditedPersona}>
                            {editingPersona ? "Save changes" : "Add & Use"}
                          </button>
                          {#if !editingPersona}
                            <button type="button" onclick={addNewPersonaQuick}>Add</button>
                          {/if}
                          <button type="button" onclick={() => { editingPersona = null; managerNewName=""; managerNewPrompt=""; }}>Clear</button>
                        </div>
                      </div>
                    </div>

                    <div class="modal-footer">
                      <button type="button" onclick={closePersonaManager}>Close</button>
                      <span class="small">Personas affect the system message sent with every chat turn.</span>
                    </div>
                  </div>
                </div>
              {/if}
            </div>
          </div>
        </div>
          {#snippet failed(error, reset)}
            <div class="view chat-view">
              <div class="playground-subnav" role="group" aria-label="Playground mode">
                <button type="button" class:active={currentView === "chat"} aria-pressed={currentView === "chat"} onclick={() => (currentView = "chat")}>Chat</button>
                <button type="button" class:active={false} aria-pressed={false} onclick={() => (currentView = "audio")}>Voice</button>
              </div>
              <div class="notice" style="margin: 12px; padding: 12px;">
                <strong>The Playground could not be displayed.</strong>
                <p>{formatErrorDetail(error)}</p>
                <p class="small">
                  This is a display failure. Nothing here says whether the conversation was
                  saved, and a reply that was already generating may still be running.
                </p>
                <div class="row" style="gap: 8px; flex-wrap: wrap;">
                  <button type="button" onclick={reset}>Try again</button>
                  <!--
                    Retrying re-renders the same saved conversation, so a message that always
                    fails would fail again here and on every restart. Starting a new
                    conversation is the one exit that does not depend on the broken one, and
                    Stop is only reachable from here because the composer is inside the
                    boundary that just failed.

                    `reset()` after the switch is what actually leaves this panel: creating the
                    conversation changes state but not the boundary, and without the reset the
                    new conversation would be created — and persisted — behind a panel that
                    never goes away, once per click.
                  -->
                  <button type="button" class="secondary" onclick={() => { createNewConversation(); reset(); }}>
                    Start a new conversation
                  </button>
                  {#if isStreaming}
                    <button type="button" class="secondary" onclick={() => stopGeneration()}>
                      Stop generating
                    </button>
                  {/if}
                </div>
              </div>
            </div>
          {/snippet}
        </svelte:boundary>
      {:else if currentView === "audio"}
        <svelte:boundary onerror={(error) => reportViewRenderFailure("Playground (Voice)", error)}>
        <div class="view audio-view">
          <div class="playground-subnav" role="group" aria-label="Playground mode">
            <button type="button" class:active={currentView === "chat"} aria-pressed={currentView === "chat"} onclick={() => (currentView = "chat")}>Chat</button>
            <button type="button" class:active={currentView === "audio"} aria-pressed={currentView === "audio"} onclick={() => (currentView = "audio")}>Voice</button>
          </div>
          <header class="audio-header">
            <h2>Audio Transcription</h2>
            <p class="audio-note">
              Selecting a model loads it into the shared local service. Chat and Voice share that service.
              Longer or name-heavy audio is more reliable on a larger model.
            </p>
          </header>

          <section class="audio-panel" aria-label="Transcription setup">
            <div class="audio-model-row">
              <span class="audio-kicker">Model</span>
              <span class="current-stt">{effectiveSTTModelAlias || "None selected"}</span>
            </div>

            {#if sttModels.length > 0}
              <div class="stt-models" role="group" aria-label="Available STT models">
                {#each sttModels as m (m.alias)}
                  <button
                    type="button"
                    onclick={() => useSTTModelForAudio(m)}
                    class="stt-btn"
                    class:active={m.alias === effectiveSTTModelAlias}
                    aria-pressed={m.alias === effectiveSTTModelAlias}
                    title={m.isCached ? m.alias : `${m.alias} (download)`}
                  >
                    {m.alias}
                    {#if !m.isCached}<span class="stt-get">Download</span>{/if}
                  </button>
                {/each}
              </div>
            {:else}
              <p class="audio-empty">No STT models yet. Initialize the sidecar, then refresh the catalog.</p>
            {/if}

            <div class="audio-controls">
              <label class="audio-language">
                Language
                <select bind:value={transcriptionLanguage} disabled={isTranscribing}>
                  <option value="auto">Auto</option>
                  <option value="en">English</option>
                  <option value="es">Spanish</option>
                  <option value="fr">French</option>
                  <option value="de">German</option>
                  <option value="ja">Japanese</option>
                  <option value="zh">Chinese</option>
                </select>
              </label>
              <button type="button" class:secondary={!isRecording} class:danger-btn={isRecording} onclick={toggleRecording} disabled={isTranscribing}>
                {#if isRecording}<Icon name="stop" size={14} /> Stop Recording{:else}<Icon name="mic" size={14} /> Start Recording{/if}
              </button>
              <button type="button" class="secondary" onclick={uploadAudioFile} disabled={isTranscribing}>
                <Icon name="folder" size={14} /> Upload Audio File
              </button>
              <button
                type="button"
                onclick={doTranscribe}
                disabled={!audioBlob || isTranscribing || !effectiveSTTModelAlias || benchmarkRunInFlight}
              >
                {isTranscribing ? "Transcribing…" : "Transcribe"}
              </button>
            </div>

            {#if audioBlob}
              <p class="audio-info">
                Audio ready ({(audioBlob.size / 1024).toFixed(1)} KB)
                {#await getAudioDuration(audioBlob) then secs}
                  — approx {secs.toFixed(1)} seconds
                {/await}
              </p>
            {/if}
            {#if isTranscribing}
              <p class="audio-status">
                {#if transcriptionProgress}{formatTranscriptionProgress(transcriptionProgress)} {/if}This cannot be stopped once started.
              </p>
            {/if}
          </section>

          {#if transcription}
            <div class="transcription-result">
              <h3>Transcription</h3>
              {#if transcriptionSegments.length > 0}
                <TranscriptViewToggle
                  bind:showTimestampedTranscript
                  segmentCount={transcriptionSegments.length}
                />
              {/if}

              {#if showTimestampedTranscript && transcriptionSegments.length > 0}
                <p class="timestamp-note">{buildTimingDisclaimer(transcriptionSegments)}</p>
                <ol class="transcript-segments">
                  {#each transcriptionSegments as segment (segment.index)}
                    <li class="transcript-segment">
                      <TranscriptSegmentTime
                        startSec={segment.startSec}
                        endSec={segment.endSec}
                        endBoundary={segment.endBoundary}
                      />
                      <span class="segment-text">{segment.text}</span>
                    </li>
                  {/each}
                </ol>
              {:else}
                <pre>{transcription}</pre>
              {/if}

              {#if transcriptionGaps.length > 0}
                <div class="transcript-gaps" role="status">
                  <strong>Untranscribed ranges:</strong>
                  {#each transcriptionGaps as gap}
                    <span>
                      {formatClockTime(gap.startSec)}–{formatClockTime(gap.endSec)}
                      ({gap.kind === "unprocessed"
                        ? "not processed"
                        : gap.uncertain
                          ? "outcome uncertain"
                          : "failed"})
                    </span>
                  {/each}
                  <small>These ranges are gaps, not detected silence.</small>
                </div>
              {/if}

              {#if emptyRecognitionRanges.length > 0}
                <p class="timestamp-note">
                  No text was recognized in {emptyRecognitionRanges.length}
                  successfully processed {emptyRecognitionRanges.length === 1 ? "window" : "windows"};
                  that does not prove those ranges were silent.
                </p>
              {/if}
              {#if overlapOnlyRanges.length > 0}
                <div class="transcript-gaps" role="status">
                  <strong>Overlap-only ranges:</strong>
                  {#each overlapOnlyRanges as range}
                    <span>
                      {formatClockTime(range.startSec)}–{formatClockTime(range.endSec)}
                      (processed successfully; no new text after deduplication)
                    </span>
                  {/each}
                  <small>
                    These source windows repeated text already retained from adjacent overlap;
                    they are not failures, empty recognition, or detected silence.
                  </small>
                </div>
              {/if}
              <div class="transcription-actions">
                <button type="button" onclick={copyTranscriptionToClipboard}>Copy</button>
                <button type="button" class="secondary" onclick={downloadTranscription}>Download .txt</button>
                {#if hasTimestampExportData()}
                  <button type="button" class="secondary" onclick={copyTimestampedTranscript}>Copy with estimated times</button>
                  <button type="button" class="secondary" onclick={() => downloadCaptions("srt")}>
                    {transcriptionSegments.length > 0
                      ? "Download .srt bundle (.zip)"
                      : "Download timing note"}
                  </button>
                  <button type="button" class="secondary" onclick={() => downloadCaptions("vtt")}>Download .vtt</button>
                {/if}
                <button
                  type="button"
                  class="secondary"
                  onclick={() => {
                    transcription = "";
                    transcriptionSegments = [];
                    transcriptionGaps = [];
                    emptyRecognitionRanges = [];
                    overlapOnlyRanges = [];
                  }}>Clear</button
                >
              </div>
            </div>
          {/if}
        </div>
          {#snippet failed(error, reset)}
            <div class="view audio-view">
              <div class="playground-subnav" role="group" aria-label="Playground mode">
                <button type="button" class:active={false} aria-pressed={false} onclick={() => (currentView = "chat")}>Chat</button>
                <button type="button" class:active={true} aria-pressed={true} onclick={() => (currentView = "audio")}>Voice</button>
              </div>
              <div class="notice" style="margin: 12px; padding: 12px;">
                <strong>Voice could not be displayed.</strong>
                <p>{formatErrorDetail(error)}</p>
                <p class="small">
                  This is a display failure. A transcription that was already running may still
                  be in progress.
                </p>
                <button type="button" onclick={reset}>Try again</button>
              </div>
            </div>
          {/snippet}
        </svelte:boundary>
      {:else if currentView === "diagnostics"}
        <div class="view">
          <h2>Service & Diagnostics</h2>

          <div class="service-panel">
            <h3>Local OpenAI-Compatible Service</h3>
            <div class="status-row">
              <span>Status:</span>
              <span
                class={state.serviceRunning
                  ? "status running"
                  : state.runtime?.service === "unknown"
                    ? "status unknown"
                    : "status stopped"}
              >
                {state.serviceRunning
                  ? "RUNNING"
                  : state.runtime?.service === "unknown"
                    ? "UNKNOWN"
                    : "STOPPED"}
              </span>
            </div>
            {#if endpointSelfTestReport}
              <div class="service-panel">
                <h3>Endpoint self-test</h3>
                <p class="setting-note">
                  {new Date(endpointSelfTestReport.ranAt).toLocaleString()}
                  {#if endpointSelfTestReport.endpoint}
                    · {endpointSelfTestReport.endpoint}
                  {/if}
                  {#if (endpointSelfTestReport.modelIds?.length ?? 0) + (endpointSelfTestReport.embeddingModelIds?.length ?? 0) + (endpointSelfTestReport.speechModelIds?.length ?? 0) > 0}
                    · {(endpointSelfTestReport.modelIds?.length ?? 0) + (endpointSelfTestReport.embeddingModelIds?.length ?? 0) + (endpointSelfTestReport.speechModelIds?.length ?? 0)} aliases
                  {/if}
                </p>
                {#each groupSelfTestChecks(endpointSelfTestReport.checks) as group}
                  {#if group.modelId}
                    <p class="setting-note">{group.modelId}</p>
                  {/if}
                  <ul class="diagnostic-list">
                    {#each group.checks as item}
                      <li>
                        {item.status === "pass" ? "✓" : item.status === "blocked" ? "•" : "✗"}
                        {item.title}: {item.detail}
                      </li>
                    {/each}
                  </ul>
                {/each}
              </div>
            {/if}
            {#if state.endpoint}
              <div class="endpoint-display">
                <code>{state.endpoint}</code>
                <button
                  onclick={() =>
                    navigator.clipboard.writeText(state.endpoint || "")}
                  >Copy</button
                >
              </div>
              <p class="setting-note">
                Client URL is usually loopback. WSL2 NAT clients use Settings → Network → WSL clients;
                bind address is configured under Settings → Network and may differ from this host.
              </p>
            {/if}

            <div class="service-actions">
              <button
                onclick={startLocalService}
                disabled={state.serviceRunning || !state.ready || serviceTransitionBusy || benchmarkRunInFlight}
              >
                {serviceStarting ? "Starting…" : "Start Service"}
              </button>
              <button
                onclick={stopLocalService}
                disabled={(!(state.serviceRunning || state.runtime?.service === 'unknown')) || benchmarkRunInFlight}
              >
                Stop Service
              </button>
              <button
                onclick={stopAndUnloadModels}
                disabled={!state.ready || benchmarkRunInFlight}
              >
                Stop &amp; Unload
              </button>
              <button onclick={refreshServiceStatus} disabled={!state.ready}>
                Refresh Status
              </button>
              <button onclick={copyDiagnosticsToClipboard}>
                Copy All Diagnostics
              </button>
              <span class="disabled-tip" title={state.models.length === 0 ? "Refresh the catalog before testing the endpoint." : undefined}>
                <button
                  onclick={runGatewaySelfTest}
                  disabled={endpointSelfTestBusy || benchmarkRunInFlight || state.models.length === 0}
                  title={state.models.length === 0 ? "Refresh the catalog before testing the endpoint." : undefined}
                >
                  {endpointSelfTestBusy ? "Testing endpoint…" : "Test local endpoint"}
                </button>
              </span>
              <button onclick={scanCacheInventory} disabled={!state.ready || cacheInventoryLoading}>
                {cacheInventoryLoading ? "Scanning Cache..." : "Scan Cache"}
              </button>
            </div>
          </div>

          {#if cacheInventory}
            <div class="service-panel">
              <h3>Read-only Cache Inventory</h3>
              <div class="status-row">
                <span>Total scanned:</span>
                <strong>{cacheInventory.entries.length} entries · {(cacheInventory.totalBytes / 1024 / 1024 / 1024).toFixed(2)} GB</strong>
              </div>
              <div class="status-row">
                <span>Partial downloads:</span>
                <strong>{cacheInventory.partialEntries.length} · {(cacheInventory.partialBytes / 1024 / 1024 / 1024).toFixed(2)} GB</strong>
              </div>
              <div class="status-row">
                <span>Duplicate aliases:</span>
                <strong>{cacheInventory.duplicateGroups.length} · {(cacheInventory.duplicateBytes / 1024 / 1024 / 1024).toFixed(2)} GB</strong>
              </div>
              {#if !cacheInventory.scanComplete}
                <p class="setting-note" style="color: var(--warning, #fbbf24)">
                  Inventory incomplete: {cacheInventory.scanErrors.length} cache paths could not be inspected.
                </p>
                <ul class="diagnostic-list">
                  {#each cacheInventory.scanErrors as error}
                    <li><code>{error.path}</code> · {error.message}</li>
                  {/each}
                </ul>
              {/if}
              {#if cacheInventory.partialEntries.length || cacheInventory.duplicateGroups.length}
                <p class="setting-note">
                  These are recommendations only. Flint does not delete cache files from this view.
                </p>
                {#if cacheInventory.partialEntries.length}
                  <h4>Partial downloads</h4>
                  <ul class="diagnostic-list">
                    {#each cacheInventory.partialEntries as entry}
                      <li><code>{entry.path}</code> · {(entry.bytes / 1024 / 1024).toFixed(1)} MB</li>
                    {/each}
                  </ul>
                {/if}
                {#if cacheInventory.duplicateGroups.length}
                  <h4>Duplicate aliases</h4>
                  <ul class="diagnostic-list">
                    {#each cacheInventory.duplicateGroups as group}
                      <li>
                        <strong>{group.alias}</strong> · {(group.bytes / 1024 / 1024).toFixed(1)} MB reviewable
                        <ul>
                          {#each group.entries as entry}<li><code>{entry}</code></li>{/each}
                        </ul>
                      </li>
                    {/each}
                  </ul>
                {/if}
              {:else}
                <p class="setting-note">No partial downloads or duplicate aliases were found.</p>
              {/if}
              {#if cacheInventory.entries.some((entry) => entry.linked)}
                <h4>Linked entries</h4>
                <ul class="diagnostic-list">
                  {#each cacheInventory.entries.filter((entry) => entry.linked) as entry}
                    <li><code>{entry.path}</code> · foreign target not scanned</li>
                  {/each}
                </ul>
              {/if}
            </div>
          {/if}

          <div class="log-viewer">
            <div class="log-viewer-header">
              <h4>Diagnostic Log <span class="log-count">({sidecarLogs.length})</span></h4>
              <div class="log-actions">
<button class="secondary" onclick={async () => {
  const text = sidecarLogs.map(e => {
    const d = new Date(e.ts);
    const t = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`;
    return `[${t}][${e.source}][${e.level}] ${e.message}`;
  }).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    statusMessage = 'Logs copied to clipboard';
  } catch (e) {
    statusMessage = `Failed to copy logs: ${e}`;
  }
}}>Copy Logs</button>
                <button class="secondary" onclick={() => (sidecarLogs = [])}>Clear</button>
              </div>
            </div>
            <div class="log-list" bind:this={logListEl} use:autoScrollLog>
              {#each sidecarLogs as entry, i (entry.ts + ':' + i)}
                {@const d = new Date(entry.ts)}
                {@const hms = `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}:${String(d.getSeconds()).padStart(2,'0')}`}
                <div class="log-entry log-{entry.level}">
                  <span class="log-ts">{hms}</span>
                  <span class="log-src">{entry.source}</span>
                  <span class="log-level">{entry.level}</span>
                  <span class="log-msg">{entry.message}</span>
                </div>
              {:else}
                <div class="log-empty">No log entries yet. Start the service or load a model.</div>
              {/each}
            </div>
          </div>
        </div>
      {:else if currentView === "monitor"}
        <div class="view monitor-view">
          <div class="monitor-header">
            <h2>Monitor</h2>
            <button class="small" onclick={refreshMonitorNow} title="Refresh now">↺ Refresh</button>
          </div>

          <!-- Streaming indicator -->
          {#if state.poolStats?.streaming?.active}
            {@const s = state.poolStats.streaming}
            <div class="stream-indicator">
              <span class="stream-pulse"></span>
              {s.count > 1 ? `${s.count} streams active` : `Streaming${s.modelAlias ? ` · ${s.modelAlias}` : ''}${s.type ? ` · ${s.type}` : ''}`}
              {#if s.elapsedMs != null}
                <span class="stream-elapsed">{(s.elapsedMs / 1000).toFixed(1)}s</span>
              {/if}
            </div>
          {/if}

          <!-- System RAM / Unified Memory + GPU / NPU memory -->
          {#if state.poolStats}
            {@const used = state.poolStats.usedMemMb}
            {@const total = state.poolStats.totalMemMb}
            {@const pct = total > 0 ? Math.min(100, Math.round(used / total * 100)) : 0}
            {@const accels = state.poolStats.accelerators ?? []}
            {@const host = state.poolStats.host}
            {@const memLabel = systemMemoryLabel(host)}
            {@const appleSilicon = isAppleSiliconHost(host)}
            <div class="resource-stack">
              <div class="resource-panel">
                <div class="resource-label">
                  <span>{memLabel}</span>
                  <span class="resource-nums">{used.toLocaleString()} / {total.toLocaleString()} MB ({pct}%)</span>
                </div>
                <div class="ram-bar-track">
                  <div class="ram-bar-fill" class:ram-warn={pct >= 80} style="width: {pct}%"></div>
                </div>
                <p class="resource-note">{systemMemoryNote(host)}</p>
              </div>

              {#if accels.length === 0}
                <div class="resource-panel">
                  <div class="resource-label">
                    <span>{appleSilicon ? "GPU / Neural Engine" : "GPU / NPU memory"}</span>
                    <span class="resource-nums">{appleSilicon ? "Shared" : "Not detected"}</span>
                  </div>
                  <p class="resource-note">
                    {#if appleSilicon}
                      On Apple Silicon, GPU and Neural Engine use unified memory (shown above) rather than a separate VRAM pool.
                    {:else}
                      No accelerator memory reported. NVIDIA uses nvidia-smi; other GPUs use Windows DXGI where available. Many NPUs share system RAM and do not expose a separate pool.
                    {/if}
                  </p>
                </div>
              {:else}
                {#each accels as accel, i (`${accel.kind}-${accel.name}-${i}`)}
                  {@const aUsed = accel.usedMb}
                  {@const aTotal = accel.totalMb}
                  {@const aPct =
                    aTotal != null && aTotal > 0 && aUsed != null
                      ? Math.min(100, Math.round((aUsed / aTotal) * 100))
                      : null}
                  <div class="resource-panel" class:resource-npu={accel.kind === 'npu'}>
                    <div class="resource-label">
                      <span class="resource-title">
                        <span class="resource-kind-badge" class:kind-gpu={accel.kind === 'gpu'} class:kind-npu={accel.kind === 'npu'}>
                          {accel.kind === 'npu' ? 'NPU' : 'GPU'}
                        </span>
                        <span class="resource-device-name" title={accel.name}>{accel.name}</span>
                      </span>
                      <span class="resource-nums">
                        {#if aTotal != null && aUsed != null}
                          {aUsed.toLocaleString()} / {aTotal.toLocaleString()} MB
                          {#if aPct != null}({aPct}%){/if}
                        {:else if aTotal != null}
                          {aTotal.toLocaleString()} MB total
                          {#if aUsed == null} · usage n/a{/if}
                        {:else}
                          Memory not reported
                        {/if}
                      </span>
                    </div>
                    {#if aPct != null}
                      <div class="ram-bar-track">
                        <div
                          class="ram-bar-fill"
                          class:ram-warn={aPct >= 80}
                          class:ram-npu={accel.kind === 'npu'}
                          style="width: {aPct}%"
                        ></div>
                      </div>
                    {:else if aTotal != null}
                      <div class="ram-bar-track ram-bar-unknown">
                        <div class="ram-bar-fill ram-muted" style="width: 100%"></div>
                      </div>
                    {/if}
                    {#if accel.freeMb != null && aTotal != null}
                      <p class="resource-note">{accel.freeMb.toLocaleString()} MB free · source: {accel.source}</p>
                    {:else}
                      <p class="resource-note">
                        {#if accel.kind === 'npu'}
                          NPU memory is often shared with system RAM and may not be exposed separately.
                        {:else}
                          Dedicated VRAM total known; live usage unavailable for this device.
                        {/if}
                        · source: {accel.source}
                      </p>
                    {/if}
                  </div>
                {/each}
              {/if}
            </div>
          {/if}

          <!-- Pool table -->
          <div class="monitor-section">
            <h3>Memory &amp; Pool Limits</h3>
            <p class="log-note">
              Readings are system-wide, not Flint's own usage — warnings only appear while
              Flint has models loaded.
            </p>
            <div class="memory-settings">
              <label class="memory-setting">
                <input
                  type="checkbox"
                  checked={watchConfig.enabled}
                  onchange={(e) => updateWatchConfig({ enabled: e.currentTarget.checked })}
                />
                Warn about high memory usage
              </label>

              <label class="memory-setting" class:disabled={!watchConfig.enabled}>
                System RAM threshold
                <input
                  type="number" min="50" max="99"
                  value={watchConfig.ramThresholdPct}
                  disabled={!watchConfig.enabled}
                  onchange={(e) => updateWatchConfig({ ramThresholdPct: Number(e.currentTarget.value) })}
                /> %
              </label>

              <label class="memory-setting" class:disabled={!watchConfig.enabled}>
                GPU memory threshold
                <input
                  type="number" min="50" max="99"
                  value={watchConfig.vramThresholdPct}
                  disabled={!watchConfig.enabled}
                  onchange={(e) => updateWatchConfig({ vramThresholdPct: Number(e.currentTarget.value) })}
                /> %
              </label>

              <hr class="memory-divider" />

              <label class="memory-setting">
                <input
                  type="checkbox"
                  checked={evictionConfig.idleUnloadEnabled}
                  onchange={(e) => updateEvictionConfig({ idleUnloadEnabled: e.currentTarget.checked })}
                />
                Unload models left idle for
                <input
                  type="number" min="1" max="1440"
                  value={Math.round(evictionConfig.idleTimeoutMs / 60000)}
                  disabled={!evictionConfig.idleUnloadEnabled}
                  onchange={(e) => updateEvictionConfig({ idleTimeoutMs: Number(e.currentTarget.value) * 60000 })}
                /> min
              </label>

              <label class="memory-setting">
                <input
                  type="checkbox"
                  checked={evictionConfig.maxResidentEnabled}
                  onchange={(e) => updateEvictionConfig({ maxResidentEnabled: e.currentTarget.checked })}
                />
                Keep at most
                <input
                  type="number" min="1" max="32"
                  value={evictionConfig.maxResident}
                  disabled={!evictionConfig.maxResidentEnabled}
                  onchange={(e) => updateEvictionConfig({ maxResident: Number(e.currentTarget.value) })}
                /> models loaded
              </label>

              <p class="log-note">
                Models set to <strong>Keep loaded</strong> below are never unloaded automatically,
                and a model is never unloaded while it is serving a request.
              </p>
            </div>
          </div>

          <div class="monitor-section">
            <h3>Model Pool</h3>
            {#if state.pool.length === 0}
              <div class="empty-state-card empty-state-compact">
                <h3>No models in the pool</h3>
                <p>Load a model to see it here with device, tokens, and unload controls.</p>
                <button type="button" onclick={() => (currentView = "models")}>Open Models</button>
              </div>
            {:else}
              <table class="pool-table-full">
                <thead>
                  <tr>
                    <th>Alias</th>
                    <th>Variant</th>
                    <th>Status</th>
                    <th>Device</th>
                    <th title="Tokens in this session">↑ In</th>
                    <th title="Tokens out this session">↓ Out</th>
                    <th title="Time since the last request for this model">Idle</th>
                    <th title="Pinned models are never unloaded automatically; low priority models are unloaded first">Priority</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {#each state.pool as entry (entry.alias)}
                    {@const shortVariant = entry.variantId?.split(':')[0]?.split('-').slice(-3).join('-') ?? '—'}
                    {@const poolKind = publishedAccelerationKind({ id: entry.variantId })}
                    {@const tokens = state.poolStats?.tokenTotals?.find((t: any) => t.alias === entry.alias)}
                    <tr>
                      <td class="pool-alias-cell">{entry.alias}</td>
                      <td class="pool-variant-cell" title={entry.variantId}>{shortVariant}</td>
                      <td>
                        <span class="badge" class:loaded={entry.isLoaded === true} class:warn={entry.isLoaded === false}>
                          {entry.isLoaded === true ? 'Loaded' : entry.isLoaded === false ? 'Evicted' : 'Active'}
                        </span>
                      </td>
                      <td>
                        <span class="accel-badge">{poolKind ?? 'Generic'}</span>
                      </td>
                      <td class="pool-tokens-cell">{tokens?.tokensIn ?? '—'}</td>
                      <td class="pool-tokens-cell">{tokens?.tokensOut ?? '—'}</td>
                      <td class="pool-idle-cell">
                        {#if (entry.inFlight ?? 0) > 0}
                          <span class="badge loaded">In use</span>
                        {:else}
                          {formatIdleFor(entry.lastUsedAt)}
                        {/if}
                      </td>
                      <td>
                        <select
                          class="pool-priority-select"
                          value={priorityOf(entry.alias)}
                          onchange={(e) => setModelPriority(entry.alias, e.currentTarget.value)}
                          aria-label={`Eviction priority for ${entry.alias}`}
                        >
                          <option value="pinned">Keep loaded</option>
                          <option value="normal">Normal</option>
                          <option value="low">Unload first</option>
                        </select>
                      </td>
                      <td><button class="small danger-btn" disabled={benchmarkRunInFlight} onclick={() => unloadFromMonitor(entry.alias)}>Unload</button></td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            {/if}
          </div>

          <!-- Access log -->
          <div class="monitor-section">
            <div class="log-toolbar">
              <h3>Access Log <span class="log-count">({monitorLog.length} entries)</span></h3>
              <label class="pause-label">
                <input type="checkbox" bind:checked={monitorLogPaused} />
                Pause
              </label>
              <button class="small" onclick={() => { monitorLog = []; }}>Clear display</button>
              <button class="small" onclick={() => exportAccessLog('json')}>Export JSON</button>
              <button class="small" onclick={() => exportAccessLog('csv')}>Export CSV</button>
            </div>
            <p class="log-note">In-memory: last 500 requests · Disk: <code>~/.flint/logs/</code> retained 7 days</p>
            {#if monitorLog.length === 0}
              <div class="empty-state-card empty-state-compact">
                <h3>No access log entries yet</h3>
                <p>Chat, transcribe, or call the local endpoint — requests show up here and under <code>~/.flint/logs/</code>.</p>
                <div class="empty-state-actions">
                  <button type="button" onclick={() => (currentView = playgroundLastView)}>Open Playground</button>
                </div>
              </div>
            {:else}
              <div class="access-log-wrap" role="region" aria-label="Access log" onmouseenter={() => { monitorLogPaused = true; }} onmouseleave={() => { monitorLogPaused = false; }}>
                <table class="access-log-table">
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Type</th>
                      <th>Model</th>
                      <th>Duration</th>
                      <th>TTFT</th>
                      <th>Prompt tok/s</th>
                      <th>Decode tok/s</th>
                      <th>↑ In</th>
                      <th>↓ Out</th>
                      <th>OK</th>
                    </tr>
                  </thead>
                  <tbody>
                    {#each monitorLog as entry, i (i)}
                      <tr class:log-row-err={!entry.ok}>
                        <td class="log-time">{new Date(entry.ts).toLocaleTimeString()}</td>
                        <td><span class="log-type-badge log-type-{entry.type}">{entry.type}</span></td>
                        <td class="log-model">{entry.modelAlias ?? '—'}</td>
                        <td class="log-dur">{entry.durationMs != null ? `${entry.durationMs}ms` : '—'}</td>
                        <td class="log-dur">{entry.ttftMs != null ? `${entry.ttftMs}ms` : '—'}</td>
                        <td class="log-tok">{entry.promptTokensPerSecond != null ? Number(entry.promptTokensPerSecond).toFixed(1) : '—'}</td>
                        <td class="log-tok">{entry.decodeTokensPerSecond != null ? Number(entry.decodeTokensPerSecond).toFixed(1) : '—'}</td>
                        <td class="log-tok">{entry.tokensIn ?? '—'}</td>
                        <td class="log-tok">{entry.tokensOut ?? '—'}</td>
                        <td class="log-ok">{entry.ok ? '✓' : '✗'}</td>
                      </tr>
                    {/each}
                  </tbody>
                </table>
              </div>
            {/if}
          </div>
        </div>
      {:else if currentView === "integrations"}
        <div class="view integrations-view">
          <h2>Integrations</h2>
          <p class="integrations-lede">
            Point AI coding tools at your local Flint endpoint. Pick your OS, copy the snippet, drop it into the tool's config.
          </p>

          {#if !state.endpoint}
            <div class="notice">
              <p><strong>The local endpoint is not running.</strong></p>
              <p>Start the service in <button class="link-like" onclick={() => (currentView = "diagnostics")}>Diagnostics</button> to populate live URLs in the snippets below.</p>
            </div>
          {/if}

          <div class="integrations-toolbar">
            <span class="os-toggle-label">OS:</span>
            <button
              class="os-toggle"
              class:active={integrationsOS === 'windows'}
              onclick={() => (integrationsOS = 'windows')}
              type="button"
            >Windows</button>
            <button
              class="os-toggle"
              class:active={integrationsOS === 'unix'}
              onclick={() => (integrationsOS = 'unix')}
              type="button"
            >macOS / Linux</button>
            <span class="endpoint-hint">
              Endpoint:
              <code>{state.endpoint || 'not started'}</code>
            </span>
          </div>

          <div class="integration-cards">
            {#each integrations as integration (integration.id)}
              {@const osSnippets = integration.snippets[integrationsOS]}
              {@const isExpanded = expandedIntegrationId === integration.id}
              <article class="integration-card">
                <header class="integration-card-head">
                  <div class="integration-title">
                    <h3>{integration.name}</h3>
                    <span class="integration-vendor">{integration.vendor}</span>
                  </div>
                  <span class="status-badge status-{integration.status}">
                    {statusBadgeLabel(integration.status)}
                    {#if integration.testedWith}
                      · {integration.testedWith}
                    {:else if integration.status === 'verified'}
                      · version not pinned
                    {/if}
                  </span>
                </header>
                <p class="integration-desc">{integration.description}</p>

                {#each osSnippets as snippet, snippetIdx}
                  {@const snippetKey = `${integration.id}-${integrationsOS}-${snippetIdx}`}
                  {@const rendered = renderSnippet(snippet.body, state.endpoint || '')}
                  <div class="snippet-block">
                    <div class="snippet-head">
                      <span class="snippet-label">{snippet.label}</span>
                      <button
                        class="snippet-copy"
                        type="button"
                        onclick={() => copyIntegrationSnippet(snippetKey, rendered)}
                      >
                        {copiedSnippetKey === snippetKey ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <pre class="snippet-body">{rendered}</pre>
                  </div>
                {/each}

                {#if (integration.limitations && integration.limitations.length) || integration.docsUrl}
                  <button
                    class="integration-toggle"
                    type="button"
                    onclick={() => (expandedIntegrationId = isExpanded ? null : integration.id)}
                  >
                    {isExpanded ? 'Hide details' : 'Show limitations & docs'}
                  </button>
                  {#if isExpanded}
                    <div class="integration-details">
                      {#if integration.limitations?.length}
                        <ul class="integration-limitations">
                          {#each integration.limitations as note}
                            <li>{note}</li>
                          {/each}
                        </ul>
                      {/if}
                      {#if integration.docsUrl}
                        <a class="integration-docs-link" href={integration.docsUrl} target="_blank" rel="noopener noreferrer">Upstream docs ↗</a>
                      {/if}
                    </div>
                  {/if}
                {/if}
              </article>
            {/each}
          </div>
        </div>
      {:else if currentView === "help"}
        <div class="view help-view">
          <h2>Help</h2>
          <p class="help-lede">
            Flint is the desktop control plane for Microsoft Foundry Local: manage models, run chat and audio on-device,
            and expose an OpenAI-compatible endpoint to tools you already use.
          </p>

          <section class="help-section">
            <h3>Why Flint?</h3>
            <ul>
              <li><strong>Privacy by default</strong> — inference stays on your machine; loopback bind unless you change it.</li>
              <li><strong>Fuller catalog than the CLI alone</strong> — Foundry Local CLI covers common flows; Flint uses the
                <strong>official SDK</strong> so you get a broader model surface (chat, vision, STT, acceleration variants)
                without maintaining your own service wrapper.</li>
              <li><strong>One local endpoint</strong> — start the service and point IDEs/agents at the loopback URL, or use
                Settings → Network → WSL clients for WSL2 NAT.</li>
              <li><strong>Ops visibility</strong> — pool, resources, access and audit logs in Monitor.</li>
            </ul>
            <p class="muted">
              More detail in the
              <a href="https://github.com/joelst/flint#why-flint" target="_blank" rel="noopener noreferrer">project README</a>.
            </p>
          </section>

          <section class="help-section">
            <h3>First five minutes</h3>
            <ol class="help-steps">
              <li>
                <strong>Local runtime</strong> — release builds prefer a
                <strong>bundled Node 26</strong> binary for the JS sidecar; PATH Node is a
                fallback. If startup fails, install LTS from
                <a href="https://nodejs.org" target="_blank" rel="noopener noreferrer">nodejs.org</a>,
                or reinstall Flint, then restart.
                {#if state.ready}
                  <span class="first-run-ok"> Connected.</span>
                {/if}
              </li>
              <li>
                Open <button type="button" class="link-like" onclick={() => (currentView = "models")}>Models</button>,
                download a small starter, then <strong>Load</strong>.
              </li>
              <li>
                Open <button type="button" class="link-like" onclick={() => (currentView = playgroundLastView)}>Playground</button> and send a message.
              </li>
              <li>
                Optional: <button type="button" class="link-like" onclick={() => (currentView = "diagnostics")}>Diagnostics</button>
                → Start service, then
                <button type="button" class="link-like" onclick={() => (currentView = "integrations")}>Integrations</button>
                for copy-paste tool setup.
              </li>
            </ol>
            {#if !showFirstRunCoach}
              <button type="button" class="small" onclick={openFirstRunCoach}>Show the getting-started coach</button>
            {/if}
          </section>

          <section class="help-section">
            <h3>Around the app</h3>
            <ul>
              <li><strong>Models</strong> — catalog, multi-model pool, download/load/unload, update notifications</li>
              <li><strong>Playground / Model Arena</strong> — chat and voice inference, side-by-side bake-off</li>
              <li><strong>Monitor</strong> — pool, resources, access and audit logs</li>
              <li><strong>Integrations</strong> — snippets for external OpenAI-compatible tools</li>
              <li><strong>Diagnostics / Settings</strong> — service, bind/port (Apply &amp; restart), autostart, shortcuts (<kbd>?</kbd>)</li>
            </ul>
          </section>

          <section class="help-section">
            <h3>Local endpoint for other tools</h3>
            <p>
              <strong>Client URL</strong> (what Integrations and this app use) is usually loopback:
              <code>http://127.0.0.1:&lt;port&gt;/v1</code>.
              WSL2 clients in default NAT mode use the Windows host address from
              <strong>Settings → Network → WSL clients</strong> instead.
              <strong>Bind address</strong> in Settings is what the service <em>listens</em> on and may be
              <code>0.0.0.0</code> or a LAN IP — use <strong>Apply &amp; restart</strong> after changing it.
            </p>
            {#if state.endpoint}
              <div class="endpoint-snippet">
                <strong>Endpoint:</strong> <code>{state.endpoint}</code>
                <button type="button" onclick={() => navigator.clipboard.writeText(state.endpoint || "")}>Copy</button>
              </div>
            {:else}
              <p class="muted">
                Service not running.
                <button type="button" class="link-like" onclick={() => (currentView = "diagnostics")}>Start it in Diagnostics</button>.
              </p>
            {/if}
          </section>

          <section class="help-section">
            <h3>Tool calling</h3>
            <p>
              Many models can emit <code>tool_calls</code> on the OpenAI-compatible API. A <em>client</em> (Continue, Cline, your code)
              must execute tools and return results. Flint’s chat can run only the supervised public
              <code>web_search</code> and <code>web_fetch</code> tools when Web search is on for that
              conversation. It does <strong>not</strong> auto-run shell, files, or any other network call.
            </p>
          </section>

          <section class="help-section">
            <h3>Troubleshooting</h3>
            <ul>
              <li><strong>Could not start Foundry Local / Node errors</strong> — Prefer reinstalling Flint (bundled Node). Dev fallback: install Node 22+ LTS, ensure <code>node -v</code> works, restart Flint. About shows <code>bundled</code> vs <code>PATH</code>.</li>
              <li><strong>No models</strong> — Open Models and download a starter; first run may show hardware-aware recommendations.</li>
              <li><strong>Chat disabled</strong> — Load a chat-capable model (not STT-only). Unload audio-only models if they block the lane.</li>
              <li><strong>Integrations show “not started”</strong> — Diagnostics → Start service.</li>
              <li><strong>Bind / port changes</strong> — Settings → Network → Apply &amp; restart. Client URL usually uses 127.0.0.1; WSL2 NAT clients use the WSL clients panel.</li>
              <li><strong>SmartScreen / unidentified developer</strong> — Expected with self-signed installers until release certs are used.</li>
            </ul>
          </section>

          <section class="help-section">
            <h3>Keyboard shortcuts</h3>
            <p>
              Press <kbd>?</kbd> anytime for the shortcut reference (send, new chat, view navigation, push-to-talk, and more).
            </p>
            <button type="button" class="small" onclick={() => (showShortcutsHelp = true)}>Open shortcuts</button>
          </section>

          <section class="help-section help-about">
            <h3>About</h3>
            <dl class="about-strip">
              <div class="about-row">
                <dt>Flint</dt>
                <dd>v{appVersion}</dd>
              </div>
              <div class="about-row">
                <dt>Node.js</dt>
                <dd class:about-ok={nodeVersionOk === true} class:about-bad={nodeVersionOk === false}>
                  {nodeVersionLabel}
                  <button type="button" class="tiny about-refresh" onclick={() => refreshNodeAboutLine()}>Recheck</button>
                </dd>
              </div>
              <div class="about-row">
                <dt>Foundry SDK</dt>
                <dd class:about-ok={foundryAbout.ok === true} class:about-bad={foundryAbout.ok === false}>
                  {foundryAbout.label}
                  <button type="button" class="tiny about-refresh" onclick={() => refreshFoundryAboutLine()}>Recheck</button>
                </dd>
              </div>
              <div class="about-row">
                <dt>Sidecar / Foundry</dt>
                <dd class:about-ok={state.ready} class:about-bad={!state.ready && !!state.error}>
                  {#if state.ready}
                    Connected
                  {:else if state.error}
                    Not connected
                  {:else}
                    Starting…
                  {/if}
                </dd>
              </div>
              <div class="about-row">
                <dt>Client endpoint</dt>
                <dd>
                  {#if state.endpoint}
                    <code class="about-code">{state.endpoint}</code>
                    <button type="button" class="tiny" onclick={() => navigator.clipboard.writeText(state.endpoint || "")}>Copy</button>
                  {:else}
                    <span class="muted">Not started</span>
                    <button type="button" class="link-like" onclick={() => (currentView = "diagnostics")}>Diagnostics</button>
                  {/if}
                </dd>
              </div>
              <div class="about-row">
                <dt>Network (applied)</dt>
                <dd>
                  <code class="about-code">{appliedNetworkBindAddress}:{appliedNetworkPort}</code>
                  <span class="muted small">listen bind · client URL usually 127.0.0.1; WSL2 NAT differs</span>
                </dd>
              </div>
              <div class="about-row">
                <dt>Updates</dt>
                <dd>
                  <span aria-live="polite">
                    {#if updateCheckState === "checking"}
                      <span class="muted">Checking…</span>
                    {:else if availableUpdate}
                      <strong>v{availableUpdate.version} available</strong>
                      {#if updateInstallState === "downloading"}
                        <span class="muted small"> · downloading{updateDownloadPercent != null ? ` ${updateDownloadPercent}%` : ""}</span>
                      {:else if updateInstallState === "ready"}
                        <span class="muted small"> · ready to restart</span>
                      {:else if updateInstallState === "deferred"}
                        <span class="muted small"> · deferred</span>
                      {:else if updateInstallError}
                        <span class="about-bad"> · {updateInstallError}</span>
                      {/if}
                    {:else if updateCheckError}
                      <span class="about-bad">Check failed: {updateCheckError}</span>
                    {:else if updateCheckState === "current"}
                      <span class="muted">No update available</span>
                    {:else}
                      <span class="muted">Not checked</span>
                    {/if}
                    {#if updateCheckAt && updateCheckState !== "checking"}
                      <span class="muted small"> · checked {new Date(updateCheckAt).toLocaleString()}</span>
                    {/if}
                  </span>
                  <button type="button" class="tiny" onclick={() => refreshUpdateStatus()} disabled={updateCheckBusy}>
                    {updateCheckBusy ? "Checking…" : "Check"}
                  </button>
                  {#if availableUpdate && updateInstallState !== "ready" && updateInstallState !== "downloading"}
                    <button type="button" class="tiny" onclick={() => installAvailableUpdate()}>Install</button>
                    <a class="tiny" href={`https://github.com/joelst/flint/releases/tag/v${availableUpdate.version}`} target="_blank" rel="noopener noreferrer">View release</a>
                    <button type="button" class="tiny" onclick={() => deferAvailableUpdate()}>Later</button>
                  {/if}
                  {#if updateInstallState === "ready"}
                    <button type="button" class="tiny" onclick={() => restartToApplyUpdate()}>Restart to update</button>
                    <button type="button" class="tiny" onclick={() => deferAvailableUpdate()}>Later</button>
                  {/if}
                </dd>
              </div>
            </dl>
            <p class="muted small">
              Foundry runtime is bundled. Node for the sidecar is preferably the packaged
              binary (About shows <code>bundled</code> vs <code>PATH</code>).
            </p>
            <p class="about-links">
              <a href="https://github.com/joelst/flint/releases" target="_blank" rel="noopener noreferrer">Releases</a>
              ·
              <a href="https://github.com/joelst/flint" target="_blank" rel="noopener noreferrer">GitHub</a>
              ·
              <a href="https://github.com/joelst/flint/blob/main/docs/USER_GUIDE.md" target="_blank" rel="noopener noreferrer">User guide</a>
              ·
              <a href="https://github.com/microsoft/Foundry-Local" target="_blank" rel="noopener noreferrer">Foundry Local</a>
            </p>
          </section>
        </div>
      {:else if currentView === "compare"}
        <div class="view compare-view">
          <div class="compare-header">
            <div>
              <h2>Model Arena</h2>
              <p class="muted">
                Pick 2–{COMPARE_MAX_SLOTS} models or variants, then send one prompt. Missing models are downloaded and loaded automatically.
              </p>
            </div>
            <div class="compare-header-actions">
              <button
                type="button"
                class="secondary small"
                onclick={() => {
                  compareHistoryOpen = !compareHistoryOpen;
                  if (compareHistoryOpen) loadCompareHistory();
                }}
              >
                Saved ({compareHistory.length})
              </button>
            </div>
          </div>

          {#if compareHistoryOpen}
            <div class="compare-history-panel">
              <div class="compare-history-header">
                <strong>Saved arena runs</strong>
                <button type="button" class="tiny" onclick={() => (compareHistoryOpen = false)}>Close</button>
              </div>
              {#if compareHistory.length === 0}
                <p class="muted small">No saved arena runs yet. Run one and click Save.</p>
              {:else}
                <ul class="compare-history-list">
                  {#each compareHistory as entry (entry.id)}
                    <li class:active={compareReviewId === entry.id}>
                      <button type="button" class="compare-history-item" onclick={() => openSavedComparison(entry)}>
                        <span class="cmp-hist-date">{new Date(entry.createdAt).toLocaleString()}</span>
                        <span class="cmp-hist-prompt" title={entry.prompt}>{entry.prompt}</span>
                        <span class="cmp-hist-meta">{entry.slots.length} models</span>
                      </button>
                      <button
                        type="button"
                        class="tiny danger-btn"
                        title="Delete saved arena run"
                        onclick={() => deleteSavedComparison(entry.id)}
                      >×</button>
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          {/if}

          <div class="compare-controls">
            <div class="compare-slot-section">
              <div class="compare-slot-toolbar">
                <label>Models in this run ({compareSlots.length}/{COMPARE_MAX_SLOTS})</label>
                <button
                  type="button"
                  class="small"
                  disabled={compareSlots.length >= COMPARE_MAX_SLOTS || isComparing || comparePreparing}
                  onclick={() => {
                    comparePickerOpen = !comparePickerOpen;
                    if (comparePickerOpen) comparePickerSearch = "";
                  }}
                >
                  {comparePickerOpen ? "Close picker" : "Add model…"}
                </button>
              </div>

              {#if compareSlots.length === 0}
                <div class="empty-state-card empty-state-compact">
                  <h3>No models in the arena yet</h3>
                  <p>Add at least two chat models (or specific variants), then enter one prompt for all of them.</p>
                  <button
                    type="button"
                    onclick={() => {
                      comparePickerOpen = true;
                      comparePickerSearch = "";
                    }}
                    disabled={isComparing || comparePreparing}
                  >Add model…</button>
                </div>
              {:else}
                <div class="compare-mode-row" role="group" aria-label="Arena load mode">
                  <label class="compare-mode-option" class:active={compareOneAtATime}>
                    <input type="radio" name="compare-mode" checked={compareOneAtATime}
                      onchange={() => { compareOneAtATime = true; }}
                      disabled={isComparing || comparePreparing} />
                    <span>
                      <strong>One at a time</strong>
                      <span class="muted small">
                        Load → test → unload each. Peak ≈
                        RAM {formatMbShort(compareMemoryPlan.needOneRamMb)}
                        {#if compareMemoryPlan.needOneVramMb > 0}
                          · VRAM {formatMbShort(compareMemoryPlan.needOneVramMb)}
                        {/if}
                        . Already-loaded models are not unloaded without your OK.
                      </span>
                    </span>
                  </label>
                  <label class="compare-mode-option" class:active={!compareOneAtATime} class:warn={!compareMemoryPlan.fitsAll}>
                    <input type="radio" name="compare-mode" checked={!compareOneAtATime}
                      onchange={() => { compareOneAtATime = false; }}
                      disabled={isComparing || comparePreparing} />
                    <span>
                      <strong>Keep all loaded</strong>
                      <span class="muted small">
                        Needs ≈ RAM {formatMbShort(compareMemoryPlan.needAllRamMb)}
                        {#if compareMemoryPlan.needAllVramMb > 0}
                          · VRAM {formatMbShort(compareMemoryPlan.needAllVramMb)}
                        {/if}
                        (plus headroom)
                      </span>
                    </span>
                  </label>
                </div>

                <div
                  class="compare-mem-banner"
                  class:ok={(compareOneAtATime ? compareMemoryPlan.fitsOneAtATime : compareMemoryPlan.fitsAll)}
                  class:warn={!(compareOneAtATime ? compareMemoryPlan.fitsOneAtATime : compareMemoryPlan.fitsAll) || compareMemoryPlan.vramUnknown}
                  title="Target device is inferred from variant deviceType / execution provider / id. GPU VRAM from nvidia-smi (Win/Linux), DXGI (Win), ROCm/sysfs (Linux)."
                >
                  <span class="mem-lines">
                    <span>
                      System RAM free: <strong>{formatMbShort(compareMemoryPlan.freeRamMb)}</strong>
                      · need {formatMbShort(compareOneAtATime ? compareMemoryPlan.needOneRamMb : compareMemoryPlan.needAllRamMb)}
                    </span>
                    {#if compareMemoryPlan.vramAvailable || compareMemoryPlan.needOneVramMb > 0 || compareMemoryPlan.needAllVramMb > 0}
                      <span>
                        GPU VRAM free: <strong>{compareMemoryPlan.vramAvailable ? formatMbShort(compareMemoryPlan.freeVramMb) : "n/a"}</strong>
                        · need {formatMbShort(compareOneAtATime ? compareMemoryPlan.needOneVramMb : compareMemoryPlan.needAllVramMb)}
                        {#if compareMemoryPlan.vramUnknown}
                          <em>(no telemetry)</em>
                        {/if}
                      </span>
                    {/if}
                  </span>
                  {#if compareOneAtATime}
                    {#if compareMemoryPlan.fitsOneAtATime}
                      <span class="mem-ok">OK for one-at-a-time</span>
                    {:else}
                      <span class="mem-bad">Not enough free memory for the largest model</span>
                    {/if}
                  {:else if compareMemoryPlan.fitsAll}
                    <span class="mem-ok">OK to keep all loaded</span>
                  {:else}
                    <span class="mem-bad">Insufficient for all — Send will switch to one-at-a-time</span>
                  {/if}
                </div>

                <div class="compare-slots">
                  {#each compareSlots as slot (slot.key)}
                    {@const model = state.models.find((m: ModelInfo) => m.alias === slot.alias)}
                    {@const cached = isVariantCached(model, slot.variantId)}
                    {@const loaded = isSlotInPool(slot)}
                    {@const est = estimateSlotDeviceMb(slot)}
                    <div class="compare-slot-chip" class:ready={loaded} class:need-dl={!cached}>
                      <div class="slot-main">
                        <strong title={slot.variantId || slot.alias}>{slot.label}</strong>
                        <span class="slot-badges">
                          {#if loaded}
                            <span class="badge small loaded">Loaded</span>
                          {:else if cached}
                            <span class="badge small cached">Downloaded</span>
                          {:else}
                            <span class="badge small">Not downloaded</span>
                          {/if}
                          <span
                            class="badge small target-{est.target}"
                            title="Where this variant is expected to load"
                          >{slotTargetLabel(est.target)}</span>
                          <span
                            class="badge small"
                            title={est.target === 'gpu'
                              ? `Est. VRAM ~${formatMbShort(est.deviceMb)} (+ ~${formatMbShort(est.hostRamMb)} host RAM)`
                              : `Est. system RAM ~${formatMbShort(est.hostRamMb)}`}
                          >
                            ~{formatMbShort(est.target === 'gpu' || est.target === 'npu' ? est.deviceMb : est.hostRamMb)}
                          </span>
                        </span>
                      </div>
                      <div class="slot-actions">
                        {#if !loaded && cached}
                          <button
                            type="button"
                            class="tiny"
                            disabled={isComparing || comparePreparing || benchmarkRunInFlight}
                            onclick={async () => {
                              const blocked = blockedByExclusivePoolRun();
                              if (blocked) {
                                statusMessage = blocked;
                                return;
                              }
                              const release = beginPoolMutation();
                              try {
                                statusMessage = `Loading ${slot.label}…`;
                                await sdkLoadModel(
                                  { alias: slot.alias },
                                  "chat",
                                  slot.variantId ?? undefined,
                                );
                                await refreshCatalogModels();
                                statusMessage = `Loaded ${slot.label}`;
                              } catch (err: any) {
                                reportFailure("Load failed", err);
                              } finally {
                                release();
                              }
                            }}
                          >Load</button>
                        {/if}
                        <button
                          type="button"
                          class="tiny"
                          title="Remove from the arena"
                          disabled={isComparing || comparePreparing}
                          onclick={() => removeCompareSlot(slot.key)}
                        >×</button>
                      </div>
                    </div>
                  {/each}
                </div>
              {/if}

              {#if comparePickerOpen && !isComparing && !comparePreparing}
                <div class="compare-picker">
                  <input
                    type="search"
                    class="compare-picker-search"
                    placeholder="Search models…"
                    bind:value={comparePickerSearch}
                  />
                  <div class="compare-picker-list">
                    {#each comparePickerModels as m (m.alias)}
                      {@const variants = (m as any).variants || []}
                      {@const expanded = !!compareExpandedAliases[m.alias]}
                      <div class="compare-picker-model">
                        <div class="picker-model-row">
                          <button
                            type="button"
                            class="picker-add"
                            disabled={compareSlots.length >= COMPARE_MAX_SLOTS ||
                              compareSlots.some((s) => s.key === compareSlotKey(m.alias, null))}
                            title="Add default variant for this model"
                            onclick={() => addCompareSlot(makeCompareSlot(m))}
                          >+</button>
                          <button
                            type="button"
                            class="picker-name"
                            onclick={() => {
                              compareExpandedAliases = {
                                ...compareExpandedAliases,
                                [m.alias]: !expanded,
                              };
                            }}
                          >
                            <span>{m.alias}</span>
                            <span class="picker-flags">
                              {#if m.isLoaded}<span class="badge small loaded">Loaded</span>{/if}
                              {#if m.isCached}<span class="badge small cached">Downloaded</span>
                              {:else}<span class="badge small">Remote</span>{/if}
                              {#if variants.length}
                                <span class="muted small">{variants.length} var</span>
                              {/if}
                            </span>
                          </button>
                        </div>
                        {#if expanded && variants.length}
                          <div class="picker-variants">
                            {#each variants as v (v.id)}
                              {@const badge = accelBadgeInfo(v.deviceType, v.executionProvider)}
                              {@const key = compareSlotKey(m.alias, v.id)}
                              <div class="picker-variant-row">
                                <button
                                  type="button"
                                  class="picker-add"
                                  disabled={compareSlots.length >= COMPARE_MAX_SLOTS ||
                                    compareSlots.some((s) => s.key === key)}
                                  onclick={() => addCompareSlot(makeCompareSlot(m, v))}
                                >+</button>
                                <span class="accel-badge {badge.cls}">{badge.label}</span>
                                {#if v.fileSizeMb}
                                  <span class="muted small">{Math.round(v.fileSizeMb)} MB</span>
                                {/if}
                                {#if v.cached}
                                  <span class="badge small cached">Downloaded</span>
                                {:else}
                                  <span class="badge small">Not downloaded</span>
                                {/if}
                                {#if loadedPoolEntries.some((e) => e.variantId === v.id)}
                                  <span class="badge small loaded">Loaded</span>
                                {/if}
                              </div>
                            {/each}
                          </div>
                        {/if}
                      </div>
                    {:else}
                      <p class="muted small">No matching chat models.</p>
                    {/each}
                  </div>
                </div>
              {/if}
            </div>

            <form class="compare-composer" onsubmit={runComparison}>
              <textarea
                bind:value={comparePrompt}
                placeholder="Enter the same prompt for all selected models… (Ctrl/⌘+Enter to send)"
                rows={3}
                disabled={isComparing || comparePreparing || benchmarkRunInFlight}
                onkeydown={(e) => {
                  if ((isMac ? e.metaKey : e.ctrlKey) && e.key === "Enter") {
                    e.preventDefault();
                    runComparison(e);
                  }
                }}
              ></textarea>
              <div class="compare-composer-actions">
                <span
                  class="disabled-tip"
                  title={benchmarkRunInFlight ? "A benchmark run is active — stop it before running the Arena" : compareSlots.length < 2 ? "Add at least 2 models" : "Send prompt to all selected models"}
                >
                <button
                  type="submit"
                  class="compare-send"
                  aria-label="Run the arena"
                  disabled={compareSlots.length < 2 || !comparePrompt.trim() || isComparing || comparePreparing || benchmarkRunInFlight}
                  title={benchmarkRunInFlight ? "A benchmark run is active — stop it before running the Arena" : compareSlots.length < 2 ? "Add at least 2 models" : "Send prompt to all selected models"}
                >
                  {#if isComparing || comparePreparing}
                    <Icon name="loader" size={15} class="spin" />
                    <span>{comparePreparing ? "Preparing…" : "Running…"}</span>
                  {:else}
                    <Icon name="send" size={15} />
                    <span>Send</span>
                  {/if}
                </button>
                </span>
                {#if isComparing}
                  <button
                    type="button"
                    class="secondary small"
                    onclick={stopComparison}
                    disabled={compareStopRequested}
                    title="Stop after the slot currently generating finishes; it may already be done in the background."
                  >
                    {compareStopRequested ? "Stopping…" : "Stop"}
                  </button>
                {/if}
                {#if comparePrepStatus}
                  <span class="compare-prep-status">{comparePrepStatus}</span>
                {/if}
                {#if Object.keys(compareResults).length && !isComparing && !comparePreparing}
                  <button
                    type="button"
                    class="secondary small"
                    onclick={saveCurrentComparison}
                    title={compareHistoryWritable ? undefined : "Saved arena run history could not be read; check App Log."}
                  >Save</button>
                  <button type="button" class="secondary small" onclick={exportComparison}>Export MD</button>
                  <button
                    type="button"
                    class="secondary small"
                    onclick={() => {
                      compareResults = {};
                      compareReviewId = null;
                    }}
                  >Clear results</button>
                {/if}
              </div>
            </form>
          </div>

          {#if Object.keys(compareResults).length}
            {#if compareReviewId}
              <p class="muted small">Reviewing a saved arena run — ratings auto-save.</p>
            {/if}
            <div class="compare-results">
              {#each compareSlots as slot (slot.key)}
                {@const r = compareResults[slot.key] || {}}
                <div class="compare-card" class:has-error={!!r.error}>
                  <div class="card-header">
                    <strong title={slot.variantId || slot.alias}>{slot.label}</strong>
                    {#if r.status === "stopped"}<span class="badge">stopped</span>{/if}
                    {#if r.latencyMs != null}<span class="badge">{r.latencyMs}ms</span>{/if}
                    {#if r.nativeStreaming && r.ttftMs != null}<span class="badge" title="Time from request to first streamed text">{r.ttftMs}ms to first text</span>{/if}
                    {#if r.tokensOut != null}<span class="badge">{r.tokensOut} tok out</span>{/if}
                    {#if r.servedVariantId && r.servedVariantId !== slot.variantId}
                      <span class="badge" title="Actually-served variant">{r.servedVariantId}</span>
                    {/if}
                    {#if r.activeExecutionProvider}<span class="badge">{r.activeExecutionProvider}</span>{/if}
                  </div>
                  <div class="result-body">
                    {#if r.content}
                      <div class="result-content">
                        <MessageRenderer
                          content={r.content || ""}
                          isStreaming={compareStreamingSlotKey === slot.key}
                          assumeReasoning={getModelTags(slot.alias, state.models.find((m) => m.alias === slot.alias)?.info).includes("reasoning")}
                          prefilledThink={modelPrefillsThink(slot.alias)}
                          messageKey={`${compareRunGeneration}:${slot.key}`}
                        />
                      </div>
                      {#if r.status === "stopped" && typeof r.nativeStreaming === "boolean"}
                        <p class="muted small">
                          Stop was requested during this slot. Native generation may still have
                          continued; the text above is what Flint received before Stop took effect.
                        </p>
                      {/if}
                    {:else if isComparing}
                      <em>Waiting…</em>
                    {:else}
                      <em>No result yet.</em>
                    {/if}
                  </div>
                  <div class="rating">
                    <button type="button" class:selected={r.rating === "up"} disabled={isComparing || comparePreparing} onclick={() => setCompareRating(slot.key, "up")}>👍</button>
                    <button type="button" class:selected={r.rating === "down"} disabled={isComparing || comparePreparing} onclick={() => setCompareRating(slot.key, "down")}>👎</button>
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>

      {:else if currentView === "benchmark"}
        <div class="view benchmark-view">
          <BenchmarkPreview
            availableModels={chatPickerModels}
            activeRunId={benchmarkActiveRunId}
            knownAttemptIds={benchmarkKnownAttemptIds}
            runInFlight={benchmarkRunInFlight || isComparing || comparePreparing}
            otherInferenceActive={otherInferenceActiveForUi}
            runError={benchmarkRunError}
            onStart={startBenchmarkPreviewRun}
            onStop={stopBenchmarkPreviewRun}
            onResume={resumeBenchmarkPreviewRun}
          />
        </div>

      {:else if currentView === "settings"}
        <div class="view settings-view">
          <h2>Settings</h2>

          <div class="settings-section">
            <h3>System</h3>
            {#if !isDev}
              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-name" id="os-autostart-label">Launch Flint when the OS starts</span>
                  <span class="setting-desc">Registers Flint as a login item (Windows) or LaunchAgent (macOS).</span>
                </div>
                {#if osAutoStartEnabled === null}
                  <span class="setting-loading">…</span>
                {:else}
                  <label class="toggle-switch">
                    <input
                      type="checkbox"
                      checked={osAutoStartEnabled === true}
                      onchange={handleOsAutoStartToggle}
                      aria-labelledby="os-autostart-label"
                    />
                    <span class="toggle-track"></span>
                  </label>
                {/if}
              </div>
            {/if}
            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name" id="keep-service-background-label">Keep service running in background</span>
                <span class="setting-desc">
                  While the local service is running, closing the window hides Flint to the system
                  tray instead of quitting. Reopen or quit from the tray icon.
                </span>
              </div>
              <label class="toggle-switch">
                <input type="checkbox" bind:checked={keepServiceInBackground} onchange={persistChatCheckbox((v) => { keepServiceInBackground = v; })} aria-labelledby="keep-service-background-label" />
                <span class="toggle-track"></span>
              </label>
            </div>
          </div>

          <div class="settings-section">
            <h3>Web</h3>
            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name" id="web-tools-new-chats-label">Remember for new chats</span>
                <span class="setting-desc">
                  New chats on this device start with Web search on. The header checkbox changes
                  only the open conversation. Existing chats keep the setting stored on them.
                </span>
              </div>
              <label class="toggle-switch">
                <input
                  type="checkbox"
                  checked={webToolsForNewChats}
                  onchange={(event) => setWebToolsForNewChats((event.currentTarget as HTMLInputElement).checked)}
                  aria-labelledby="web-tools-new-chats-label"
                />
                <span class="toggle-track"></span>
              </label>
            </div>
            <label class="setting-name" for="web-host-blocklist">Hosts Flint will not contact</label>
            <textarea
              id="web-host-blocklist"
              rows="4"
              value={webHostBlocklistText}
              oninput={(event) => { webHostBlocklistText = (event.currentTarget as HTMLTextAreaElement).value; }}
              onblur={commitWebBlocklist}
              spellcheck="false"
            ></textarea>
            <span class="setting-desc">One hostname per line. example.com also blocks sub.example.com. Paths, ports, and wildcards are not rules.</span>
            {#if webBlocklistRejected.length > 0}
              <p>Rejected lines: {webBlocklistRejected.join(", ")}</p>
            {/if}
            <button type="button" class="small secondary" onclick={forgetWebApprovals}>
              Ask again for search and sites
            </button>
            <span class="setting-desc">This does not clear the blocklist or the new-chat default.</span>
          </div>

          <div class="settings-section">
            <h3>Startup</h3>
            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name" id="shared-host-label">Shared Foundry host</span>
                <span class="setting-desc">
                  Off by default. Applies the next time this runtime starts. Flint keeps its own cache
                  and does not fall back to an in-process manager if the shared host fails.
                  {#if sharedHost !== sharedHostApplied}
                    Restart Flint for this to take effect.
                  {/if}
                  {#if sharedHostSaveFailed}
                    The choice could not be saved.
                  {/if}
                </span>
              </div>
              <label class="toggle-switch">
                <input
                  type="checkbox"
                  checked={sharedHost}
                  onchange={(e) => setSharedHost((e.currentTarget as HTMLInputElement).checked)}
                  aria-labelledby="shared-host-label"
                />
                <span class="toggle-track"></span>
              </label>
            </div>
            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name" id="auto-start-service-label">Start local service automatically</span>
                <span class="setting-desc">Load the default model and start the inference service when Flint opens</span>
              </div>
              <label class="toggle-switch">
                <input type="checkbox" bind:checked={autoStartService} onchange={persistChatCheckbox((v) => { autoStartService = v; })} aria-labelledby="auto-start-service-label" />
                <span class="toggle-track"></span>
              </label>
            </div>

            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name" id="auto-refresh-catalog-label">Check model catalog on startup</span>
                <span class="setting-desc">
                  Contacts Microsoft's Foundry Local model catalog over the network on startup to list
                  models and check for updates. Turning this off skips recommendations and configured
                  model preloads for that launch; manual refresh and model actions may contact it later.
                  Accelerator setup is separate and may download runtime components automatically.
                </span>
              </div>
              <label class="toggle-switch">
                <input type="checkbox" bind:checked={autoRefreshCatalogOnStartup} onchange={persistChatCheckbox((v) => { autoRefreshCatalogOnStartup = v; setAutomaticCatalogRefreshEnabled(v); })} aria-labelledby="auto-refresh-catalog-label" />
                <span class="toggle-track"></span>
              </label>
            </div>

            {#if autoStartService}
              <div class="setting-row setting-row-indent">
                <label class="setting-info" for="default-chat-model">
                  <span class="setting-name">Default chat model</span>
                  <span class="setting-desc">Model to load on startup — "Last used" restores your previous session</span>
                </label>
                <select id="default-chat-model" bind:value={defaultChatAlias} onchange={persistChat}>
                  <option value="">Last used</option>
                  {#each state.models.filter((m: ModelInfo) => m.isCached) as m (m.alias)}
                    <option value={m.alias}>{m.alias}</option>
                  {/each}
                </select>
              </div>
              <div class="setting-row setting-row-indent">
                <label class="setting-info" for="default-audio-model">
                  <span class="setting-name">Default audio model</span>
                  <span class="setting-desc">STT model to pre-select on startup</span>
                </label>
                <select id="default-audio-model" bind:value={defaultAudioAlias} onchange={persistChat}>
                  <option value="">Last used</option>
                  {#each sttModels.filter((m: any) => m.isCached) as m (m.alias)}
                    <option value={m.alias}>{m.alias}</option>
                  {/each}
                </select>
              </div>
            {/if}
          </div>

          <div class="settings-section">
            <h3>Network</h3>
            <p class="setting-note">
              Edit port or bind address below, then use <strong>Apply &amp; restart</strong> so the
              service rebinds. Draft changes are saved for the next start even if you do not apply yet.
              The URL shown in Diagnostics / Integrations is usually
              <code>http://127.0.0.1:&lt;port&gt;/v1</code> for loopback clients even if the service
              listens on <code>0.0.0.0</code> or a LAN address. WSL2 clients in default NAT mode
              use the Windows host address from <strong>WSL clients</strong> instead.
            </p>

            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name">Port</span>
                <span class="setting-desc">Port the local inference service listens on (default: 5272)</span>
              </div>
              <input
                type="number"
                class="port-input"
                min="1024"
                max="65535"
                bind:value={networkPort}
                onchange={persistChat}
              />
            </div>

            <div class="setting-col">
              <div class="setting-info">
                <span class="setting-name">Bind address</span>
                <span class="setting-desc">Network interface the service listens on</span>
              </div>
              <div class="radio-group" role="radiogroup" aria-label="Bind address">
                <label class="radio-option">
                  <input type="radio" name="bind-addr" checked={!customBindOpen && networkBindAddress === '127.0.0.1'}
                    onchange={() => selectBindAddress('127.0.0.1')} />
                  <span class="radio-option-text">127.0.0.1 — loopback only <span class="badge-recommend">Recommended</span></span>
                </label>
                <label class="radio-option">
                  <input type="radio" name="bind-addr" checked={!customBindOpen && networkBindAddress === '0.0.0.0'}
                    onchange={() => selectBindAddress('0.0.0.0')} />
                  <span class="radio-option-text">0.0.0.0 — all interfaces</span>
                </label>
                <label class="radio-option">
                  <input type="radio" name="bind-addr" checked={customBindOpen}
                    onchange={openCustomBind} />
                  <span class="radio-option-text">Custom</span>
                </label>
                {#if customBindOpen}
                  <input
                    type="text"
                    class="custom-bind-input"
                    value={customBindDraft}
                    oninput={(e) => { customBindDraft = e.currentTarget.value; }}
                    onchange={(e) => commitCustomBindAddress(e.currentTarget.value)}
                    placeholder="e.g. 192.168.1.100"
                    aria-label="Custom bind address"
                  />
                {/if}
              </div>
              {#if !isLoopbackBind(networkBindAddress)}
                <div class="warning-banner">
                  Binding to {networkBindAddress || 'all interfaces'} exposes the local inference service to other machines on the same network. Ensure your OS firewall is configured appropriately.
                </div>
              {/if}
            </div>

            <div class="network-apply-row">
              <div class="setting-info">
                <span class="setting-name">Active settings</span>
                <span class="setting-desc">
                  {#if networkSettingsDirty}
                    Draft differs from applied: <code>{appliedNetworkBindAddress}:{appliedNetworkPort}</code>
                    → <code>{(networkBindAddress || '127.0.0.1').trim() || '…'}:{networkPort}</code>
                  {:else}
                    Listening config: <code>{appliedNetworkBindAddress}:{appliedNetworkPort}</code>
                    {#if state.serviceRunning}
                      (service running)
                    {:else}
                      (service stopped)
                    {/if}
                  {/if}
                </span>
              </div>
              <div class="network-apply-actions">
                {#if networkSettingsDirty}
                  <button
                    type="button"
                    class="btn-secondary"
                    onclick={discardNetworkSettings}
                    disabled={networkApplyBusy}
                  >Discard</button>
                {/if}
                <button
                  type="button"
                  class="btn-primary"
                  onclick={applyNetworkSettings}
                  disabled={networkApplyBusy || !networkSettingsDirty || benchmarkRunInFlight}
                  title={networkSettingsDirty
                    ? (state.serviceRunning ? 'Stop and restart the service with these settings' : 'Save for the next service start')
                    : 'No network changes to apply'}
                >
                  {#if networkApplyBusy}
                    Applying…
                  {:else if state.serviceRunning}
                    Apply &amp; restart
                  {:else}
                    Apply
                  {/if}
                </button>
              </div>
            </div>
          </div>

          {#if isWindowsHost}
            <div class="settings-section">
              <h3>WSL clients</h3>
              <p class="setting-note">
                Tools running inside WSL2 (OpenClaw, OpenCode, …) cannot reach
                <code>127.0.0.1</code> on Windows in WSL's default NAT mode — the WSL VM has its own
                loopback. WSL <strong>mirrored networking</strong> fixes this: the usual
                <code>http://127.0.0.1:{appliedNetworkPort}/v1</code> URL works from inside WSL,
                Flint keeps the recommended loopback-only bind, and automatic model loading keeps
                working (it trusts loopback callers only).
              </p>

              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-name">Mirrored networking</span>
                  <span class="setting-desc">
                    {#if !wslStatus}
                      Check whether WSL is installed and how it is configured.
                    {:else if !wslStatus.wslPresent}
                      WSL was not detected on this machine.
                    {:else if wslStatus.mirrored}
                      Enabled in <code>{wslStatus.configPath}</code> — WSL clients use
                      <code>http://127.0.0.1:{appliedNetworkPort}/v1</code>.
                    {:else if wslStatus.mirroredSupported}
                      WSL {wslStatus.wslVersion} is in {wslStatus.networkingMode || 'NAT (default)'} mode —
                      mirrored networking is available but not enabled.
                    {:else}
                      WSL detected{wslStatus.wslVersion ? ` (version ${wslStatus.wslVersion})` : ''}, but mirrored
                      networking needs WSL 2.0+ (run <code>wsl --update</code>) on Windows 11 22H2 or newer.
                      Use the manual NAT setup below instead.
                    {/if}
                  </span>
                </div>
                <div class="network-apply-actions">
                  <button type="button" class="btn-secondary" onclick={refreshWslStatus} disabled={wslBusy}>
                    {wslBusy ? 'Working…' : wslStatus ? 'Re-check' : 'Check WSL'}
                  </button>
                  {#if wslStatus?.wslPresent && wslStatus.mirroredSupported && !wslStatus.mirrored}
                    <button type="button" class="btn-primary" onclick={enableWslMirrored} disabled={wslBusy}>
                      Enable mirrored networking
                    </button>
                  {/if}
                  {#if wslRestartPending}
                    <button type="button" class="btn-primary" onclick={restartWsl} disabled={wslBusy}>
                      Restart WSL now
                    </button>
                  {/if}
                </div>
              </div>

              {#if wslMessage}
                <p class="setting-note">{wslMessage}</p>
              {/if}
              {#if wslRestartPending}
                <div class="warning-banner">
                  The config change applies when WSL restarts. "Restart WSL now" runs
                  <code>wsl --shutdown</code>, which terminates every running WSL distro and anything
                  inside them — or simply close your WSL terminals, and it applies the next time WSL starts.
                </div>
              {/if}

              <div class="setting-col">
                <button
                  type="button"
                  class="btn-secondary"
                  onclick={() => (wslNatHelpOpen = !wslNatHelpOpen)}
                >{wslNatHelpOpen ? 'Hide' : 'Show'} manual setup (keep NAT mode)</button>
                {#if wslNatHelpOpen}
                  <div class="setting-note">
                    <p>
                      To keep NAT mode instead, WSL clients must connect to the Windows host address
                      rather than loopback:
                    </p>
                    <ol>
                      <li>
                        Inside WSL, find the host address:
                        <code>ip route show default | awk '&#123;print $3&#125;'</code>
                        (typically <code>172.x.x.1</code>; it can change between reboots).
                      </li>
                      <li>
                        Set <strong>Bind address</strong> above to <code>0.0.0.0</code> and use
                        <strong>Apply &amp; restart</strong> — with the loopback-only bind, the service
                        is unreachable from WSL.
                      </li>
                      <li>
                        Allow the port through Windows Firewall, scoped to the WSL adapter so it stays
                        closed to the rest of the LAN (admin PowerShell):<br />
                        <code>New-NetFirewallRule -DisplayName "Flint WSL" -Direction Inbound -Protocol TCP -LocalPort {appliedNetworkPort} -InterfaceAlias "vEthernet (WSL)" -Action Allow</code><br />
                        On newer builds the adapter is named <code>vEthernet (WSL (Hyper-V firewall))</code> —
                        check <code>Get-NetAdapter</code> if the rule does not take.
                      </li>
                      <li>
                        Point the WSL tool at <code>http://&lt;host address&gt;:{appliedNetworkPort}/v1</code>.
                      </li>
                      <li>
                        Load the model in Flint first: requests that do not arrive over loopback are
                        served, but never trigger an automatic model load.
                      </li>
                    </ol>
                  </div>
                {/if}
              </div>
            </div>
          {/if}

          <div class="settings-section">
            <h3>Preview features</h3>
            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name" id="benchmark-preview-label">Benchmark Preview</span>
                <span class="setting-desc">
                  Adds a "Benchmark" entry under Build for measured, repeatable multi-model runs
                  (distinct from Model Arena's one-shot side-by-side compare). Early preview —
                  off by default.
                  {#if benchmarkRunInFlight}
                    <br /><strong>Disabled while a benchmark run is active</strong> — stop the run first.
                  {/if}
                </span>
              </div>
              <label class="toggle-switch">
                <input
                  type="checkbox"
                  bind:checked={benchmarkPreviewEnabled}
                  onchange={persistChatCheckbox((v) => { benchmarkPreviewEnabled = v; })}
                  disabled={benchmarkRunInFlight}
                  aria-labelledby="benchmark-preview-label"
                />
                <span class="toggle-track"></span>
              </label>
            </div>
          </div>

          <div class="settings-section">
            <h3>Developer</h3>
            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name" id="dev-tools-label">Developer tools</span>
                <span class="setting-desc">
                  Shows a button for opening the webview inspector, so a console is available
                  when something in the interface misbehaves. This only controls Flint's own
                  entry points — the inspector is built in, so {isMac ? '⌘⌥I' : 'F12 and Ctrl+Shift+I'}
                  {isMac ? 'works' : 'work'} either way. Close it from the inspector window.
                </span>
              </div>
              <label class="toggle-switch">
                <input
                  type="checkbox"
                  bind:checked={devToolsEnabled}
                  onchange={persistChatCheckbox((v) => { devToolsEnabled = v; if (!v) devToolsError = null; })}
                  aria-labelledby="dev-tools-label"
                />
                <span class="toggle-track"></span>
              </label>
            </div>
            {#if devToolsEnabled}
              <div class="setting-row">
                <div class="setting-info">
                  <span class="setting-name">Open developer tools</span>
                  {#if devToolsError}
                    <span class="setting-desc about-bad">Could not open: {devToolsError}</span>
                  {/if}
                </div>
                <button type="button" class="tiny" onclick={() => openDeveloperTools()}>Open</button>
              </div>
            {/if}
          </div>

          <div class="settings-section">
            <h3>Appearance</h3>
            <div class="setting-row">
              <div class="setting-info">
                <span class="setting-name">Theme</span>
              </div>
              <div class="theme-toggle-group">
                <button
                  class="theme-option"
                  class:active={theme === 'light'}
                  onclick={() => { theme = 'light'; }}
                  aria-pressed={theme === 'light'}
                >Light</button>
                <button
                  class="theme-option"
                  class:active={theme === 'dark'}
                  onclick={() => { theme = 'dark'; }}
                  aria-pressed={theme === 'dark'}
                >Dark</button>
              </div>
            </div>
          </div>

          <div class="settings-section">
            <h3>About</h3>
            <dl class="about-strip">
              <div class="about-row">
                <dt>Flint</dt>
                <dd>v{appVersion}</dd>
              </div>
              <div class="about-row">
                <dt>Node.js</dt>
                <dd class:about-ok={nodeVersionOk === true} class:about-bad={nodeVersionOk === false}>
                  {nodeVersionLabel}
                  <button type="button" class="tiny about-refresh" onclick={() => refreshNodeAboutLine()}>Recheck</button>
                </dd>
              </div>
              <div class="about-row">
                <dt>Foundry SDK</dt>
                <dd class:about-ok={foundryAbout.ok === true} class:about-bad={foundryAbout.ok === false}>
                  {foundryAbout.label}
                  <button type="button" class="tiny about-refresh" onclick={() => refreshFoundryAboutLine()}>Recheck</button>
                </dd>
              </div>
              <div class="about-row">
                <dt>Sidecar / Foundry</dt>
                <dd class:about-ok={state.ready} class:about-bad={!state.ready && !!state.error}>
                  {state.ready ? "Connected" : state.error ? "Not connected" : "Starting…"}
                </dd>
              </div>
              <div class="about-row">
                <dt>Client endpoint</dt>
                <dd>
                  {#if state.endpoint}
                    <code class="about-code">{state.endpoint}</code>
                  {:else}
                    <span class="muted">Not started</span>
                  {/if}
                </dd>
              </div>
              <div class="about-row">
                <dt>Updates</dt>
                <dd>
                  <span aria-live="polite">
                    {#if updateCheckState === "checking"}
                      <span class="muted">Checking…</span>
                    {:else if availableUpdate}
                      <strong>v{availableUpdate.version} available</strong>
                      {#if updateInstallState === "downloading"}
                        <span class="muted small"> · downloading{updateDownloadPercent != null ? ` ${updateDownloadPercent}%` : ""}</span>
                      {:else if updateInstallState === "ready"}
                        <span class="muted small"> · ready to restart</span>
                      {:else if updateInstallState === "deferred"}
                        <span class="muted small"> · deferred</span>
                      {:else if updateInstallError}
                        <span class="about-bad"> · {updateInstallError}</span>
                      {/if}
                    {:else if updateCheckError}
                      <span class="about-bad">Check failed: {updateCheckError}</span>
                    {:else if updateCheckState === "current"}
                      <span class="muted">No update available</span>
                    {:else}
                      <span class="muted">Not checked</span>
                    {/if}
                    {#if updateCheckAt && updateCheckState !== "checking"}
                      <span class="muted small"> · checked {new Date(updateCheckAt).toLocaleString()}</span>
                    {/if}
                  </span>
                  <button type="button" class="tiny" onclick={() => refreshUpdateStatus()} disabled={updateCheckBusy}>
                    {updateCheckBusy ? "Checking…" : "Check"}
                  </button>
                  {#if availableUpdate && updateInstallState !== "ready" && updateInstallState !== "downloading"}
                    <button type="button" class="tiny" onclick={() => installAvailableUpdate()}>Install</button>
                    <a class="tiny" href={`https://github.com/joelst/flint/releases/tag/v${availableUpdate.version}`} target="_blank" rel="noopener noreferrer">View release</a>
                    <button type="button" class="tiny" onclick={() => deferAvailableUpdate()}>Later</button>
                  {/if}
                  {#if updateInstallState === "ready"}
                    <button type="button" class="tiny" onclick={() => restartToApplyUpdate()}>Restart to update</button>
                    <button type="button" class="tiny" onclick={() => deferAvailableUpdate()}>Later</button>
                  {/if}
                </dd>
              </div>
            </dl>
            <p class="about-links">
              <a href="https://github.com/joelst/flint/releases" target="_blank" rel="noopener noreferrer">Releases</a>
              ·
              <button type="button" class="link-like" onclick={() => (currentView = "help")}>Help</button>
              ·
              <a href="https://github.com/joelst/flint/blob/main/docs/USER_GUIDE.md" target="_blank" rel="noopener noreferrer">User guide</a>
            </p>
          </div>
        </div>
      {/if}
    </section>
  </div>

  {#if showShortcutsHelp}
    <div class="shortcuts-overlay" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
      <button class="shortcuts-backdrop" onclick={() => { showShortcutsHelp = false; }} aria-label="Close keyboard shortcuts dialog"></button>
      <div class="shortcuts-dialog">
        <div class="shortcuts-header">
          <h3>Keyboard Shortcuts</h3>
          <button onclick={() => { showShortcutsHelp = false; }} aria-label="Close">×</button>
        </div>
        <table class="shortcuts-table">
          <tbody>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+Enter</td><td>Send message</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+Shift+N</td><td>New conversation</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+1</td><td>Chat</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+2</td><td>Models</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+3</td><td>Voice</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+4</td><td>Monitor</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+5</td><td>Integrations</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+6</td><td>Model Arena</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+,</td><td>Settings</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+B</td><td>Toggle sidebar</td></tr>
            <tr><td class="sk">{isMac ? '⌘' : 'Ctrl'}+Space</td><td>Toggle dictation</td></tr>
            {#if devToolsEnabled}
              <tr><td class="sk">{isMac ? '⌘⌥I' : 'Ctrl+Shift+I'}</td><td>Open developer tools</td></tr>
            {/if}
            <tr><td class="sk">?</td><td>Show this help</td></tr>
            <tr><td class="sk">Escape</td><td>Close this dialog</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  {/if}
</main>

<!--
  A background conversation can reach this prompt while another dialog is open.
  It stays outside the app shell, above the persona menu and the shortcuts
  overlay. The shell is inert, so those dialogs keep their edits and are not a
  second modal.
-->
{#if webConsentPrompt}
  <div class="web-consent-overlay" role="presentation">
    <div
      bind:this={webConsentDialog}
      class="persona-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="web-consent-title"
      tabindex="-1"
    >
      <div class="modal-header">
        <h3 id="web-consent-title">
          {webConsentPrompt.kind === "search"
            ? "Search the public web?"
            : `Open ${webConsentPrompt.host}?`}
        </h3>
      </div>
      <div class="modal-body">
        {#if webConsentPrompt.kind === "search"}
          <p>Allow this public web search?</p>
          {#if webConsentPrompt.afterWebText}
            <p>This query was written after the model read web content.</p>
          {/if}
          <p><strong>{webConsentPrompt.query}</strong></p>
          <p>
            The exact query is sent to DuckDuckGo over HTTPS. The request identifies Flint
            with the user agent Flint-Web-Tool/1.0. Results are untrusted reference text.
            A page can still persuade a weak model to put private text into a later query.
          </p>
        {:else}
          <p>
            {#if webConsentPrompt.redirect}
              This page redirects to a different site. Opening it contacts
            {:else}
              This address came from the search results. Opening it contacts
            {/if}
            <strong>{webConsentPrompt.host}</strong>. The page text is untrusted.
            Images on the page may be fetched.
          </p>
          <p class="web-consent-url">{webConsentPrompt.url}</p>
          {#if webConsentGrantTarget}
            <p>
              Allow all URLs applies to every public site in
              <strong>{webConsentGrantTarget.label}</strong>
              until the page reloads.
            </p>
            {#if webConsentGrantTarget.background}
              <p>This request is from that conversation, not the one open now.</p>
            {/if}
          {/if}
        {/if}
      </div>
      <div class="web-consent-actions">
        {#if webConsentPrompt.kind === "search"}
          <button type="button" onclick={(event) => acceptConsentChoice(event, "once")}>{webConsentPrompt.afterWebText ? "Allow" : "Just this search"}</button>
          <button type="button" onclick={(event) => acceptConsentChoice(event, "session")}>This session</button>
          <button type="button" onclick={(event) => acceptConsentChoice(event, "forever")}>Always</button>
        {:else}
          <button type="button" onclick={(event) => acceptConsentChoice(event, "once")}>This site once</button>
          <button type="button" onclick={(event) => acceptConsentChoice(event, "session")}>This site this session</button>
          <button type="button" onclick={(event) => acceptConsentChoice(event, "forever")}>Always allow this site</button>
          {#if webConsentGrantTarget}
            <button type="button" onclick={(event) => acceptConsentChoice(event, "all-urls")}>Allow all URLs in {webConsentGrantTarget.label}</button>
          {/if}
        {/if}
        <button type="button" class="secondary" onclick={(event) => acceptConsentChoice(event, null)}>Don't allow</button>
      </div>
    </div>
  </div>
{/if}

<style>
  /* Inline SVG icons sit on the text baseline */
  :global(svg[aria-hidden="true"]) {
    display: inline-block;
    vertical-align: -0.175em;
    flex-shrink: 0;
  }

  :root {
    font-family: Inter, system-ui, Avenir, Helvetica, Arial, sans-serif;
    font-size: 15px;
    line-height: 1.5;

    /* Theme variables - dark defaults */
    --bg: #1a1a1e;
    --fg: #e8e8e8;
    --header-bg: #111114;
    --sidebar-bg: #111114;
    --panel-bg: #222226;
    --border: #2a2a30;
    --accent: #3b82f6;
    --accent-fg: #111;
    --muted: #888;
    --success: #4ade80;
    --warning: #facc15;
    --surface: var(--panel-bg);
    --text: var(--fg);
    --text-muted: var(--muted);
    --danger: #f87171;
    --input-bg: #222226;
    /* #001639 sits on #1a1a1e and the button disappears. This blue stays
       distinct and keeps white text above 4.5:1. */
    --button-bg: #1d4ed8;
    --danger-btn-bg: #9f1239;
    --danger-btn-fg: #fff;
    --subtle-bg: #2a2a30;
    --messages-bg: #16161a;
  }

  :global([data-theme="light"]) {
    --bg: #f8f9fa;
    --fg: #212529;
    --header-bg: #ffffff;
    --sidebar-bg: #f1f3f5;
    --panel-bg: #ffffff;
    --border: #dee2e6;
    --accent: #0d6efd;
    --accent-fg: #fff;
    --muted: #6c757d;
    --success: #198754;
    --warning: #b45309;
    --surface: var(--panel-bg);
    --text: var(--fg);
    --text-muted: var(--muted);
    --danger: #dc3545;
    --input-bg: #ffffff;
    --button-bg: #001639;
    --danger-btn-bg: #9f1239;
    --danger-btn-fg: #fff;
    --subtle-bg: #e9ecef;
    --messages-bg: #f8f9fa;
  }

  /* Ensure body and html follow the theme background and have no default margins */
  :global(html),
  :global(body) {
    margin: 0;
    padding: 0;
    background-color: var(--bg);
    color: var(--fg);
  }

  :global(html) {
    height: 100%;
    color-scheme: dark;
  }

  :global(html[data-theme="light"]) {
    color-scheme: light;
  }

  :global(body) {
    height: 100%;
  }

  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
    background: var(--bg);
    color: var(--fg);
  }

  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 20px;
    background: var(--header-bg);
    border-bottom: 1px solid var(--border);
    flex-shrink: 0;
  }

  .brand {
    font-size: 1.25rem;
    display: flex;
    gap: 8px;
    align-items: center;
  }

  .brand-logo {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    display: block;
    object-fit: contain;
  }

  .status-bar {
    display: flex;
    align-items: center;
    gap: 16px;
    font-size: 0.875rem;
    flex: 1;
    min-width: 0;
    overflow: hidden;
  }

  .status {
    color: var(--muted);
  }

  .status.ready {
    color: var(--success);
  }

  .status.error {
    color: var(--danger);
  }

  .endpoint {
    font-family: ui-monospace, monospace;
    font-size: 0.8rem;
    background: var(--subtle-bg);
    padding: 2px 6px;
    border-radius: 3px;
  }

  .accel {
    font-size: 0.75rem;
    background: color-mix(in srgb, var(--success) 20%, var(--panel-bg));
    padding: 1px 5px;
    border-radius: 3px;
    color: var(--success);
  }

  .loaded-models {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px 6px;
    max-width: min(520px, 42vw);
  }

  .current-model {
    font-size: 0.75rem;
    background: color-mix(in srgb, var(--warning) 20%, var(--panel-bg));
    padding: 1px 6px;
    border-radius: 3px;
    color: var(--fg);
    display: inline-flex;
    align-items: center;
    gap: 3px;
    max-width: 220px;
    cursor: default;
  }

  .current-model.is-chat {
    background: color-mix(in srgb, var(--accent) 22%, var(--panel-bg));
    outline: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
  }

  .cm-alias {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 120px;
  }

  .cm-variant {
    font-size: 0.65rem;
    font-family: monospace;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 72px;
  }

  .service-badge {
    font-size: 0.7rem;
    padding: 1px 6px;
    border-radius: 3px;
    background: var(--panel-bg);
  }
  .service-badge.running {
    background: color-mix(in srgb, var(--success) 30%, var(--panel-bg));
    color: var(--success);
  }
  .service-badge.unknown {
    background: color-mix(in srgb, var(--warning) 30%, var(--panel-bg));
    color: var(--warning);
  }

  button.tiny {
    font-size: 0.7rem;
    padding: 1px 6px;
    background: var(--panel-bg);
    border: 1px solid var(--border);
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  /* Global `button` is white text on the navy fill. Tiny buttons sit on the
     panel instead, which is white in light mode — without this the Check and
     Recheck labels disappear. Danger buttons keep their own color. */
  button.tiny:not(.danger-btn) {
    color: var(--fg);
  }

  a.tiny {
    font-size: 0.7rem;
    padding: 1px 6px;
    background: var(--panel-bg);
    border: 1px solid var(--border);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: inherit;
    text-decoration: none;
    border-radius: 3px;
  }

  a.tiny:hover {
    color: var(--accent);
  }

  .inline-spinner,
  .startup-spinner {
    display: inline-block;
    border-radius: 999px;
    border: 2px solid color-mix(in srgb, var(--accent) 25%, var(--border));
    border-top-color: var(--accent);
    animation: spin 0.8s linear infinite;
    flex: 0 0 auto;
  }

  .inline-spinner {
    width: 0.75rem;
    height: 0.75rem;
  }

  .theme-toggle {
    background: none;
    color: var(--fg);
    border: 1px solid var(--border);
    width: 30px;
    height: 30px;
    padding: 0;
    border-radius: 4px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .theme-toggle-icon {
    display: block;
    width: 16px;
    height: 16px;
    flex: 0 0 auto;
  }

  .status-msg {
    color: var(--muted);
    font-size: 0.8rem;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
  }

  .body {
    display: flex;
    flex: 1;
    min-height: 0;
  }

  .sidebar {
    width: 200px;
    background: var(--sidebar-bg);
    border-right: 1px solid var(--border);
    padding: 12px 0;
    display: flex;
    flex-direction: column;
  }

  .nav-section + .nav-section {
    margin-top: 10px;
  }

  .nav-section-label {
    display: block;
    padding: 8px 20px 4px;
    font-size: 0.7rem;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .sidebar.collapsed .nav-section-label {
    display: none;
  }

  .sidebar.collapsed .nav-section + .nav-section {
    margin-top: 2px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
  }

  .nav-item {
    display: block;
    width: 100%;
    text-align: left;
    padding: 10px 20px;
    background: none;
    border: none;
    color: var(--fg);
    font-size: 0.95rem;
    cursor: pointer;
    position: relative;
  }

  .nav-item:hover {
    background: color-mix(in srgb, var(--sidebar-bg) 70%, var(--panel-bg));
  }

  .nav-item.active {
    background: var(--panel-bg);
    color: var(--fg);
  }

  .nav-item.active::before {
    content: '';
    position: absolute;
    left: 5px;
    top: 6px;
    bottom: 6px;
    width: 3px;
    background: var(--accent);
    border-radius: 2px;
  }

  .sidebar-footer {
    margin-top: auto;
    padding: 16px 20px;
    font-size: 0.75rem;
    color: var(--muted);
  }

  .sidebar.collapsed {
    width: 52px;
  }

  .sidebar.collapsed .nav-item {
    padding: 10px 8px;
    text-align: center;
    font-size: 1.1rem;
  }

  .sidebar.collapsed .nav-item.active::before {
    left: 3px;
    top: 4px;
    bottom: 4px;
  }

  .collapse-toggle {
    font-size: 0.9rem;
    padding: 6px 20px !important;
    margin-bottom: 8px;
    opacity: 0.7;
    display: flex;
    justify-content: flex-start;
    align-items: center;
  }

  .collapse-icon {
    width: 18px;
    height: 18px;
    display: block;
    transition: transform 0.2s ease;
  }

  .collapse-icon.collapsed {
    transform: scaleX(-1);
  }

  .sidebar.collapsed .collapse-toggle {
    padding: 6px 8px !important;
    justify-content: center;
  }

  .nav-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-right: 8px;
    width: 1.2em;
  }

  .nav-icon-svg {
    width: 1.05em;
    height: 1.05em;
    stroke: currentColor;
    fill: none;
    flex: 0 0 auto;
  }

  .nav-label {
    display: inline;
  }

  .sidebar.collapsed .nav-label {
    display: none;
  }

  .sidebar.collapsed .nav-icon {
    margin-right: 0;
  }

  .content {
    flex: 1;
    padding: 24px;
    overflow: auto;
    background: var(--bg);
  }

  h2 {
    margin-top: 0;
    margin-bottom: 16px;
  }

  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
    margin-bottom: 16px;
  }

  /* Search, sort, and Add share one height. The text field's padding otherwise
     makes it taller than the native select and the button, and the row then
     hangs the field below the rest. */
  .toolbar > input,
  .toolbar > select,
  .toolbar > button {
    box-sizing: border-box;
    height: 36px;
    margin: 0;
  }

  .toolbar > input,
  .toolbar > select {
    padding: 0 12px;
  }

  .toolbar > button {
    padding: 0 12px;
    display: inline-flex;
    align-items: center;
  }

  .toolbar select {
    flex: 0 0 auto;
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    border-radius: 6px;
  }

  .catalog-refresh-status {
    margin-left: auto;
    color: var(--muted);
    font-size: 0.78rem;
  }

  .catalog-refresh-status.error {
    color: var(--danger);
  }

  .accel-panel {
    margin: 0 0 14px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--subtle-bg);
  }

  .accel-panel-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .accel-panel-row label {
    font-size: 0.85rem;
    color: var(--muted);
  }

  .accel-panel-row select {
    min-width: 260px;
    padding: 6px 8px;
    background: var(--input-bg);
    color: var(--fg);
    border: 1px solid var(--border);
    border-radius: 6px;
  }

  /* The panel fill is --subtle-bg, and a plain secondary button uses that same
     fill with no border, so Recheck Providers disappears in both themes. */
  .accel-panel-row button.accel-recheck {
    background: var(--panel-bg);
    color: var(--fg);
    border: 1px solid var(--muted);
  }

  .ep-status-list {
    margin-top: 8px;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }

  .ep-pill {
    font-size: 0.75rem;
    padding: 2px 8px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--danger) 18%, var(--panel-bg));
    color: var(--fg);
    border: 1px solid color-mix(in srgb, var(--danger) 40%, var(--border));
  }

  .ep-pill.ready {
    background: color-mix(in srgb, #16a34a 20%, var(--panel-bg));
    border-color: color-mix(in srgb, #16a34a 40%, var(--border));
  }

  input {
    flex: 1;
    padding: 8px 12px;
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    border-radius: 6px;
  }

  /* Native <select> closed boxes otherwise keep the OS light combobox look. Specific
     pickers override padding/min-width; color-scheme on html themes the open list. */
  select {
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    border-radius: 6px;
  }

  /* The flex/padding above is for text fields sharing a row with a button. Toggles are
     sized by the UA; letting them flex-grow strands the box far left of its label text. */
  input[type="checkbox"],
  input[type="radio"] {
    flex: 0 0 auto;
    padding: 0;
  }

  .model-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 12px;
  }

  .family-heading {
    grid-column: 1 / -1;
    margin: 8px 0 0;
    padding-bottom: 4px;
    border-bottom: 1px solid var(--border);
    color: var(--muted);
    font-size: 0.8rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .family-heading:first-child {
    margin-top: 0;
  }

  .model-card {
    background: var(--panel-bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 14px;
  }

  .model-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
  }

  .badges {
    display: flex;
    gap: 4px;
  }

  .badge {
    font-size: 0.7rem;
    padding: 1px 6px;
    border-radius: 3px;
    background: var(--subtle-bg);
    color: var(--fg);
  }

  .badge.cached {
    background: #166534;
    color: #86efac;
  }
  .badge.loaded {
    background: #1e40af;
    color: #93c5fd;
  }
  .badge.update {
    background: color-mix(in srgb, var(--warning) 22%, transparent);
    color: var(--warning);
  }

  .badge.warn {
    background: #7c2d12;
    color: #fed7aa;
  }

  .badge.small {
    font-size: 0.68rem;
    padding: 1px 5px;
  }

  .model-meta {
    display: grid;
    gap: 4px;
    font-size: 0.8rem;
    color: var(--muted);
    margin-bottom: 12px;
  }

  .meta-badges {
    display: inline-flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-left: 4px;
    vertical-align: middle;
  }

  .meta-badge {
    display: inline-flex;
    align-items: center;
    padding: 1px 6px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--subtle-bg);
    color: var(--fg);
    font-size: 0.72rem;
    line-height: 1.2;
  }

  .model-short-desc {
    line-height: 1.25;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }

  .model-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
  }

  /* Pool panel */
  .pool-panel {
    background: var(--panel-bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px 16px;
    margin-bottom: 16px;
  }

  .pool-panel-header {
    display: flex;
    align-items: baseline;
    gap: 16px;
    margin-bottom: 10px;
  }

  .pool-panel-header h3 {
    margin: 0;
    font-size: 0.9rem;
    font-weight: 600;
  }

  .pool-mem {
    font-size: 0.78rem;
    color: var(--muted);
  }

  .pool-table {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .pool-row {
    display: flex;
    align-items: center;
    gap: 10px;
    font-size: 0.82rem;
    padding: 4px 0;
    border-bottom: 1px solid var(--border);
  }

  .pool-row:last-child {
    border-bottom: none;
  }

  .pool-alias {
    font-weight: 500;
    min-width: 120px;
  }

  .pool-variant {
    color: var(--muted);
    font-family: monospace;
    font-size: 0.75rem;
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .pool-tokens {
    font-size: 0.75rem;
    color: var(--muted);
    white-space: nowrap;
  }

  /* Variant section */
  .variant-section {
    margin: 8px 0;
    padding: 0;
  }

  .variant-toggle {
    background: none;
    border: 1px solid var(--border);
    border-radius: 4px;
    color: var(--muted);
    cursor: pointer;
    font-size: 0.75rem;
    padding: 3px 8px;
  }

  .variant-toggle:hover {
    color: var(--fg);
    border-color: var(--accent);
  }

  .variant-list {
    margin-top: 6px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    border-left: 2px solid var(--border);
    padding-left: 10px;
  }

  .variant-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px 8px;
    font-size: 0.8rem;
    padding: 4px 0;
  }

  .variant-row.variant-active {
    background: color-mix(in srgb, var(--accent) 10%, transparent);
    border-radius: 4px;
    padding: 4px 6px;
  }

  .variant-actions {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    margin-left: auto;
  }

  .model-update-notice {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px 12px;
    margin-bottom: 12px;
    padding: 10px 12px;
    border: 1px solid color-mix(in srgb, var(--warning) 45%, var(--border));
    border-radius: 6px;
    background: color-mix(in srgb, var(--warning) 10%, var(--panel-bg));
    color: var(--warning);
    font-size: 0.82rem;
  }

  .update-btn {
    border-color: color-mix(in srgb, var(--warning) 55%, var(--border));
    color: var(--warning);
  }

  .current-chat-badge {
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    color: var(--accent);
  }

  .accel-badge {
    display: inline-block;
    font-size: 0.68rem;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 4px;
    white-space: nowrap;
    letter-spacing: 0.01em;
    border: 1px solid transparent;
    /* default (Generic/CPU) */
    background: #1e293b;
    color: #94a3b8;
    border-color: #334155;
  }
  /* NVIDIA: CUDA / TensorRT */
  .ep-cuda, .ep-tensorrt {
    background: #0e2a12;
    color: #76b900;
    border-color: #2a5a0a;
  }
  /* AMD: Vitis */
  .ep-vitis {
    background: #2a0a0a;
    color: #ff3e00;
    border-color: #5a1010;
  }
  /* Intel: OpenVINO */
  .ep-openvino {
    background: #0a1a2e;
    color: #54aaff;
    border-color: #0057ae;
  }
  /* Qualcomm: QNN */
  .ep-qnn {
    background: #0a1a2a;
    color: #3399ff;
    border-color: #0048a8;
  }
  /* Microsoft: DirectML */
  .ep-dml {
    background: #0a1428;
    color: #50b0f0;
    border-color: #005eb8;
  }
  /* WebGPU */
  .ep-webgpu {
    background: #1a0e2a;
    color: #c084fc;
    border-color: #6b21a8;
  }

  .variant-size {
    font-size: 0.75rem;
    color: var(--muted);
  }

  button.small {
    font-size: 0.75rem;
    padding: 2px 8px;
    /* `.small` later sets muted text for labels. On a button that wins over
       `color: white`, so Unload / Clear display / Export sit gray on the navy fill. */
    color: #fff;
  }

  button.small.secondary {
    color: var(--fg);
  }

  button.small.danger-btn {
    color: var(--danger-btn-fg);
  }

  button.small.update-btn {
    background: var(--subtle-bg);
    color: var(--fg);
  }

  /* Startup toggle */
  .startup-toggle {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 0.78rem;
    color: var(--muted);
    cursor: pointer;
    user-select: none;
  }

  .startup-toggle input[type="checkbox"] {
    cursor: pointer;
  }

  .startup-variant-hint {
    font-size: 0.72rem;
    opacity: 0.65;
    font-family: monospace;
  }

  button.danger-btn {
    background: var(--danger-btn-bg);
    border: 1px solid var(--danger-btn-bg);
    color: var(--danger-btn-fg);
  }

  .model-details {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px dashed var(--border);
    display: grid;
    gap: 6px;
    font-size: 0.78rem;
    color: var(--muted);
  }

  .model-modal-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 210;
  }

  .model-modal {
    background: var(--panel-bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    width: min(700px, 94vw);
    max-height: 85vh;
    overflow: auto;
    box-shadow: 0 10px 40px rgba(0, 0, 0, 0.3);
  }

  .model-detail-grid {
    display: grid;
    gap: 8px;
    font-size: 0.85rem;
    color: var(--muted);
  }

  .byom-modal .modal-body { display: flex; flex-direction: column; gap: 10px; }
  .byom-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .byom-row label { font-size: 0.8rem; color: var(--muted); min-width: 74px; }
  .byom-row input[type="text"] { flex: 1; min-width: 180px; }
  .byom-path {
    font-family: var(--mono, monospace);
    font-size: 0.75rem;
    color: var(--muted);
    overflow-wrap: anywhere;
    flex: 1;
  }
  .byom-verdict { border-radius: 6px; padding: 8px 10px; font-size: 0.82rem; }
  .byom-verdict.good { border: 1px solid var(--border); }
  .byom-verdict.bad { border: 1px solid #b4462e; }
  .byom-verdict ul { margin: 6px 0 0; padding-left: 18px; }
  .byom-facts { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 6px; color: var(--muted); }
  .byom-warnings, .byom-errors { margin: 0; padding-left: 18px; font-size: 0.78rem; }
  .byom-warnings { color: var(--muted); }
  .byom-errors { color: #d2603f; }
  .byom-template { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .byom-tpl-field { display: flex; flex-direction: column; gap: 3px; }
  .byom-tpl-field label { font-size: 0.75rem; color: var(--muted); text-transform: capitalize; }
  .byom-tpl-field textarea {
    font-family: var(--mono, monospace);
    font-size: 0.75rem;
    resize: vertical;
    width: 100%;
    box-sizing: border-box;
  }
  .byom-footer { display: flex; gap: 8px; justify-content: flex-end; padding: 10px 14px; }
  .sort-label { font-size: 0.8rem; color: var(--muted); }

  button {
    padding: 6px 12px;
    background: var(--button-bg);
    color: white;
    border: none;
    border-radius: 5px;
    cursor: pointer;
    font-size: 0.85rem;
  }

  button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  button.secondary {
    background: var(--panel-bg);
    color: var(--fg);
    border: 1px solid color-mix(in srgb, var(--fg) 35%, var(--border));
  }

  .disabled-tip {
    display: inline-flex;
  }
  /* Disabled controls do not show a title in WebView2, so the wrapper owns it. */
  .disabled-tip button:disabled {
    pointer-events: none;
  }

  .storage-error {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 0 0 12px;
    padding: 10px 14px;
    border-radius: 10px;
    border: 1px solid color-mix(in srgb, var(--danger, #e5484d) 45%, var(--border));
    background: color-mix(in srgb, var(--danger, #e5484d) 10%, var(--panel-bg));
    max-width: 720px;
    font-size: 13px;
  }

  /* The export succeeded. Neutral by default, and cautioned rather than alarmed when the
     result carries a caveat, so a written file is never dressed as a failed one. */
  .storage-notice {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 0 0 12px;
    padding: 10px 14px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--panel-bg);
    max-width: 720px;
    font-size: 13px;
  }

  .storage-notice.caution {
    border-color: color-mix(in srgb, var(--warning, #f5a524) 45%, var(--border));
    background: color-mix(in srgb, var(--warning, #f5a524) 10%, var(--panel-bg));
  }

  .storage-risk {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin: 0 0 12px;
    padding: 10px 14px;
    border-radius: 10px;
    border: 1px solid color-mix(in srgb, var(--warning, #f5a524) 50%, var(--border));
    background: color-mix(in srgb, var(--warning, #f5a524) 12%, var(--panel-bg));
    max-width: 720px;
    font-size: 13px;
  }

  .storage-risk-text {
    flex: 1;
    min-width: 0;
  }

  .storage-risk-action {
    flex: 0 0 auto;
    padding: 6px 12px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--panel-bg);
    color: var(--fg);
    font-size: 12px;
    cursor: pointer;
  }

  .storage-risk-action:hover:not(:disabled) {
    background: var(--panel-hover, rgba(127, 127, 127, 0.12));
  }

  .storage-risk-action:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .storage-error-text {
    flex: 1;
  }
  .storage-error-dismiss {
    flex: none;
    background: transparent;
    border: 1px solid var(--border);
    border-radius: 6px;
    color: var(--text);
    cursor: pointer;
    font-size: 12px;
    padding: 4px 10px;
  }
  .first-run-coach {
    margin: 0 0 16px;
    padding: 14px 16px;
    border-radius: 10px;
    border: 1px solid color-mix(in srgb, var(--accent) 35%, var(--border));
    background: color-mix(in srgb, var(--accent) 8%, var(--panel-bg));
    max-width: 720px;
  }
  .first-run-head {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    align-items: flex-start;
  }
  .first-run-head h3 {
    margin: 0 0 4px;
    font-size: 1rem;
  }
  .first-run-lede {
    margin: 0;
    font-size: 0.85rem;
    color: var(--muted);
    max-width: 52ch;
  }
  .first-run-dismiss {
    flex-shrink: 0;
    background: transparent;
    border: 1px solid var(--border);
    color: var(--muted);
    padding: 4px 10px;
    border-radius: 6px;
    font-size: 0.8rem;
    cursor: pointer;
  }
  .first-run-steps {
    margin: 12px 0 8px;
    padding-left: 1.25rem;
    display: flex;
    flex-direction: column;
    gap: 10px;
    font-size: 0.88rem;
  }
  .first-run-steps li {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px 10px;
  }
  .first-run-steps li.done strong {
    color: var(--success, #16a34a);
  }
  .first-run-steps .muted {
    flex: 1 1 100%;
    font-size: 0.8rem;
  }
  .first-run-ok {
    color: var(--success, #16a34a);
    font-size: 0.8rem;
  }
  .first-run-bad {
    color: var(--danger, #dc2626);
    font-size: 0.8rem;
  }
  .first-run-foot {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    align-items: center;
    margin-top: 4px;
  }
  .help-view {
    max-width: 640px;
  }
  .help-lede {
    color: var(--muted);
    font-size: 0.95rem;
    line-height: 1.45;
  }
  .help-section {
    margin-top: 1.25rem;
  }
  .help-section h3 {
    margin: 0 0 0.5rem;
    font-size: 0.95rem;
  }
  .help-section ul,
  .help-steps {
    margin: 0.35rem 0 0;
    padding-left: 1.2rem;
    line-height: 1.5;
    font-size: 0.9rem;
  }
  .help-section kbd {
    font-size: 0.8em;
    padding: 1px 5px;
    border-radius: 4px;
    border: 1px solid var(--border);
    background: var(--subtle-bg, color-mix(in srgb, var(--fg) 6%, transparent));
  }
  .help-about {
    padding-top: 0.75rem;
    border-top: 1px solid var(--border);
  }
  .about-strip {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .about-row {
    display: grid;
    grid-template-columns: 9rem 1fr;
    gap: 8px 12px;
    align-items: baseline;
    font-size: 0.88rem;
  }
  .about-row dt {
    margin: 0;
    color: var(--muted);
    font-weight: 500;
  }
  .about-row dd {
    margin: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 10px;
  }
  .about-code {
    font-size: 0.82rem;
    word-break: break-all;
  }
  .about-ok {
    color: var(--success, #16a34a);
  }
  .about-bad {
    color: var(--danger, #dc2626);
  }
  .about-refresh {
    margin-left: 2px;
  }
  .about-links {
    margin: 12px 0 0;
    font-size: 0.88rem;
  }
  .about-links a {
    color: var(--accent);
  }

  .notice {
    background: color-mix(in srgb, var(--danger) 10%, var(--panel-bg));
    border: 1px solid color-mix(in srgb, var(--danger) 30%, var(--border));
    padding: 16px;
    border-radius: 8px;
    max-width: 520px;
  }

  .notice .error-guidance {
    white-space: pre-wrap;
    font-family: inherit;
    font-size: 0.9rem;
    line-height: 1.45;
    margin: 0.75rem 0;
    padding: 0.75rem;
    background: color-mix(in srgb, var(--panel-bg) 80%, #000);
    border-radius: 6px;
    max-height: 240px;
    overflow: auto;
  }

  .notice .small.muted {
    opacity: 0.85;
    font-size: 0.85rem;
  }

  .startup-status {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 0.75rem;
  }

  .startup-spinner {
    width: 1.15rem;
    height: 1.15rem;
  }

  .placeholder {
    color: var(--muted);
    font-style: italic;
  }

  .privacy {
    margin-top: 8px;
  }

  .recommendations {
    margin: 16px 0;
    padding: 12px;
    background: var(--subtle-bg);
    border-radius: 8px;
  }

  .recommendations h3 {
    margin: 0 0 8px;
    font-size: 1rem;
  }

  .starter-options {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .starter-card {
    background: var(--panel-bg);
    padding: 8px 12px;
    border-radius: 6px;
    min-width: 160px;
  }

  .starter-card .actions {
    margin-top: 6px;
  }

  .hardware-info {
    font-size: 0.8rem;
    color: var(--muted);
    margin-bottom: 8px;
  }

  .size {
    font-size: 0.7rem;
    color: var(--muted);
    margin-left: 6px;
  }

  .current-badge {
    font-size: 0.65rem;
    background: #4ade80;
    color: #111;
    padding: 1px 5px;
    border-radius: 3px;
    font-weight: bold;
    align-self: center;
  }

  .primary-chat {
    background: #22c55e !important;
    /* Dark text is 8.29:1 on this green; white is only 2.28:1. */
    color: #111 !important;
  }

  /* Chat styles */
  .chat-view {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .playground-subnav {
    display: inline-flex;
    gap: 2px;
    padding: 3px;
    margin-bottom: 10px;
    background: var(--sidebar-bg);
    border-radius: 8px;
    width: fit-content;
  }

  .playground-subnav button {
    border: none;
    background: none;
    padding: 5px 14px;
    border-radius: 6px;
    font-size: 0.85rem;
    color: var(--muted);
    cursor: pointer;
  }

  .playground-subnav button:hover {
    color: var(--fg);
  }

  .playground-subnav button.active {
    background: var(--panel-bg);
    color: var(--fg);
    font-weight: 600;
  }

  .chat-container {
    display: flex;
    flex: 1;
    gap: 0;
    min-height: 0;
  }

  .chat-main {
    flex: 1;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .chat-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    flex-wrap: wrap;
  }

  .chat-header-left {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }

  .chat-header-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .copy-as-code {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .copy-as-code select {
    max-width: 150px;
  }

  .chat-web-search {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    color: var(--fg);
    white-space: nowrap;
    cursor: pointer;
  }

  .chat-web-search input {
    margin: 0;
  }

  .chat-header h2 {
    margin: 0;
    font-size: 1.1rem;
    white-space: nowrap;
  }

  .chat-model-picker {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .chat-model-label {
    font-size: 0.8rem;
    color: var(--muted);
    white-space: nowrap;
  }

  .chat-model-picker select {
    max-width: min(280px, 42vw);
    padding: 4px 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--panel-bg);
    color: var(--fg);
    font-size: 0.9rem;
  }

  /* The stored model is missing locally; the option itself reads "(not installed)". */
  .chat-model-picker select.unavailable {
    border-color: var(--warning);
  }

  .messages {
    flex: 1;
    overflow-y: auto;
    background: var(--messages-bg);
    padding: 12px 16px;
    margin: 12px 12px 8px 12px;
    border-radius: 8px;
    border: 1px solid var(--border);
  }

  .empty-chat {
    color: var(--muted);
    text-align: center;
    padding: 40px 20px;
  }

  .empty-state-card {
    max-width: 420px;
    margin: 16px 0;
    padding: 20px 18px;
    border-radius: 10px;
    border: 1px dashed var(--border);
    background: color-mix(in srgb, var(--panel-bg) 90%, var(--subtle-bg, transparent));
  }
  .empty-state-card h3 {
    margin: 0 0 8px;
    font-size: 1rem;
  }
  .empty-state-card p {
    margin: 0 0 14px;
    font-size: 0.88rem;
    color: var(--muted);
    line-height: 1.45;
  }
  .empty-state-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .empty-state-compact {
    margin-top: 8px;
  }
  .empty-chat-card {
    margin: 24px auto;
    text-align: left;
  }

  .message {
    display: flex;
    gap: 8px;
    margin-bottom: 6px;
    align-items: flex-start;
  }

  .message.user {
    justify-content: flex-start;
    margin-left: 24px;
  }

  .message .role {
    font-size: 1.2rem;
    flex-shrink: 0;
    min-width: 24px;
    text-align: center;
  }

  .message .content {
    max-width: 70%;
    background: var(--panel-bg);
    padding: 10px 12px;
    border-radius: 8px;
    color: var(--fg);
  }

  .message.user .content {
    background: color-mix(in srgb, var(--accent) 25%, var(--panel-bg));
  }

  .message.summary {
    opacity: 0.92;
  }
  .message.summary .content {
    border-left: 3px solid var(--muted);
    background: var(--subtle-bg);
  }
  .summary-label {
    font-size: 0.65rem;
    color: var(--muted);
    font-weight: 600;
    margin-bottom: 3px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
  }

  .message.pinned {
    border-left: 3px solid var(--warning);
  }

  .pin-btn {
    font-size: 0.7rem;
    background: none;
    border: none;
    padding: 0 2px;
    margin-left: 2px;
    cursor: pointer;
    opacity: 0.5;
    color: var(--muted);
    line-height: 1;
  }
  .pin-btn:hover {
    opacity: 1;
  }
  .pin-btn.pinned {
    color: var(--warning);
    opacity: 1;
  }

  .condensed-hint {
    font-size: 0.65rem;
    font-style: italic;
    color: var(--muted);
    margin-bottom: 4px;
  }

  /* Shown in place of one message whose rendering threw, so the rest of the thread survives. */
  .message-render-error {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 8px 10px;
    border: 1px dashed var(--border);
    border-radius: 6px;
    color: var(--muted);
    font-size: 0.8rem;
  }

  .message-render-error .small {
    font-size: 0.7rem;
    opacity: 0.85;
    word-break: break-word;
  }

  .message.condensed {
    opacity: 0.65;
  }

  .chat-controls {
    padding: 0 12px;
    margin-bottom: 8px;
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
    position: relative;
    z-index: 20;
    overflow: visible;
  }

  /* Persona, context, and image attach share one control height. The image
     button otherwise inherits the tall primary fill and the select stays a
     native stub beside it. */
  .chat-controls .persona-btn,
  .chat-controls .context-control input[type="range"],
  .chat-controls .vision-attach > button:not(.mini),
  .chat-controls .recommend-btn {
    box-sizing: border-box;
    height: 32px;
    margin: 0;
    border-radius: 6px;
    font-size: 0.8125rem;
  }

  .persona-control {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    position: relative;
    z-index: 30;
  }

  .vision-attach {
    display: flex;
    gap: 6px;
    align-items: center;
    font-size: 0.85rem;
    flex-wrap: wrap;
  }

  .url-fetch-bar {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
    padding: 4px 0;
    font-size: 0.78rem;
  }

  .url-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 2px 8px;
    background: var(--panel-bg, #1a1a1a);
    font-size: 0.75rem;
    color: var(--muted);
  }
  .url-chip.detected { border-color: var(--accent, #555); }
  .url-chip.fetching { border-color: var(--accent, #555); opacity: 0.7; }
  .url-chip.done { border-color: var(--success, #4caf50); color: var(--fg); }
  .url-chip.error { border-color: var(--error, #f44); }

  .chip-label {
    max-width: 160px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .chip-error { color: var(--error, #f44); }
  .chip-meta { color: var(--muted); font-size: 0.7rem; }

  .chip-dismiss {
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    opacity: 0.5;
    color: var(--muted);
    display: flex;
    align-items: center;
  }
  .chip-dismiss:hover { opacity: 1; }

  .url-fetch-hint {
    font-size: 0.7rem;
    color: var(--success, #4caf50);
    font-style: italic;
  }

  .vision-attach > button:not(.mini) {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 0 10px;
    background: var(--input-bg);
    color: var(--fg);
    border: 1px solid var(--border);
    font-weight: 500;
  }

  .image-strip {
    display: flex;
    gap: 4px;
  }
  .thumb {
    position: relative;
    width: 44px;
    height: 44px;
  }
  .thumb img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    border: 1px solid var(--border);
    border-radius: 3px;
  }
  .thumb .mini {
    position: absolute;
    top: -4px;
    right: -4px;
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 50%;
    width: 14px;
    height: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 9px;
    padding: 0;
  }

  .attached {
    color: var(--success);
  }

  .compare-view {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 20px;
    max-width: 1100px;
  }
  .compare-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }
  .compare-header h2 { margin: 0 0 4px; }
  .compare-header-actions { flex-shrink: 0; }

  .compare-controls { display: flex; flex-direction: column; gap: 14px; }
  .compare-slot-section { display: flex; flex-direction: column; gap: 8px; }
  .compare-slot-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .compare-mode-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  @media (max-width: 720px) {
    .compare-mode-row { grid-template-columns: 1fr; }
  }
  .compare-mode-option {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--bg);
    cursor: pointer;
  }
  .compare-mode-option.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 8%, var(--bg));
  }
  .compare-mode-option.warn:not(.active) {
    border-color: color-mix(in srgb, var(--warning, #f59e0b) 45%, var(--border));
  }
  .compare-mode-option input { margin-top: 3px; flex-shrink: 0; }
  .compare-mode-option span { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .compare-mode-option strong { font-size: 0.88rem; }

  .compare-mem-banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-radius: 8px;
    border: 1px solid var(--border);
    font-size: 0.8rem;
    background: var(--surface, var(--panel-bg));
  }
  .compare-mem-banner.ok {
    border-color: color-mix(in srgb, var(--success, #22c55e) 40%, var(--border));
  }
  .compare-mem-banner.warn {
    border-color: color-mix(in srgb, var(--warning, #f59e0b) 50%, var(--border));
    background: color-mix(in srgb, var(--warning, #f59e0b) 8%, var(--panel-bg));
  }
  .mem-ok { color: var(--success, #22c55e); font-weight: 600; }
  .mem-bad { color: var(--warning, #d97706); font-weight: 600; }
  .mem-lines { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .badge.small.target-gpu {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    color: var(--accent);
  }
  .badge.small.target-cpu {
    background: color-mix(in srgb, var(--muted) 20%, transparent);
  }
  .badge.small.target-npu {
    background: color-mix(in srgb, #a855f7 18%, transparent);
    color: #a855f7;
  }
  .badge.small.target-unknown {
    background: color-mix(in srgb, var(--warning, #f59e0b) 15%, transparent);
  }

  .compare-slots {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .compare-slot-chip {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--surface, var(--panel-bg));
    max-width: 100%;
  }
  .compare-slot-chip.ready { border-color: color-mix(in srgb, var(--success, #22c55e) 45%, var(--border)); }
  .compare-slot-chip.need-dl { border-color: color-mix(in srgb, var(--warning, #f59e0b) 40%, var(--border)); }
  .slot-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
  .slot-main strong { font-size: 0.88rem; }
  .slot-badges { display: flex; flex-wrap: wrap; gap: 4px; }
  .slot-actions { display: flex; align-items: center; gap: 4px; margin-left: auto; }

  .compare-picker {
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel-bg);
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 320px;
  }
  .compare-picker-search {
    width: 100%;
    box-sizing: border-box;
    padding: 6px 10px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
  }
  .compare-picker-list {
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .compare-picker-model { border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent); padding-bottom: 4px; }
  .picker-model-row, .picker-variant-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 0;
  }
  .picker-variants { padding-left: 28px; display: flex; flex-direction: column; gap: 2px; }
  .picker-add {
    width: 26px;
    height: 26px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
    cursor: pointer;
    flex-shrink: 0;
    font-weight: 700;
  }
  .picker-add:disabled { opacity: 0.4; cursor: not-allowed; }
  .picker-name {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    background: none;
    border: none;
    color: var(--fg);
    cursor: pointer;
    text-align: left;
    padding: 4px 0;
    min-width: 0;
  }
  .picker-flags { display: inline-flex; flex-wrap: wrap; gap: 4px; align-items: center; }

  .compare-composer {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .compare-composer textarea {
    width: 100%;
    box-sizing: border-box;
    resize: vertical;
    min-height: 72px;
    padding: 10px 12px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
    font: inherit;
  }
  .compare-composer-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .compare-send {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 8px 14px;
    border-radius: 8px;
    border: none;
    background: var(--accent);
    color: white;
    font-weight: 600;
    cursor: pointer;
  }
  .compare-send:disabled { opacity: 0.5; cursor: not-allowed; }
  .compare-prep-status { font-size: 0.8rem; color: var(--muted); }

  .compare-results {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
    gap: 12px;
  }
  .compare-card {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px;
    background: var(--panel-bg, #111);
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-height: 160px;
  }
  .compare-card.has-error { border-color: color-mix(in srgb, #ef4444 50%, var(--border)); }
  .compare-card .card-header {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }
  .compare-card .badge {
    font-size: 0.7em;
    background: color-mix(in srgb, var(--accent) 25%, var(--panel-bg));
    padding: 1px 6px;
    border-radius: 3px;
  }
  .compare-card .result-body { flex: 1; font-size: 0.9rem; overflow-wrap: anywhere; }
  .compare-card .rating button {
    margin-right: 4px;
    opacity: 0.7;
    background: none;
    border: 1px solid var(--border);
    border-radius: 6px;
    cursor: pointer;
    padding: 2px 8px;
  }
  .compare-card .rating button.selected {
    opacity: 1;
    font-weight: bold;
    border-color: var(--accent);
  }

  .compare-history-panel {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 12px;
    background: var(--surface, var(--panel-bg));
  }
  .compare-history-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }
  .compare-history-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 220px;
    overflow-y: auto;
  }
  .compare-history-list li {
    display: flex;
    align-items: stretch;
    gap: 6px;
  }
  .compare-history-list li.active .compare-history-item {
    border-color: var(--accent);
  }
  .compare-history-item {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    text-align: left;
    padding: 8px 10px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--bg);
    color: var(--fg);
    cursor: pointer;
  }
  .cmp-hist-date { font-size: 0.72rem; color: var(--muted); }
  .cmp-hist-prompt {
    font-size: 0.85rem;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cmp-hist-meta { font-size: 0.72rem; color: var(--muted); }

  .mini {
    padding: 0 2px !important;
    background: none !important;
    color: var(--muted) !important;
    font-size: 0.9rem;
  }

  .mini:hover {
    color: var(--danger) !important;
  }

  .chat-input {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 12px;
    background: var(--panel-bg);
    border-top: 1px solid var(--border);
    border-radius: 0;
    position: relative;
    z-index: 1;
  }

  .chat-input-left {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }

  .chat-input .persona-control {
    gap: 4px;
  }

  .chat-input .persona-chip {
    max-width: 110px;
  }

  .chat-input .persona-btn,
  .chat-input .file-attach-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    width: 36px;
    height: 36px;
    min-width: 36px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel-bg);
    color: var(--fg);
    cursor: pointer;
  }

  .chat-input .image-attach-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    box-sizing: border-box;
    width: 36px;
    height: 36px;
    min-width: 36px;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--panel-bg);
    color: var(--fg);
    cursor: pointer;
    font-size: 0.8125rem;
    white-space: nowrap;
  }

  .chat-input .image-attach-btn.at-limit {
    width: auto;
    padding: 0 8px;
  }

  .image-limit-count {
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
  }

  .chat-input .image-attach-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .chat-input .file-attach-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
    pointer-events: none;
  }

  .chat-input input {
    flex: 1;
    padding: 10px 12px;
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    border-radius: 6px;
    font-size: 0.95rem;
  }

  .chat-input button {
    padding: 8px 16px;
    background: var(--button-bg);
    color: white;
    border: none;
    border-radius: 6px;
    cursor: pointer;
    font-size: 0.85rem;
    min-width: 60px;
  }

  .chat-input button:hover {
    background: color-mix(in srgb, var(--accent) 80%, #000);
  }

  .chat-input button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .chat-input button[type="submit"] {
    width: 36px;
    height: 36px;
    min-width: 36px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .chat-input .composer-settings-btn {
    width: 36px;
    height: 36px;
    min-width: 36px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--panel-bg);
    border: 1px solid var(--border);
    color: var(--fg);
  }

  .chat-input .composer-settings-btn:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 20%, var(--panel-bg));
  }

  .chat-input .composer-settings-btn[aria-expanded="true"] {
    border-color: var(--accent);
    color: var(--fg);
  }

  .web-consent-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    padding: 0 16px 16px;
  }

  .web-consent-actions button {
    min-height: 36px;
  }

  .web-consent-url {
    overflow-wrap: anywhere;
    color: var(--muted);
  }

  .chat-input .stop {
    background: var(--danger) !important;
  }

  .chat-input .stop:hover {
    background: color-mix(in srgb, var(--danger) 70%, #000) !important;
  }

  .chat-input .dictation-btn {
    min-width: 36px;
    padding: 8px 10px;
    background: var(--panel-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    font-size: 1rem;
  }

  .visually-hidden {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .file-attachment-strip {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 6px 12px;
    border-top: 1px solid var(--border);
    background: var(--panel-bg);
  }

  .file-attachment-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    max-width: min(260px, 100%);
    padding: 4px 8px;
    border: 1px solid var(--border);
    border-radius: 999px;
    background: var(--input-bg);
    color: var(--fg);
    font-size: 0.75rem;
  }

  .file-attachment-chip > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .attachment-warning {
    padding: 4px 12px;
    color: var(--warning);
    background: var(--panel-bg);
    font-size: 0.75rem;
  }

  .composer-settings-drawer {
    display: grid;
    gap: 12px;
    margin: -2px 12px 10px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: var(--panel-bg);
    color: var(--muted);
    width: calc(100% - 24px);
    box-sizing: border-box;
  }

  .composer-settings-drawer .context-control {
    flex-basis: auto;
  }

  @media (max-width: 720px) {
    .chat-input {
      flex-wrap: wrap;
    }

    .chat-input-left {
      order: 1;
    }

    .chat-input > input {
      order: 0;
      flex-basis: 100%;
    }

    .chat-input > button[type="submit"],
    .chat-input > .composer-settings-btn,
    .chat-input > .stop {
      order: 1;
    }

    .chat-input .persona-chip {
      display: none;
    }

    .composer-settings-drawer .context-control,
    .composer-settings-drawer .genparams-panel {
      align-items: flex-start;
    }
  }

  .chat-input .dictation-btn.active {
    background: color-mix(in srgb, var(--danger) 30%, var(--panel-bg));
    border-color: var(--danger);
  }

  .chat-input .dictation-btn:hover:not(:disabled) {
    background: color-mix(in srgb, var(--accent) 20%, var(--panel-bg));
  }

  .dictation-preview {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 12px;
    background: color-mix(in srgb, var(--accent) 10%, var(--panel-bg));
    border-top: 1px solid var(--border);
    font-size: 0.85rem;
    color: var(--fg);
    min-height: 32px;
  }

  .dictation-indicator {
    flex-shrink: 0;
  }

  .dictation-indicator.pulsing {
    animation: dictation-pulse 1.2s ease-in-out infinite;
  }

  @keyframes spin {
    from { transform: rotate(0deg); }
    to { transform: rotate(360deg); }
  }

  /* Spin the loader icon in the send button while streaming */
  /* :global needed because Icon component renders the SVG in its own scope */
  .chat-input button[type="submit"] :global(svg) {
    display: inline-block;
    vertical-align: -0.175em;
  }

  .chat-input button[type="submit"] :global(svg.spin) {
    animation: spin 1s linear infinite;
  }

  @keyframes dictation-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.4; }
  }

  .dictation-interim {
    font-style: italic;
    color: var(--fg);
    opacity: 0.8;
  }

  .dictation-hint {
    color: var(--muted);
    font-style: italic;
  }

  .streaming {
    animation: pulse-animation 1.5s infinite;
  }

  @keyframes pulse-animation {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.7;
    }
  }

  .typing-indicator {
    display: inline-flex;
    gap: 3px;
  }

  .typing-indicator::after {
    content: "●●●";
    animation: typing 1.4s infinite;
    letter-spacing: 2px;
  }

  @keyframes typing {
    0%,
    60%,
    100% {
      opacity: 0.3;
    }
    30% {
      opacity: 1;
    }
  }

  .stop {
    background: var(--danger) !important;
  }

  .audio-view {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .audio-view .playground-subnav {
    margin-bottom: 0;
  }

  .audio-header h2 {
    margin: 0;
    font-size: 1.1rem;
  }

  .audio-note {
    margin: 4px 0 0;
    max-width: 46rem;
    color: var(--muted);
    font-size: 0.82rem;
    line-height: 1.45;
  }

  .audio-panel {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px 16px;
    background: var(--panel-bg);
    border: 1px solid var(--border);
    border-radius: 8px;
  }

  .audio-model-row {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .audio-kicker {
    font-size: 0.72rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--muted);
  }

  .audio-view .audio-controls {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin: 0;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }

  .audio-view .audio-controls button {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    min-height: 2.25rem;
  }

  .audio-view button.secondary {
    display: inline-flex;
    align-items: center;
    box-sizing: border-box;
    min-height: 2.25rem;
    border: 1px solid color-mix(in srgb, var(--fg) 28%, var(--border));
    background: color-mix(in srgb, var(--fg) 8%, var(--panel-bg));
    color: var(--fg);
  }

  .audio-view button.secondary:hover:not(:disabled) {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 14%, var(--panel-bg));
  }

  .audio-language {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    margin-right: auto;
    font-size: 0.8rem;
    color: var(--muted);
  }

  .audio-language select {
    box-sizing: border-box;
    height: 2.25rem;
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    border-radius: 6px;
    padding: 6px 8px;
    min-width: 8.5rem;
  }

  .audio-info,
  .audio-status,
  .audio-empty {
    margin: 0;
    color: var(--muted);
    font-size: 0.8rem;
    line-height: 1.4;
  }

  .transcription-actions {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    margin-top: 10px;
  }

  .audio-view .stt-models {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 0;
  }

  .stt-btn {
    font-size: 0.8rem;
    padding: 4px 8px;
    margin: 2px;
    background: var(--subtle-bg);
    color: var(--fg);
  }

  .audio-view .stt-btn {
    margin: 0;
    padding: 6px 12px;
    min-height: 2rem;
    border: 1px solid color-mix(in srgb, var(--fg) 28%, var(--border));
    border-radius: 999px;
    background: color-mix(in srgb, var(--fg) 8%, var(--panel-bg));
    color: var(--fg);
  }

  .audio-view .stt-btn:hover:not(:disabled) {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, var(--panel-bg));
  }

  .audio-view .stt-btn.active {
    border-color: var(--accent);
    background: color-mix(in srgb, var(--accent) 16%, var(--panel-bg));
    color: var(--fg);
    font-weight: 600;
  }

  .stt-get {
    margin-left: 6px;
    font-size: 0.68rem;
    font-weight: 500;
    color: var(--muted);
  }

  .current-stt {
    font-family: ui-monospace, monospace;
    font-size: 0.85rem;
    background: var(--subtle-bg);
    padding: 3px 8px;
    border-radius: 4px;
  }

  .vision-attach {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 0.8125rem;
  }

  .service-panel {
    background: var(--panel-bg);
    padding: 12px;
    border-radius: 8px;
    margin-bottom: 16px;
  }

  .status-row {
    display: flex;
    gap: 8px;
    margin: 8px 0;
  }

  .status.running {
    color: var(--success);
    font-weight: bold;
  }
  .status.stopped {
    color: var(--danger);
  }
  .status.unknown {
    color: var(--warning);
    font-weight: bold;
  }

  .endpoint-display {
    font-family: monospace;
    background: var(--subtle-bg);
    padding: 8px;
    border-radius: 4px;
    margin: 8px 0;
  }

  .service-actions {
    display: flex;
    gap: 8px;
    margin-top: 8px;
  }

  .endpoint-snippet {
    margin: 12px 0;
    padding: 8px;
    background: var(--panel-bg);
    border-radius: 6px;
  }

  .endpoint-snippet code {
    word-break: break-all;
  }

  /* Integrations view */
  .integrations-view .integrations-lede {
    color: var(--muted);
    margin-bottom: 14px;
  }

  .integrations-toolbar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 12px 0 18px 0;
    flex-wrap: wrap;
  }

  .os-toggle-label {
    color: var(--muted);
    font-size: 13px;
  }

  .os-toggle {
    padding: 4px 12px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--muted);
    border-radius: 4px;
    cursor: pointer;
    font-size: 13px;
  }

  .os-toggle:hover {
    border-color: var(--accent);
    color: var(--fg);
  }

  .os-toggle.active {
    background: var(--accent);
    color: var(--accent-fg, #fff);
    border-color: var(--accent);
  }

  .endpoint-hint {
    margin-left: auto;
    color: var(--muted);
    font-size: 12px;
  }

  .endpoint-hint code {
    color: var(--fg);
    word-break: break-all;
  }

  .integration-cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(420px, 1fr));
    gap: 12px;
  }

  .integration-card {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 14px;
    background: var(--panel-bg);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .integration-card-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
  }

  .integration-title h3 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }

  .integration-vendor {
    color: var(--muted);
    font-size: 12px;
  }

  .status-badge {
    font-size: 11px;
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    white-space: nowrap;
    flex-shrink: 0;
  }

  .status-badge.status-verified {
    background: rgba(40, 180, 99, 0.12);
    color: #28b463;
    border-color: rgba(40, 180, 99, 0.4);
  }

  .status-badge.status-community {
    background: rgba(52, 152, 219, 0.12);
    color: #3498db;
    border-color: rgba(52, 152, 219, 0.4);
  }

  .status-badge.status-research-needed {
    background: rgba(241, 196, 15, 0.12);
    color: #d4a017;
    border-color: rgba(241, 196, 15, 0.4);
  }

  .integration-desc {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.5;
  }

  .snippet-block {
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
    background: var(--bg);
  }

  .snippet-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    background: var(--panel-bg);
  }

  .snippet-label {
    font-size: 12px;
    color: var(--muted);
    font-weight: 500;
  }

  .snippet-copy {
    padding: 2px 10px;
    font-size: 12px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--fg);
    border-radius: 4px;
    cursor: pointer;
  }

  .snippet-copy:hover {
    border-color: var(--accent);
    color: var(--accent);
  }

  .snippet-body {
    margin: 0;
    padding: 10px 12px;
    font-family: ui-monospace, "Cascadia Code", "Source Code Pro", monospace;
    font-size: 12px;
    line-height: 1.5;
    overflow-x: auto;
    white-space: pre;
    color: var(--fg);
  }

  .integration-toggle {
    align-self: flex-start;
    background: none;
    border: none;
    color: var(--accent);
    cursor: pointer;
    padding: 0;
    font-size: 12px;
    text-decoration: underline;
  }

  .integration-details {
    border-top: 1px solid var(--border);
    padding-top: 8px;
    font-size: 13px;
  }

  .integration-limitations {
    margin: 0 0 8px 0;
    padding-left: 18px;
    color: var(--muted);
    line-height: 1.5;
  }

  .integration-docs-link {
    color: var(--accent);
    font-size: 12px;
  }

  .link-like {
    background: none;
    border: none;
    color: var(--accent);
    padding: 0;
    cursor: pointer;
    text-decoration: underline;
    font: inherit;
  }

  .log-viewer {
    margin-top: 16px;
    border: 1px solid var(--border);
    border-radius: 6px;
    overflow: hidden;
  }

  .log-viewer-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 12px;
    background: var(--panel-bg);
    border-bottom: 1px solid var(--border);
  }

  .log-viewer-header h4 {
    margin: 0;
    font-size: 0.85rem;
    font-weight: 600;
  }

  .log-count {
    font-weight: 400;
    color: var(--muted);
    font-size: 0.8em;
  }

  .log-actions {
    display: flex;
    gap: 6px;
  }

  .log-list {
    height: 260px;
    overflow-y: auto;
    background: color-mix(in srgb, var(--bg) 60%, var(--panel-bg));
    padding: 4px 0;
    font-family: monospace;
    font-size: 0.75rem;
  }

  .log-entry {
    display: grid;
    grid-template-columns: 54px 46px 40px 1fr;
    gap: 0 6px;
    padding: 2px 10px;
    line-height: 1.5;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
  }

  .log-entry:last-child { border-bottom: none; }

  .log-ts   { color: var(--muted); white-space: nowrap; }
  .log-src  { color: var(--muted); }
  .log-level { text-transform: uppercase; font-size: 0.7rem; font-weight: 600; opacity: 0.85; }
  .log-msg  { word-break: break-all; }

  .log-info  .log-level { color: var(--accent); }
  .log-debug .log-level { color: var(--muted); }
  .log-warn  .log-level { color: var(--warning); }
  .log-error .log-level { color: var(--danger); }
  .log-error .log-msg   { color: var(--danger); }

  .log-empty {
    padding: 16px;
    color: var(--muted);
    font-size: 0.8rem;
    text-align: center;
  }

  .transcription-result {
    background: var(--panel-bg);
    padding: 14px 16px;
    border: 1px solid var(--border);
    border-radius: 8px;
    margin-top: 0;
  }

  .transcription-result h3 {
    margin: 0 0 8px;
    font-size: 0.95rem;
  }

  .transcription-result pre {
    white-space: pre-wrap;
    font-family: monospace;
    max-height: 200px;
    overflow: auto;
  }

  .timestamp-note {
    margin: 0 0 8px;
    color: var(--muted);
    font-size: 0.75rem;
    line-height: 1.4;
  }

  .transcript-segments {
    max-height: 260px;
    margin: 0;
    padding: 0;
    overflow: auto;
    list-style: none;
  }

  .transcript-segment {
    display: grid;
    grid-template-columns: 140px 1fr;
    gap: 10px;
    padding: 4px 0;
    border-bottom: 1px solid color-mix(in srgb, var(--border) 40%, transparent);
    font-size: 0.85rem;
    line-height: 1.5;
  }

  .transcript-segment:last-child {
    border-bottom: none;
  }

  .segment-text {
    word-break: break-word;
  }

  .transcript-gaps {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 10px;
    margin-top: 10px;
    padding: 8px;
    border: 1px solid color-mix(in srgb, var(--warning) 55%, var(--border));
    border-radius: 6px;
    color: var(--fg);
    font-size: 0.75rem;
  }

  .transcript-gaps small {
    flex-basis: 100%;
    color: var(--muted);
  }

  /* Persona dropdown + manager */
  .persona-btn {
    width: 32px;
    padding: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    line-height: 1;
    background: var(--input-bg);
    border: 1px solid var(--border);
    cursor: pointer;
    color: var(--fg);
  }

  .persona-chip {
    font-size: 0.65rem;
    background: var(--subtle-bg);
    color: var(--muted);
    padding: 1px 5px;
    border-radius: 3px;
    max-width: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .context-control {
    display: flex;
    flex: 1 1 420px;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    min-width: 0;
    max-width: 100%;
    font-size: 0.8125rem;
    color: var(--muted);
  }
  .context-control label {
    line-height: 1;
  }
  .context-control input[type="range"] {
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    padding: 0 8px;
    width: 120px;
    min-width: 80px;
    flex: 0 1 120px;
  }
  .context-range-bound {
    font-size: 0.6875rem;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .context-turns-value {
    font-variant-numeric: tabular-nums;
    font-size: 0.8125rem;
    white-space: nowrap;
  }
  .context-estimate {
    font-variant-numeric: tabular-nums;
    font-size: 0.8125rem;
    color: var(--muted);
    white-space: nowrap;
  }

  .context-model-info {
    font-size: 0.6rem;
    color: var(--muted);
    font-family: ui-monospace, monospace;
  }

  .usage-pct {
    font-size: 0.6rem;
    color: var(--success);
    margin-left: 2px;
  }
  .usage-pct.high {
    color: var(--warning);
    font-weight: 600;
  }

  .genparams-control {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 0.8125rem;
    color: var(--muted);
  }
  .genparams-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 8px;
    background: var(--input-bg);
    color: var(--fg);
    border: 1px solid var(--border);
    cursor: pointer;
    font-size: 0.8125rem;
  }
  .genparams-panel {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
  .web-tools-control {
    display: grid;
    gap: 4px;
    font-size: 0.8125rem;
  }
  .web-tools-control label {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    color: var(--fg);
  }
  .web-tools-control span {
    color: var(--muted);
  }
  .genparams-panel label {
    line-height: 1;
  }
  .genparams-panel input[type="range"] {
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    padding: 0 8px;
    width: 100px;
    min-width: 70px;
  }
  .genparams-panel input[type="number"] {
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    padding: 0 6px;
    width: 70px;
  }
  .genparams-value {
    font-variant-numeric: tabular-nums;
    font-size: 0.8125rem;
    white-space: nowrap;
  }
  .genparams-note {
    flex-basis: 100%;
    color: var(--muted);
    font-size: 0.75rem;
    line-height: 1.4;
  }

  .recommend-btn {
    padding: 0 8px;
    background: var(--input-bg);
    color: var(--fg);
    border: 1px solid var(--border);
    cursor: pointer;
  }
  .recommend-btn:hover {
    background: var(--accent);
    color: var(--accent-fg);
  }

  .context-meter {
    width: 48px;
    height: 6px;
    background: var(--border);
    border-radius: 3px;
    overflow: hidden;
    margin-left: 4px;
  }
  .meter-bar {
    height: 100%;
    width: 100%;
    background: var(--panel-bg);
  }
  .meter-fill {
    height: 100%;
    background: var(--success);
    transition: width 0.2s;
  }
  .meter-fill.warn { background: var(--warning); }
  .meter-fill.danger { background: var(--danger); }

  .context-warn {
    font-size: 0.65rem;
    color: var(--warning);
    margin-left: 4px;
  }

  .compact-btn {
    font-size: 0.65rem;
    padding: 2px 6px;
    background: color-mix(in srgb, var(--warning) 20%, var(--panel-bg));
    color: var(--fg);
    border: 1px solid var(--border);
    border-radius: 3px;
  }
  .compact-btn:hover {
    background: color-mix(in srgb, var(--accent) 20%, var(--panel-bg));
  }

  .summarize-btn {
    background: color-mix(in srgb, var(--accent) 20%, var(--panel-bg));
    color: var(--accent);
    border-color: var(--border);
  }
  .summarize-btn:hover {
    background: var(--accent);
    color: white;
  }

  .full-thread-btn {
    background: var(--panel-bg);
    color: var(--fg);
    border-color: var(--border);
  }
  .persona-btn:hover { background: color-mix(in srgb, var(--accent) 15%, var(--panel-bg)); }

  .persona-menu {
    /* Uses position:fixed + inline styles from JS so it can escape .content scroller + chat layers */
    z-index: 9999;
    background: var(--panel-bg);
    border: 1px solid var(--border);
    border-radius: 8px;
    min-width: 260px;
    max-width: 340px;
    max-height: min(420px, 70vh);
    box-shadow: 0 8px 24px rgba(0,0,0,0.3);
    font-size: 0.8rem;
  }

  :global(html[data-theme="light"]) .persona-menu {
    background: #fff;
    color: #212529;
    border-color: #dee2e6;
  }

  /* When we decide to open upward (near bottom of window) */
  .persona-menu.up {
    transform: translateY(-100%);
  }

  .persona-menu-items {
    max-height: 260px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .persona-menu-header {
    padding: 6px 10px;
    font-weight: 600;
    color: var(--muted);
    border-bottom: 1px solid var(--border);
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .persona-menu-header .hint { font-size: 0.7rem; color: var(--muted); }

  .persona-item {
    display: block;
    width: 100%;
    text-align: left;
    padding: 8px 10px;
    background: var(--panel-bg);
    border: none;
    color: var(--fg);
    cursor: pointer;
    border-bottom: 1px solid var(--border);
  }
  .persona-item:hover { background: color-mix(in srgb, var(--panel-bg) 80%, var(--bg)); }
  .persona-item.matches {
    background: color-mix(in srgb, var(--accent) 15%, var(--panel-bg));
  }
  :global(html[data-theme="light"]) .persona-item {
    background: #fff;
    color: #212529;
    border-bottom-color: #dee2e6;
  }
  :global(html[data-theme="light"]) .persona-item:hover { background: #f1f3f5; }
  :global(html[data-theme="light"]) .persona-item.matches { background: #dbeafe; }
  .persona-item .p-name { font-weight: 600; display: block; }
  .persona-item .p-desc { font-size: 0.75rem; color: var(--muted); display: block; }
  .persona-item .p-tags { font-size: 0.65rem; color: var(--success); }

  .persona-menu-footer {
    padding: 6px 10px;
    border-top: 1px solid var(--border);
  }
  .manage-link {
    background: none;
    border: none;
    color: var(--accent);
    font-size: 0.75rem;
    padding: 2px 4px;
    cursor: pointer;
  }

  .local-badge {
    font-size: 0.6rem;
    background: #166534;
    color: #86efac;
    padding: 0 4px;
    border-radius: 2px;
    margin-left: 2px;
    font-weight: 600;
    flex-shrink: 0;
  }

  .local-badge.muted-badge {
    background: color-mix(in srgb, var(--muted) 35%, transparent);
    color: var(--fg);
    opacity: 0.85;
  }

  /* Persona manager modal */
  .web-consent-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    /* Above .persona-menu (9999) and .shortcuts-overlay (1000). Sharing
       .persona-modal-overlay left this prompt at 200, under the later manager. */
    z-index: 10000;
  }
  .persona-modal-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.65);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 200;
  }
  .persona-modal {
    background: var(--panel-bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    width: min(620px, 92vw);
    max-height: 85vh;
    overflow: auto;
    box-shadow: 0 10px 40px rgba(0,0,0,0.3);
  }
  .modal-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
  }
  .modal-header h3 { margin: 0; font-size: 1.1rem; }
  .modal-body { padding: 12px 16px; }
  .modal-footer {
    padding: 10px 16px;
    border-top: 1px solid var(--border);
    display: flex;
    gap: 12px;
    align-items: center;
    font-size: 0.8rem;
  }
  .persona-list-manage {
    max-height: 180px;
    overflow: auto;
    margin-bottom: 12px;
    border: 1px solid var(--border);
    border-radius: 6px;
  }
  .persona-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border);
    gap: 8px;
  }
  .persona-row:last-child { border-bottom: none; }
  .persona-row-actions { display: flex; gap: 4px; }
  .persona-row-actions button {
    font-size: 0.7rem;
    padding: 2px 6px;
  }
  .persona-row-actions button.danger { color: var(--danger); }
  .add-form input, .add-form textarea {
    width: 100%;
    margin-bottom: 6px;
    background: var(--input-bg);
    border: 1px solid var(--border);
    color: var(--fg);
    border-radius: 4px;
    padding: 6px;
    font-size: 0.85rem;
  }
  .form-actions { display: flex; gap: 6px; }
  .small { font-size: 0.75rem; color: var(--muted); }
  .mono { font-family: ui-monospace, monospace; }

  /* Monitor tab */
  .monitor-view { display: flex; flex-direction: column; gap: 20px; padding: 20px; }
  .monitor-header { display: flex; align-items: center; gap: 12px; }
  .monitor-header h2 { margin: 0; }

  .stream-indicator {
    display: flex; align-items: center; gap: 8px;
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 40%, transparent);
    border-radius: 6px; padding: 8px 12px;
    font-size: 0.85rem; color: var(--accent);
  }
  .stream-pulse {
    width: 8px; height: 8px; border-radius: 50%;
    background: var(--accent);
    animation: pulse 1.2s ease-in-out infinite;
    flex-shrink: 0;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.4; transform: scale(0.75); }
  }
  .stream-elapsed { margin-left: auto; font-family: monospace; font-size: 0.8rem; opacity: 0.8; }

  .resource-stack { display: flex; flex-direction: column; gap: 10px; }
  .resource-panel { background: var(--surface); border-radius: 8px; padding: 14px 16px; }
  .resource-label { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 0.82rem; margin-bottom: 8px; color: var(--muted); }
  .resource-title { display: inline-flex; align-items: center; gap: 8px; min-width: 0; color: var(--fg); }
  .resource-device-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: min(420px, 55vw); }
  .resource-kind-badge {
    flex-shrink: 0;
    font-size: 0.68rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    padding: 1px 6px;
    border-radius: 4px;
    line-height: 1.4;
  }
  .resource-kind-badge.kind-gpu {
    background: color-mix(in srgb, var(--accent) 18%, transparent);
    color: var(--accent);
  }
  .resource-kind-badge.kind-npu {
    background: color-mix(in srgb, #a855f7 18%, transparent);
    color: #a855f7;
  }
  .resource-nums { font-family: monospace; flex-shrink: 0; white-space: nowrap; }
  .ram-bar-track { height: 10px; background: var(--border); border-radius: 5px; overflow: hidden; }
  .ram-bar-track.ram-bar-unknown { opacity: 0.45; }
  .ram-bar-fill { height: 100%; background: var(--accent); border-radius: 5px; transition: width 0.4s ease; }
  .ram-bar-fill.ram-warn { background: #ef4444; }

/* Memory watchdog banner — sits under the header so it is visible from every tab. */
.memory-alert {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.6rem 1rem;
  background: color-mix(in srgb, #f59e0b 18%, var(--bg));
  border-bottom: 1px solid color-mix(in srgb, #f59e0b 45%, transparent);
  color: var(--text);
  font-size: 0.85rem;
}
.memory-alert-text { display: flex; flex-direction: column; gap: 0.1rem; flex: 1; min-width: 0; }
.memory-alert-text strong { font-weight: 600; }
.memory-alert-text span { color: var(--text-muted); font-size: 0.8rem; }
.failure-notice { align-items: flex-start; }
.failure-notice .memory-alert-text span { overflow-wrap: anywhere; }

.memory-settings { display: flex; flex-direction: column; gap: 0.5rem; }
.memory-setting { display: flex; align-items: center; gap: 0.4rem; font-size: 0.85rem; }
.memory-setting.disabled { opacity: 0.55; }
.memory-setting input[type="number"] { width: 4.5rem; flex: 0 0 auto; padding: 4px 8px; }
.memory-divider { width: 100%; border: 0; border-top: 1px solid var(--border); margin: 0.35rem 0; }

.pool-idle-cell { font-variant-numeric: tabular-nums; color: var(--text-muted); }
.pool-priority-select { font-size: 0.78rem; padding: 0.15rem 0.3rem; }
  .ram-bar-fill.ram-npu { background: #a855f7; }
  .ram-bar-fill.ram-muted { background: color-mix(in srgb, var(--muted) 55%, transparent); }
  .resource-note { font-size: 0.72rem; color: var(--muted); margin: 6px 0 0; }

  .monitor-section { background: var(--surface); border-radius: 8px; padding: 14px 16px; }
  .monitor-section h3 { margin: 0 0 12px; font-size: 0.95rem; }
  .monitor-empty { color: var(--muted); font-size: 0.85rem; margin: 0; }

  .pool-table-full { width: 100%; border-collapse: collapse; font-size: 0.82rem; }
  .pool-table-full th { text-align: left; color: var(--muted); font-weight: 500; padding: 4px 8px 8px; border-bottom: 1px solid var(--border); }
  .pool-table-full td { padding: 7px 8px; border-bottom: 1px solid color-mix(in srgb, var(--border) 50%, transparent); }
  .pool-alias-cell { font-weight: 500; }
  .pool-variant-cell { font-family: monospace; font-size: 0.78rem; color: var(--muted); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .pool-tokens-cell { font-family: monospace; font-size: 0.78rem; text-align: right; }

  .log-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin-bottom: 6px; }
  .log-toolbar h3 { margin: 0; font-size: 0.95rem; flex: 1; }
  .log-count { font-size: 0.75rem; color: var(--muted); font-weight: 400; }
  .pause-label { display: flex; align-items: center; gap: 4px; font-size: 0.78rem; color: var(--muted); cursor: pointer; user-select: none; }
  .log-note { font-size: 0.72rem; color: var(--muted); margin: 0 0 10px; }

  .access-log-wrap { max-height: 380px; overflow-y: auto; border-radius: 4px; border: 1px solid var(--border); }
  .access-log-table { width: 100%; border-collapse: collapse; font-size: 0.78rem; }
  .access-log-table th { position: sticky; top: 0; background: var(--surface); text-align: left; color: var(--muted); font-weight: 500; padding: 6px 8px; border-bottom: 1px solid var(--border); }
  .access-log-table td { padding: 5px 8px; border-bottom: 1px solid color-mix(in srgb, var(--border) 40%, transparent); }
  .log-row-err td { background: color-mix(in srgb, #ef4444 8%, transparent); }
  .log-time { font-family: monospace; white-space: nowrap; color: var(--muted); font-size: 0.75rem; }
  .log-model { font-weight: 500; max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .log-dur { font-family: monospace; color: var(--muted); }
  .log-tok { font-family: monospace; text-align: right; color: var(--muted); }
  .log-ok { text-align: center; font-weight: 600; }
  .log-type-badge { font-size: 0.7rem; padding: 1px 5px; border-radius: 3px; font-weight: 600; }
  .log-type-chat { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); }
  .log-type-audio { background: color-mix(in srgb, #a855f7 18%, transparent); color: #a855f7; }
  .log-type-audit { background: color-mix(in srgb, #f59e0b 18%, transparent); color: #f59e0b; }

  /* Settings view */
  .settings-view { display: flex; flex-direction: column; gap: 16px; padding: 20px; max-width: 640px; }
  .settings-view h2 { margin: 0 0 4px; }
  .settings-section { background: var(--surface); border-radius: 8px; padding: 16px 20px; display: flex; flex-direction: column; gap: 14px; }
  .settings-section h3 { margin: 0; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); font-weight: 600; }
  .setting-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
  .setting-row-indent { padding-left: 16px; }
  .setting-info { display: flex; flex-direction: column; gap: 3px; flex: 1; min-width: 0; }
  .setting-name { font-size: 0.9rem; font-weight: 500; }
  .setting-desc { font-size: 0.77rem; color: var(--muted); line-height: 1.4; }
  .setting-loading { color: var(--muted); font-size: 0.85rem; flex-shrink: 0; }
  .settings-view select { padding: 5px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--fg); font-size: 0.85rem; cursor: pointer; min-width: 140px; flex-shrink: 0; }

  /* Toggle switch */
  .toggle-switch { position: relative; display: inline-flex; align-items: center; cursor: pointer; flex-shrink: 0; }
  .toggle-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
  .toggle-track { display: inline-block; width: 40px; height: 22px; background: var(--border); border-radius: 11px; transition: background 0.2s; position: relative; flex-shrink: 0; }
  .toggle-track::after { content: ''; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; background: white; border-radius: 50%; transition: transform 0.2s; box-shadow: 0 1px 3px rgba(0,0,0,0.25); }
  .toggle-switch input:checked ~ .toggle-track { background: var(--accent); }
  .toggle-switch input:checked ~ .toggle-track::after { transform: translateX(18px); }

  /* Theme toggle */
  .theme-toggle-group { display: flex; border-radius: 6px; overflow: hidden; border: 1px solid var(--border); flex-shrink: 0; }
  .theme-option { padding: 5px 16px; border: none; background: transparent; color: var(--muted); cursor: pointer; font-size: 0.85rem; transition: background 0.15s, color 0.15s; }
  .theme-option.active { background: var(--accent); color: white; }

  /* Network config */
  .setting-note { font-size: 0.77rem; color: var(--muted); margin: 0; }
  .setting-col { display: flex; flex-direction: column; gap: 8px; }
  .port-input { width: 80px; padding: 5px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--fg); font-size: 0.85rem; text-align: right; }
  .radio-group { display: flex; flex-direction: column; align-items: stretch; gap: 6px; }
  .radio-option {
    display: grid;
    grid-template-columns: 16px 1fr;
    align-items: center;
    column-gap: 10px;
    font-size: 0.85rem;
    cursor: pointer;
    line-height: 1.35;
    min-height: 22px;
  }
  .radio-option input[type="radio"] {
    width: 14px;
    height: 14px;
    margin: 0;
    padding: 0;
    justify-self: center;
    accent-color: var(--accent);
    flex-shrink: 0;
  }
  .radio-option-text {
    display: inline-flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    min-width: 0;
  }
  .custom-bind-input {
    margin-left: 26px; /* radio column + gap — aligns under option text */
    width: min(240px, 100%);
    box-sizing: border-box;
    padding: 5px 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--fg);
    font-size: 0.85rem;
  }
  .badge-recommend { font-size: 0.7rem; padding: 1px 5px; border-radius: 3px; background: color-mix(in srgb, var(--success) 15%, transparent); color: var(--success); font-weight: 600; }
  .warning-banner { padding: 8px 12px; border-radius: 6px; border: 1px solid color-mix(in srgb, var(--warning) 40%, transparent); background: color-mix(in srgb, var(--warning) 10%, transparent); color: var(--warning); font-size: 0.8rem; }
  .network-apply-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    padding-top: 4px;
    border-top: 1px solid var(--border);
  }
  .network-apply-row code {
    font-size: 0.78rem;
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--subtle-bg, color-mix(in srgb, var(--fg) 6%, transparent));
  }
  .network-apply-actions { display: flex; flex-wrap: wrap; gap: 8px; flex-shrink: 0; }
  .network-apply-actions .btn-primary,
  .network-apply-actions .btn-secondary {
    padding: 6px 12px;
    border-radius: 6px;
    font-size: 0.85rem;
    cursor: pointer;
    border: 1px solid var(--border);
  }
  .network-apply-actions .btn-primary {
    background: var(--accent);
    color: white;
    border-color: transparent;
  }
  .network-apply-actions .btn-primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .network-apply-actions .btn-secondary {
    background: transparent;
    color: var(--fg);
  }
  .network-apply-actions .btn-secondary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* Keyboard shortcuts modal */
  .shortcuts-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.55); display: grid; place-items: center; z-index: 1000; }
  .shortcuts-backdrop { position: absolute; inset: 0; background: transparent; border: none; cursor: default; }
  .shortcuts-dialog { position: relative; z-index: 1; background: var(--panel-bg); border: 1px solid var(--border); border-radius: 10px; width: 380px; max-height: 80vh; overflow-y: auto; }
  .shortcuts-header { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--border); }
  .shortcuts-header h3 { margin: 0; font-size: 0.95rem; }
  .shortcuts-header button { background: none; border: none; cursor: pointer; color: var(--muted); font-size: 1.2rem; line-height: 1; padding: 2px 6px; border-radius: 4px; }
  .shortcuts-header button:hover { background: var(--subtle-bg); color: var(--fg); }
  .shortcuts-table { width: 100%; border-collapse: collapse; font-size: 0.85rem; }
  .shortcuts-table tr:hover { background: var(--subtle-bg); }
  .shortcuts-table td { padding: 7px 18px; }
  .shortcuts-table td.sk { font-family: monospace; white-space: nowrap; color: var(--accent); font-weight: 600; width: 1%; padding-right: 12px; }
</style>
