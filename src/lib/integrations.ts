/**
 * Integration catalog — AI coding tools that can use Flint's local
 * OpenAI-compatible endpoint as a backend.
 *
 * Each entry declares OS-aware setup snippets, a verification status, and
 * any known limitations. The UI in the Integrations tab renders cards from
 * this catalog; the same data also feeds the compact snippet list shown
 * in the Learn tab.
 *
 * Adding a tool: pick the most accurate status. Do NOT mark `verified`
 * unless the snippet has been actually exercised against a running Flint
 * endpoint. When unsure, use `community` or `research-needed`.
 */

export type IntegrationStatus =
  /** Snippet has been exercised end-to-end against a Flint endpoint. */
  | 'verified'
  /** Reported to work by users / docs but not yet exercised by the Flint team. */
  | 'community'
  /** Config not yet confirmed — snippet is a best-effort starting point only. */
  | 'research-needed';

export type IntegrationCategory =
  | 'editor'        // IDE / editor extensions
  | 'cli'           // Command-line coding agents
  | 'sdk'           // Generic SDK / library usage
  | 'agent'         // Standalone agent frameworks
  | 'chat-ui'       // Chat front ends that connect to an OpenAI-compatible provider
  | 'proxy';        // Gateways that route between several backends

export interface SetupSnippet {
  /** Short label, e.g. "Set environment variables" or "config.json". */
  label: string;
  /** Snippet language hint for the renderer (shell / json / javascript / python / yaml / text). */
  language: 'shell' | 'powershell' | 'json' | 'javascript' | 'python' | 'yaml' | 'text';
  /** Snippet body. Use the template tokens `{ENDPOINT}` and `{MODEL}` —
   *  the renderer substitutes them with the live endpoint and a placeholder
   *  model alias hint. */
  body: string;
}

export interface IntegrationOSSnippets {
  /** Steps shown when the Windows OS toggle is selected. */
  windows: SetupSnippet[];
  /** Steps shown when the macOS / Linux toggle is selected. */
  unix: SetupSnippet[];
}

export interface Integration {
  id: string;
  name: string;
  vendor: string;
  category: IntegrationCategory;
  status: IntegrationStatus;
  /** One-sentence summary shown on the card. */
  description: string;
  /** Setup snippets per OS. */
  snippets: IntegrationOSSnippets;
  /** Caveats, edge cases, or proxy requirements — rendered in an
   *  expandable section. Each entry is a single sentence/paragraph. */
  limitations?: string[];
  /** Upstream docs URL for verification. */
  docsUrl?: string;
  /**
   * Client version the snippet was actually exercised against.
   * Omit or leave unset when the status is not `verified` with a pinned version.
   */
  testedWith?: string;
}

/**
 * Substitute `{ENDPOINT}`, `{CONTAINER_ENDPOINT}` and `{MODEL}` placeholders in a snippet body.
 * The endpoint is the client-facing connect URL, usually loopback
 * (`http://127.0.0.1:<port>/v1`); WSL2 clients in NAT mode reach Flint on the Windows host
 * address instead. Bind address may be broader for LAN access — snippets still use the
 * client-facing connect URL rather than the bind address.
 * `{CONTAINER_ENDPOINT}` is the same URL with a loopback host replaced by
 * `host.docker.internal`, which is how a container reaches the host.
 * The model placeholder is a generic alias hint shown in code.
 */
