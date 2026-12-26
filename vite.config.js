import { defineConfig } from "vite";
import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { vitePreprocess } from "@sveltejs/vite-plugin-svelte";
import { svelteTesting } from '@testing-library/svelte/vite';

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [
    // Tauri has no Node.js server for SSR, so adapter-static with an index.html
    // fallback runs the app as an SPA.
    // See https://svelte.dev/docs/kit/single-page-apps and
    // https://v2.tauri.app/start/frontend/sveltekit/
    sveltekit({
      preprocess: vitePreprocess(),
      // SvelteKit 3 replaced the built-in `$lib` with `#lib`; keep the existing imports.
      alias: { $lib: 'src/lib' },
      adapter: adapter({
        fallback: "index.html",
      }),
    }),
    svelteTesting({ autoCleanup: false }),
  ],

  // Externalize the Foundry SDK to avoid browser/Node builtin issues during build.
  // Real usage should move to Tauri commands or sidecar for production.
  optimizeDeps: {
    exclude: ['foundry-local-sdk']
  },
  build: {
    rollupOptions: {
      external: [
        /foundry-local-sdk/,
        'fs', 'path', 'url', 'module',
        'node:fs', 'node:path', 'node:url', 'node:module',
        'node:fs/promises'
      ]
    }
  },
  // Prevent Vite from trying to bundle the SDK's Node-only internals
  ssr: {
    external: ['foundry-local-sdk']
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
        protocol: "ws",
        host,
        port: 1421,
      }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
  test: {
    include: ['src/**/*.{test,spec}.{js,ts}', 'sidecar/**/*.{test,spec}.{js,ts}', 'scripts/**/*.{test,spec}.{js,ts}'],
    environment: 'jsdom',
    css: false,
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: /** @type {'v8'} */ ('v8'),
      reporter: ['text', 'html'],
      include: [
        'src/lib/personas.ts',
        'src/lib/pool-residency.ts',
        'src/lib/message-rendering.ts',
        'src/lib/image-attachments.ts',
        'src/lib/text-attachments.ts',
        'src/lib/text-attachment-policy.ts',
        'src/lib/playground-chat-policy.ts',
        'src/lib/conversation-sidebar.ts',
        'src/lib/ipc-contracts.ts',
        'src/lib/ipc-deadlines.ts',
        'src/lib/progress-stall.ts',
        'src/lib/node-runtime.ts',
        'src/lib/sidecar-paths.ts',
        'src/lib/flint-context.ts',
        'src/lib/chat-persistence.ts',
        'src/lib/url-chips.ts',
        'src/lib/conversation-store.ts',
        'src/lib/conversation-repository.ts',
        'src/lib/comparison-history.ts',
        'src/lib/compare-slot-outcome.ts',
        'src/lib/chat-usage.ts',
        'src/lib/benchmark-suite.ts',
        'src/lib/benchmark-repository.ts',
        'src/lib/benchmark-run.ts',
        'src/lib/benchmark-runner.ts',
        'src/lib/benchmark-progress.ts',
        'src/lib/benchmark-draft.ts',
        'src/lib/benchmark-export.ts',
        'src/lib/benchmark-response-format.ts',
        'src/lib/benchmark-results.ts',
        'src/lib/benchmark-suite-summary.ts',
        'src/lib/benchmark-lifecycle.ts',
        'src/lib/benchmark-priority-lease.ts',
        'src/lib/benchmark-generation-guard.ts',
        'src/lib/benchmark-exclusive-retry.ts',
        'src/lib/benchmark-preview-snapshot.ts',
        'src/lib/pending-call-tracker.ts',
        'src/lib/conversation-title.ts',
        'src/lib/conversation-session.ts',
        'src/lib/conversation-settings.ts',
        'src/lib/web-tools.ts',
        'src/lib/web-audit.ts',
        'src/lib/web-consent.ts',
        'src/lib/web-envelope.ts',
        'src/lib/context-packer.ts',
        'src/lib/web-blocklist.ts',
        'src/lib/dialog-focus.ts',
        'src/lib/conversation-export.ts',
        'src/lib/operation-outcome.ts',
        'src/lib/chat-request.ts',
        'src/lib/startup-sequence.ts',
        'src/lib/endpoint-model-classification.ts',
        'src/lib/endpoint-load-target.ts',
        'src/lib/audio-pcm-decode.ts',
        'sidecar/speech-models.js',
        'sidecar/speech-engine.js',
        'sidecar/wav-pcm.js',
        'src/lib/audio-segmentation.ts',
        'src/lib/transcript-format.ts',
        'src/lib/long-audio-transcript.ts',
        'src/lib/caption-download.ts',
        'src/lib/zip-archive.ts',
        'src/lib/endpoint-self-test-residency.ts',
        'src/lib/endpoint-self-test.ts',
        'src/lib/sidecar-stderr.ts',
        'src/lib/accelerator-readiness.ts',
        'src/lib/provider-recheck-status.ts',
        'src/lib/provider-install-diagnostics.ts',
        'src/lib/status-message.ts',
        'sidecar/model-load-diagnostic.js',
        'sidecar/accelerator-merge.js',
        'src/lib/runtime-gpu.ts',
        'src/lib/snippet-scope.ts',
        'src/lib/error-detail.ts',
        'src/lib/token-estimate.ts',
        'sidecar/protocol-stdout.js',
        'sidecar/sdk-import-diagnosis.js',
        'sidecar/chat-parameter-policy.js',
        'sidecar/chat-transport.js',
        'sidecar/session-clients.js',
        'sidecar/image-dimensions.js',
        'sidecar/web-address-policy.js',
        'sidecar/web-tool.js',
        'sidecar/audio-format.js',
        'sidecar/accelerator-registration.js',
        'sidecar/model-operation-queue.js',
        'sidecar/model-updates.js',
        'sidecar/model-activity-fence.js',
        'sidecar/byom-import.js',
        'sidecar/prompt-template.js',
        'sidecar/model-classification.js',
        'sidecar/service-lifecycle.js',
        'sidecar/execution-provider.js',
        'sidecar/execution-provider-cache.js',
        'sidecar/native-service.js',
        'sidecar/fetch-response.js',
        'src/lib/model-sort.ts',
        'src/lib/context-turns.ts',
        'sidecar/gateway-http.js',
        'sidecar/model-registry.js',
        'sidecar/activity-booking.js',
        'sidecar/embedding-encoding.js',
        'sidecar/gateway.js',
        'src/lib/memory-watchdog.ts',
        'sidecar/pool-eviction.js',
        'sidecar/async-log-writer.js',
        'sidecar/monotonic-wait.js',
        'sidecar/chat-response.js',
        'sidecar/tool-calls.js',
        'sidecar/inference-metrics.js',
        'sidecar/foundry-runtime-pin.js',
        'sidecar/cuda-runtime-path.js',
        'sidecar/foundry-manager-config.js',
        'src/lib/shared-host.ts',
        'sidecar/local-model-registration.js',
        'src/lib/foundry-about.ts',
        'scripts/sidecar-resource-validation.cjs',
        'sidecar/health-ring.js',
        'sidecar/cache-inventory.js',
        'scripts/release-metadata.cjs',
        'scripts/version-files.cjs',
        'scripts/sync-versions.cjs',
        'scripts/release-assets.cjs',
        'scripts/verify-release-assets.cjs',
        'scripts/verify-ipc-contracts.cjs',
        'scripts/verify-markdown-links.cjs',
        'scripts/smoke-env.cjs',
        'scripts/stage-koffi-native.cjs',
        'scripts/ensure-bundled-node.cjs',
        'sidecar/non-generative-requests.js',
        'src/lib/non-generative-try-it.ts',
        'src/lib/request-snippets.ts',
        'src/lib/integrations.ts',
        'src/lib/persist-gate.ts',
        'scripts/find-undeclared-identifiers.mjs',
      ],
      // Set just below the level the included files actually achieve, so the
      // gate catches regressions instead of rubber-stamping them. Raise these
      // as files are added rather than leaving slack.
      thresholds: {
        lines: 97,
        functions: 94,
        branches: 84,
        statements: 95
      }
    }
  }
}));