export function renderSnippet(
  body: string,
  endpoint: string,
  modelHint: string = 'your-loaded-model-alias'
): string {
  const connect = endpoint || 'http://localhost:PORT/v1';
  const container = connect.replace(
    /^(https?:\/\/)(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(?=[:/]|$)/i,
    '$1host.docker.internal',
  );
  return body
    .replaceAll('{CONTAINER_ENDPOINT}', container)
    .replaceAll('{ENDPOINT}', connect)
    .replaceAll('{MODEL}', modelHint);
}

/**
 * Detect the platform for choosing default OS snippets in the UI.
 * Falls back to 'unix' for unknown platforms.
 */
export function detectPlatform(): 'windows' | 'unix' {
  if (typeof navigator === 'undefined') return 'unix';
  const platform = (navigator.platform || '').toLowerCase();
  const ua = (navigator.userAgent || '').toLowerCase();
  if (platform.startsWith('win') || ua.includes('windows')) return 'windows';
  return 'unix';
}

// -- Catalog helpers ---------------------------------------------------------

/** Use when windows and unix steps are identical — avoids duplicating snippet bodies. */
function sameForAllOS(snippets: SetupSnippet[]): IntegrationOSSnippets {
  return { windows: snippets, unix: snippets };
}

// -- Catalog -----------------------------------------------------------------

/** The same first step on every platform, so the Open WebUI recipe shares one definition. */
const OPEN_WEBUI_CONNECTION_SNIPPET: SetupSnippet = {
  label: 'Admin Settings → Connections → OpenAI API → add',
  language: 'text',
  body:
`URL:  {ENDPOINT}
      (Open WebUI in Docker: {CONTAINER_ENDPOINT})
Key:  not-needed-for-local
Models are read from the URL plus /models. Pick one that is downloaded: the list can also name catalog builds that are not.`,
};

export const integrations: Integration[] = [
  {
    id: 'generic-openai',
    name: 'OpenAI SDK (generic)',
    vendor: 'OpenAI',
    category: 'sdk',
    status: 'verified',
    description:
      'Any OpenAI-compatible client library (Python, JavaScript, Go, etc.) can point at Flint by overriding the base URL. API key is unused locally but most clients require a non-empty value.',
    snippets: sameForAllOS([
      {
        label: 'JavaScript / TypeScript',
        language: 'javascript',
        body:
`import OpenAI from "openai";

const openai = new OpenAI({
  baseURL: "{ENDPOINT}",
  apiKey: "not-needed-for-local"
});

const res = await openai.chat.completions.create({
  model: "{MODEL}",
  messages: [{ role: "user", content: "Hello" }],
});`,
      },
      {
        label: 'Python',
        language: 'python',
        body:
`from openai import OpenAI

client = OpenAI(
    base_url="{ENDPOINT}",
    api_key="not-needed-for-local",
)

res = client.chat.completions.create(
    model="{MODEL}",
    messages=[{"role": "user", "content": "Hello"}],
)`,
      },
    ]),
    limitations: [
      'Set any non-empty API key string; Flint ignores the value but most SDKs reject an empty key.',
      'Replace the model alias with the alias of a model you have loaded in Flint.',
    ],
    docsUrl: 'https://platform.openai.com/docs/api-reference',
  },

  {
    id: 'continue-dev',
    name: 'Continue.dev',
    vendor: 'Continue',
    category: 'editor',
    status: 'community',
    description:
      'Open-source VS Code and JetBrains extension for AI-assisted coding. Connects to any OpenAI-compatible endpoint via its config file.',
    snippets: sameForAllOS([
      {
        label: 'Add to ~/.continue/config.yaml (current Continue; not yet run against a real install)',
        language: 'yaml',
        body:
`name: Flint
version: 1.0.0
schema: v1
models:
  - name: Flint (local)
    provider: openai
    model: {MODEL}
    apiBase: {ENDPOINT}
    apiKey: not-needed
    roles:
      - chat
      - edit
      - apply
# Codebase indexing needs a separate embedding model with the embed role:
#  - name: Flint embeddings
#    provider: openai
#    model: your-embedding-model-alias
#    apiBase: {ENDPOINT}
#    apiKey: not-needed
#    roles:
#      - embed`,
      },
      {
        label: 'Older Continue: add to ~/.continue/config.json',
        language: 'json',
        body:
`{
  "models": [
    {
      "title": "Flint (local)",
      "provider": "openai",
      "model": "{MODEL}",
      "apiBase": "{ENDPOINT}",
      "apiKey": "not-needed"
    }
  ]
}`,
      },
    ]),
    limitations: [
      'Restart the Continue extension after editing config.json for changes to take effect.',
      'Indexing was replayed once, with Continue 2.0.0 and one BYOM embedding model on SDK 2.4.x (docs/spikes/qwen3-embedding-olive-recipe.md). It has not been re-run on SDK 2.5.0, and no other embedding model or Continue version is verified.',
      'Verified for chat completions with the older config.json; client version is not pinned until a recorded dogfood. The config.yaml snippet follows Continue\'s current schema but has not been run against a real Continue install.',
    ],
    docsUrl: 'https://docs.continue.dev/customize/model-providers/openai',
  },

  {
    id: 'opencode',
    name: 'OpenCode',
    vendor: 'Anomaly / community',
    category: 'cli',
    status: 'research-needed',
    description:
      'Open-source terminal coding agent. Provider configuration varies by build — verify against upstream docs before relying on the snippet below.',
    snippets: {
      windows: [
        {
          label: 'Set environment variables (PowerShell)',
          language: 'powershell',
          body:
`$env:OPENAI_BASE_URL = "{ENDPOINT}"
$env:OPENAI_API_KEY  = "not-needed-for-local"
# then run opencode pointing at the {MODEL} alias`,
        },
      ],
      unix: [
        {
          label: 'Set environment variables (bash/zsh)',
          language: 'shell',
          body:
`export OPENAI_BASE_URL="{ENDPOINT}"
export OPENAI_API_KEY="not-needed-for-local"
# then run opencode pointing at the {MODEL} alias`,
        },
      ],
    },
    limitations: [
      'OpenCode env-var names have shifted across releases — confirm `OPENAI_BASE_URL` (or `OPENAI_API_BASE`) against your installed version.',
      'Some builds require a provider declaration in opencode config; check upstream docs.',
    ],
    docsUrl: 'https://github.com/opencode-ai/opencode',
  },

  {
    id: 'openai-codex-cli',
    name: 'Codex CLI (open source)',
    vendor: 'OpenAI',
    category: 'cli',
    status: 'research-needed',
    description:
      "OpenAI's open-source terminal coding agent. Accepts a custom base URL via env vars in recent releases — confirm against your installed version.",
    snippets: {
      windows: [
        {
          label: 'PowerShell',
          language: 'powershell',
          body:
`$env:OPENAI_BASE_URL = "{ENDPOINT}"
$env:OPENAI_API_KEY  = "not-needed-for-local"
codex --model {MODEL}`,
        },
      ],
      unix: [
        {
          label: 'bash / zsh',
          language: 'shell',
          body:
`export OPENAI_BASE_URL="{ENDPOINT}"
export OPENAI_API_KEY="not-needed-for-local"
codex --model {MODEL}`,
        },
      ],
    },
    limitations: [
      'Some Codex CLI releases pin to OpenAI hosted endpoints and ignore base-URL overrides — verify with a small request first.',
      'Tool-calling features may depend on the loaded model supporting OpenAI-style `tool_calls`.',
    ],
    docsUrl: 'https://github.com/openai/codex',
  },

  {
    id: 'cline',
    name: 'Cline',
    vendor: 'Cline (formerly Claude Dev)',
    category: 'editor',
    status: 'research-needed',
    description:
      'VS Code extension for autonomous coding. Supports OpenAI-compatible endpoints in settings — exact field names depend on the installed version.',
    snippets: sameForAllOS([
      {
        label: 'VS Code settings (OpenAI-compatible provider)',
        language: 'json',
        body:
`{
  "cline.apiProvider": "openai",
  "cline.openAiBaseUrl": "{ENDPOINT}",
  "cline.openAiApiKey": "not-needed",
  "cline.openAiModelId": "{MODEL}"
}`,
      },
    ]),
    limitations: [
      'Setting keys have changed across Cline versions — check the extension settings UI for the exact key names in your install.',
      'Not yet exercised against a pinned Cline version — remains Unverified until a recorded dogfood.',
    ],
    docsUrl: 'https://github.com/cline/cline',
  },

  {
    id: 'github-copilot-vscode',
    name: 'GitHub Copilot (VS Code)',
    vendor: 'GitHub / Microsoft',
    category: 'editor',
    status: 'community',
    description:
      'GitHub Copilot in VS Code integrates natively with Foundry Local through its Bring-Your-Own model provider surface. Loaded Flint models appear in the Copilot model picker.',
    snippets: sameForAllOS([
      {
        label: 'Steps (VS Code)',
        language: 'text',
        body:
`1. Install the GitHub Copilot extension in VS Code (sign in if prompted).
2. Make sure Flint is running and a model is loaded (alias: {MODEL}).
3. Open the Copilot Chat model picker → "Manage Models" → choose
   the Foundry Local / OpenAI-compatible provider option.
4. Set base URL: {ENDPOINT}
   API key: any non-empty value (Flint ignores it)
   Model: {MODEL}
5. Select the new model in the Copilot Chat dropdown.

Exact menu wording shifts between Copilot releases; check upstream docs if
the picker layout differs from the steps above.`,
      },
    ]),
    limitations: [
      'Requires a recent Copilot Chat build that exposes the BYO-model picker — older versions do not show this menu.',
      'Only the chat surface accepts custom providers; inline completions still go through the hosted Copilot backend.',
    ],
    docsUrl: 'https://docs.github.com/en/copilot',
  },

  {
    id: 'curl-smoke-test',
    name: 'curl / PowerShell smoke test',
    vendor: 'Any HTTP client',
    category: 'sdk',
    status: 'community',
    description:
      'Check the endpoint by hand before configuring a tool: list the models Flint serves, then send one chat request by alias. Flint loads a cached model on first use.',
    snippets: {
      windows: [
        {
          label: 'PowerShell (list models, then chat)',
          language: 'powershell',
          body:
`Invoke-RestMethod "{ENDPOINT}/models" | Select-Object -ExpandProperty data | Select-Object id

$body = @{
  model    = "{MODEL}"
  messages = @(@{ role = "user"; content = "Say hello in five words." })
} | ConvertTo-Json -Depth 5
Invoke-RestMethod -Method Post -Uri "{ENDPOINT}/chat/completions" -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($body))`,
        },
      ],
      unix: [
        {
          label: 'curl (list models, then chat)',
          language: 'shell',
          body:
`curl -s {ENDPOINT}/models

curl -s {ENDPOINT}/chat/completions \\
  -H "Content-Type: application/json" \\
  -d '{"model": "{MODEL}", "messages": [{"role": "user", "content": "Say hello in five words."}]}'`,
        },
      ],
    },
    limitations: [
      'The first request for a cached model that is not loaded waits for the load; a model that is not downloaded is never fetched by a request. With SDK 2.5.0 the model list also names catalog builds that are not downloaded, so pick one you have downloaded (the Models page shows which).',
      'Add "stream": true to the chat body for server-sent events ending in [DONE].',
    ],
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
  },

  {
    id: 'dotnet-meai',
    name: '.NET (Microsoft.Extensions.AI)',
    vendor: 'Microsoft',
    category: 'sdk',
    status: 'community',
    description:
      'Use Flint through IChatClient, the shared .NET chat abstraction, so the same code can later target another provider. The OpenAI client is pointed at Flint instead of api.openai.com.',
    snippets: sameForAllOS([
      {
        label: 'Install packages',
        language: 'shell',
        body:
`dotnet add package Microsoft.Extensions.AI.OpenAI`,
      },
      {
        label: 'C#',
        language: 'text',
        body:
`using System.ClientModel;
using Microsoft.Extensions.AI;
using OpenAI;

IChatClient client = new OpenAIClient(
        new ApiKeyCredential("not-needed-for-local"),
        new OpenAIClientOptions { Endpoint = new Uri("{ENDPOINT}") })
    .GetChatClient("{MODEL}")
    .AsIChatClient();

var response = await client.GetResponseAsync("Say hello in five words.");
Console.WriteLine(response.Text);`,
      },
    ]),
    limitations: [
      'Not exercised against Flint by the team. Microsoft documents the same pattern for other local OpenAI-compatible servers (for example the Llama on Windows sample on the .NET blog).',
      'Add the Microsoft.Extensions.AI package (dotnet add package Microsoft.Extensions.AI) and .AsBuilder().UseFunctionInvocation().Build() to let the client run function tools; whether the model emits tool_calls depends on the model.',
    ],
    docsUrl: 'https://learn.microsoft.com/dotnet/ai/microsoft-extensions-ai',
  },

  {
    id: 'open-webui',
    name: 'Open WebUI',
    vendor: 'Open WebUI',
    category: 'chat-ui',
    status: 'community',
    description:
      'Self-hosted chat front end with side-by-side model comparison, prompt library and knowledge bases. Add Flint as an OpenAI-compatible connection.',
    snippets: {
      windows: [
        OPEN_WEBUI_CONNECTION_SNIPPET,
        {
          label: 'Or with environment variables (Docker, PowerShell)',
          language: 'powershell',
          body:
`docker run -d --name open-webui -p 127.0.0.1:3000:8080 \`
  -v open-webui:/app/backend/data \`
  --add-host=host.docker.internal:host-gateway \`
  -e OPENAI_API_BASE_URL="{CONTAINER_ENDPOINT}" \`
  -e OPENAI_API_KEY="not-needed-for-local" \`
  ghcr.io/open-webui/open-webui:main`,
        },
      ],
      unix: [
        OPEN_WEBUI_CONNECTION_SNIPPET,
        {
          label: 'Or with environment variables (Docker)',
          language: 'shell',
          body:
`docker run -d --name open-webui -p 127.0.0.1:3000:8080 \\
  -v open-webui:/app/backend/data \\
  --add-host=host.docker.internal:host-gateway \\
  -e OPENAI_API_BASE_URL="{CONTAINER_ENDPOINT}" \\
  -e OPENAI_API_KEY="not-needed-for-local" \\
  ghcr.io/open-webui/open-webui:main`,
        },
      ],
    },
    limitations: [
      'From inside a container, 127.0.0.1 is the container itself, so the Docker command and the Docker connection URL above use host.docker.internal. Whether Flint\'s default loopback address answers a request that arrives under that name depends on Docker: on Linux Docker Engine the name is the bridge gateway, which a loopback-only service does not answer; Docker Desktop (Windows and macOS) makes the connection from the host process, but the team has not confirmed that a loopback-only Flint answers it. If Open WebUI cannot reach Flint, widen the bind in Settings → Network (Open WebUI\'s FAQ advises listening on all interfaces for host services) only on a trusted network, because Flint\'s endpoint has no authentication. Flint starts a model for a name only on requests it sees as coming from this computer, so if you see "must be loaded before inference", load the model in Flint first.',
      'The Docker command publishes Open WebUI on this machine only (127.0.0.1:3000) and keeps its data, including the administrator account, in the open-webui volume. Open WebUI makes the first account that registers its administrator, so create yours before the port is reachable by anyone else (see https://docs.openwebui.com/security/accepted-risks/first-run-bootstrap-window/).',
      'Not exercised against Flint by the team; this is Open WebUI\'s documented OpenAI-compatible connection.',
      'The :main image tag moves; pin a release tag for a repeatable setup. Flint\'s endpoint has no authentication, so anything that can reach the port can use your models; keep it on loopback unless the network is trusted.',
    ],
    docsUrl: 'https://docs.openwebui.com/getting-started/quick-start/connect-a-provider/',
  },

  {
    id: 'aider',
    name: 'Aider',
    vendor: 'Aider',
    category: 'cli',
    status: 'community',
    description:
      'Terminal pair-programming tool. Aider reaches OpenAI-compatible servers through the openai/ model prefix and a base URL.',
    snippets: {
      windows: [
        {
          label: 'PowerShell',
          language: 'powershell',
          body:
`$env:OPENAI_API_BASE = "{ENDPOINT}"
$env:OPENAI_API_KEY  = "not-needed-for-local"
aider --model openai/{MODEL}`,
        },
      ],
      unix: [
        {
          label: 'bash / zsh',
          language: 'shell',
          body:
`export OPENAI_API_BASE="{ENDPOINT}"
export OPENAI_API_KEY="not-needed-for-local"
aider --model openai/{MODEL}`,
        },
      ],
    },
    limitations: [
      'Not exercised against Flint by the team.',
      'Small local models often cannot follow Aider\'s edit formats; try a larger coding model, or `--edit-format whole`.',
    ],
    docsUrl: 'https://aider.chat/docs/llms/openai-compat.html',
  },

  {
    id: 'langchain-python',
    name: 'LangChain (Python)',
    vendor: 'LangChain',
    category: 'sdk',
    status: 'community',
    description:
      'Point langchain-openai at Flint for chat and embeddings. LlamaIndex has the same shape through its OpenAI-like integration.',
    snippets: sameForAllOS([
      {
        label: 'Chat model',
        language: 'python',
        body:
`from langchain_openai import ChatOpenAI

llm = ChatOpenAI(
    base_url="{ENDPOINT}",
    api_key="not-needed-for-local",
    model="{MODEL}",
)
print(llm.invoke("Say hello in five words.").content)`,
      },
      {
        label: 'Embeddings (needs an embedding model)',
        language: 'python',
        body:
`from langchain_openai import OpenAIEmbeddings

embeddings = OpenAIEmbeddings(
    base_url="{ENDPOINT}",
    api_key="not-needed-for-local",
    model="your-embedding-model-alias",
    # Send plain strings; the default sends token ids, which local servers do not accept.
    check_embedding_ctx_length=False,
)
vector = embeddings.embed_query("hello")`,
      },
      {
        label: 'LlamaIndex',
        language: 'python',
        body:
`from llama_index.llms.openai_like import OpenAILike

llm = OpenAILike(
    model="{MODEL}",
    api_base="{ENDPOINT}",
    api_key="not-needed-for-local",
    is_chat_model=True,
)`,
      },
    ]),
    limitations: [
      'Not exercised against Flint by the team. The embedding example needs a model from /v1/models that is an embedding model and is downloaded (the list can name catalog builds that are not); the Foundry catalog lists qwen3-embedding models.',
      'Structured output and tool calling depend on the model, not on the client library.',
    ],
    docsUrl: 'https://python.langchain.com/docs/integrations/chat/openai/',
  },

  {
    id: 'litellm-proxy',
    name: 'LiteLLM proxy',
    vendor: 'BerriAI',
    category: 'proxy',
    status: 'community',
    description:
      'Put one OpenAI-compatible gateway in front of Flint and other backends (hosted APIs, Ollama, Llama on Windows) when a client needs fallback or a single URL for several runtimes.',
    snippets: sameForAllOS([
      {
        label: 'config.yaml',
        language: 'yaml',
        body:
`model_list:
  - model_name: local-flint
    litellm_params:
      model: openai/{MODEL}
      api_base: {ENDPOINT}
      api_key: not-needed-for-local`,
      },
      {
        label: 'Run',
        language: 'shell',
        body:
`litellm --config config.yaml --host 127.0.0.1 --port 4000
# clients then use http://127.0.0.1:4000/v1 and the model name local-flint`,
      },
    ]),
    limitations: [
      'Not exercised against Flint by the team. Flint does not need a proxy for a single local endpoint; use one only for multi-backend routing.',
      'LiteLLM listens on all interfaces unless told otherwise, so the example binds it to 127.0.0.1. Flint sees the proxy as a local caller: anyone who can reach the proxy can make Flint load a downloaded model. Before binding it to a network address, give the proxy its own authentication (a master key).',
    ],
    docsUrl: 'https://docs.litellm.ai/docs/providers/openai_compatible',
  },

  {
    id: 'zed',
    name: 'Zed',
    vendor: 'Zed Industries',
    category: 'editor',
    status: 'research-needed',
    description:
      'Zed can register an OpenAI-compatible provider in settings.json. Field names have changed across releases, so treat this as a starting point.',
    snippets: sameForAllOS([
      {
        label: 'settings.json (starting point, unverified)',
        language: 'json',
        body:
`{
  "language_models": {
    "openai_compatible": {
      "Flint": {
        "api_url": "{ENDPOINT}",
        "available_models": [
          {
            "name": "{MODEL}",
            "display_name": "{MODEL} (Flint)",
            "max_tokens": 32768
          }
        ]
      }
    }
  }
}`,
      },
    ]),
    limitations: [
      'Not exercised against Flint. Zed asks for the provider API key in its UI; enter any non-empty value.',
      'Check the model capability fields in the upstream docs for your installed Zed version.',
    ],
    docsUrl: 'https://zed.dev/docs/ai/llm-providers',
  },

  {
    id: 'desktop-chat-clients',
    name: 'Other chat apps (Jan, AnythingLLM, Msty and similar)',
    vendor: 'Various',
    category: 'chat-ui',
    status: 'research-needed',
    description:
      'Chat apps that accept a custom OpenAI-compatible provider can use Flint as one of several backends. Menu names differ per app, so these are the three values every one of them asks for.',
    snippets: sameForAllOS([
      {
        label: 'Provider values',
        language: 'text',
        body:
`Provider type: OpenAI-compatible / custom OpenAI
Base URL:      {ENDPOINT}
API key:       not-needed-for-local
Model:         {MODEL}   (or pick from the list the app reads from {ENDPOINT}/models)`,
      },
    ]),
    limitations: [
      'No per-app recipe has been exercised. Confirm the field names in the app, and use the base URL ending in /v1 exactly as shown. The model list the app reads can include catalog builds that are not downloaded; only a downloaded model answers.',
    ],
  },

  {
    id: 'hermes-agent',
    name: 'Hermes Agent',
    vendor: 'Nous Research',
    category: 'agent',
    status: 'research-needed',
    description:
      'Self-improving agent framework from Nous Research. Backend configuration not yet verified against Flint.',
    snippets: {
      windows: [
        {
          label: 'Likely env-var pattern (unverified)',
          language: 'powershell',
          body:
`$env:OPENAI_BASE_URL = "{ENDPOINT}"
$env:OPENAI_API_KEY  = "not-needed-for-local"
# Confirm the exact env-var names against Hermes docs before relying on this.`,
        },
      ],
      unix: [
        {
          label: 'Likely env-var pattern (unverified)',
          language: 'shell',
          body:
`export OPENAI_BASE_URL="{ENDPOINT}"
export OPENAI_API_KEY="not-needed-for-local"
# Confirm the exact env-var names against Hermes docs before relying on this.`,
        },
      ],
    },
    limitations: [
      'No verified recipe yet — please open an issue if you confirm a working configuration.',
    ],
    docsUrl: 'https://nousresearch.com',
  },

  {
    id: 'openclaw',
    name: 'OpenClaw',
    vendor: 'OpenClaw',
    category: 'agent',
    status: 'community',
    description:
      'Agentic coding tool. OpenClaw natively supports OpenAI-compatible local endpoints — point it at Flint directly per its "local models" gateway docs. No translation proxy required for the standard path. Running OpenClaw inside WSL2? On Windows 11 22H2+ with WSL 2.0+, enable mirrored networking in Settings → Network → WSL clients, then restart WSL. Otherwise, use the manual NAT setup there. In default NAT mode, the snippet below cannot reach Flint on 127.0.0.1.',
    snippets: {
      windows: [
        {
          label: 'Direct OpenAI-compatible config (PowerShell)',
          language: 'powershell',
          body:
`$env:OPENAI_BASE_URL = "{ENDPOINT}"
$env:OPENAI_API_KEY  = "not-needed-for-local"

openclaw  # then select {MODEL} in the model picker

# Exact env-var names and any required provider hint live in the OpenClaw
# "Other OpenAI-compatible local proxies" section linked below.`,
        },
      ],
      unix: [
        {
          label: 'Direct OpenAI-compatible config (bash/zsh)',
          language: 'shell',
          body:
`export OPENAI_BASE_URL="{ENDPOINT}"
export OPENAI_API_KEY="not-needed-for-local"

openclaw  # then select {MODEL} in the model picker

# Exact env-var names and any required provider hint live in the OpenClaw
# "Other OpenAI-compatible local proxies" section linked below.`,
        },
      ],
    },
    limitations: [
      'Community-reported; not pinned to a Flint-tested OpenClaw version.',
      'Prefer to leave WSL in NAT mode? Settings → Network → WSL clients also lists the manual steps — WSL clients then connect to the Windows host address instead of 127.0.0.1.',
      'Tool-calling and streaming features depend on the loaded Flint model exposing OpenAI-style `tool_calls` / streaming.',
      'Optional advanced setup — a LiteLLM proxy in front of Flint provides cross-backend routing (e.g. fallback between local Flint and Azure AI Foundry) and uniform API-key handling, but is not required for direct OpenClaw → Flint use.',
      'See also: flthibau/sample-OpenClaw-on-Azure-with-AI-Foundry, the techbloat.com OpenClaw + Azure Foundry + LiteLLM guide, and the Feb 2026 azurefeeds.com walkthrough — those describe the LiteLLM routing pattern for multi-backend setups.',
    ],
    docsUrl: 'https://open-claw.bot/docs/gateway/local-models/#other-openai-compatible-local-proxies',
  },

  {
    id: 'droid',
    name: 'Droid',
    vendor: 'Factory',
    category: 'cli',
    status: 'research-needed',
    description:
      "Factory's coding agent for terminal and IDEs. Custom-backend configuration not yet verified.",
    snippets: {
      windows: [
        {
          label: 'Placeholder (unverified)',
          language: 'powershell',
          body:
`$env:OPENAI_BASE_URL = "{ENDPOINT}"
$env:OPENAI_API_KEY  = "not-needed-for-local"
# Confirm Droid-specific env vars or config file location against upstream docs.`,
        },
      ],
      unix: [
        {
          label: 'Placeholder (unverified)',
          language: 'shell',
          body:
`export OPENAI_BASE_URL="{ENDPOINT}"
export OPENAI_API_KEY="not-needed-for-local"
# Confirm Droid-specific env vars or config file location against upstream docs.`,
        },
      ],
    },
    limitations: [
      'No verified recipe yet against Flint. Factory.ai\'s docs describe BYO-model paths for some plans — confirm the exact env vars / config keys for your installed Droid version before relying on the snippet.',
      'If Droid only accepts hosted Factory backends in your tier, an OpenAI→whatever-protocol LiteLLM proxy may be required (see the 0.3 "local API-key proxy" roadmap item).',
    ],
    docsUrl: 'https://factory.ai/',
  },

  {
    id: 'pi-toolkit',
    name: 'Pi',
    vendor: 'pi.dev',
    category: 'agent',
    status: 'research-needed',
    description:
      'Minimal AI agent toolkit with plugin support (pi.dev). Backend / model-provider configuration not yet verified against Flint.',
    snippets: {
      windows: [
        {
          label: 'Likely env-var pattern (unverified)',
          language: 'powershell',
          body:
`$env:OPENAI_BASE_URL = "{ENDPOINT}"
$env:OPENAI_API_KEY  = "not-needed-for-local"
# Confirm Pi's actual provider config (package manifest, plugin config, or
# CLI flags at pi.dev/packages) before relying on this.`,
        },
      ],
      unix: [
        {
          label: 'Likely env-var pattern (unverified)',
          language: 'shell',
          body:
`export OPENAI_BASE_URL="{ENDPOINT}"
export OPENAI_API_KEY="not-needed-for-local"
# Confirm Pi's actual provider config (package manifest, plugin config, or
# CLI flags at pi.dev/packages) before relying on this.`,
        },
      ],
    },
    limitations: [
      'No verified Pi recipe yet — please open an issue if you confirm a working Pi plugin/package that targets Flint.',
      'Pi is plugin-based; the backend setting may live in a per-plugin manifest rather than global env vars.',
    ],
    docsUrl: 'https://pi.dev/packages',
  },
];
