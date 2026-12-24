# BYOM recipes: getting a model into Foundry Local format

Foundry Local runs **ONNX Runtime GenAI** packages only. Flint imports a folder
that already is one (`genai_config.json`, a tokenizer, at least one `.onnx`) and
links one that also has an `inference_model.json`; it does not convert models and
bundles no Python. This page is the shortest honest route from what you have to
such a folder. Flint's import dialog points here when it recognises one of these
sources.

Nothing below is a Flint-qualified recipe unless it says so. A converted model
loading is not proof it answers correctly: run it in the **Model Arena** or the
endpoint self-test before relying on it. Registration and discovery are not
inference proof ([spike evidence](./spikes/foundry-2.1.0-spike.md)).

## What do you have?

| You have | Do this |
|---|---|
| A folder with `genai_config.json` + `.onnx` + tokenizer | Import it from Models (link it only if it already has `inference_model.json`). Done. |
| A Hugging Face checkpoint (`*.safetensors`, `pytorch_model*.bin`, `config.json`) | [Model builder](#hugging-face-checkpoint) |
| A fine-tune of a supported architecture | [Model builder with `-i`](#fine-tuned-or-local-checkpoint) |
| An AWQ/GPTQ INT4 checkpoint of a supported architecture | [Model builder, `-p int4`](#fine-tuned-or-local-checkpoint) |
| A float16/float32 `.gguf` | [Model builder with a GGUF input](#gguf) |
| A quantized `.gguf` (Q4_K_M, Q8_0, …) | Run it in a llama.cpp-based tool; see [GGUF](#gguf) |
| Plain `.onnx` files, no `genai_config.json` (Transformers.js, Optimum, SBERT exports) | Not importable. Convert the original checkpoint with the builder instead |
| An embedding or reranker model | [Olive recipes](#embeddings-and-other-non-chat-models) |
| An architecture the builder does not list | Cannot be fixed here; see [Limits](#limits) |

## Hugging Face checkpoint

Install the builder in its own virtual environment (this isolates packages only, not
what a checkpoint can do; see the warning below), with a version matching the
GenAI runtime the Foundry SDK ships. SDK 2.5.0's native payload carries
ONNX Runtime 1.32.0 and `onnxruntime-genai` 0.20.0
(`node_modules/foundry-local-sdk/deps_versions.json`). A package built by a much
newer builder can need operators or `genai_config.json` fields the shipped
runtime does not know, and then fails at load time. Whether a particular
builder version loads on a given SDK is not verified here.

The builder is a Python 3.11–3.14 package (the 0.20.0 wheels target those); check
`python3 --version` first, or create the environment with `python3.12 -m venv` when your
default interpreter is older or newer. `torch` is a large download and ships wheels for
only some platforms: on Windows on Arm, a native Arm64 Python may have no `torch` wheel,
so create the environment with an x64 Python (install the x64 build and run its
`python.exe` by full path; `py -3.12` can select the Arm64 one) or convert on another
machine and copy the output folder over.
`onnxruntime-genai` declares only `numpy` and `onnxruntime`; the builder module
also imports `onnx_ir`, `torch` and `transformers`, so install them explicitly.
Run every command with the virtual environment's own interpreter so a different
`python` on `PATH` cannot be picked up.

macOS / Linux:

```bash
python3 -m venv .venv
.venv/bin/python -m pip install onnxruntime-genai==0.20.0 onnx-ir torch transformers
.venv/bin/python -m onnxruntime_genai.models.builder \
  -m Qwen/Qwen3-0.6B -o ./qwen3-0.6b-int4-cpu -p int4 -e cpu -c ./hf-cache
```

Windows (PowerShell):

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install onnxruntime-genai==0.20.0 onnx-ir torch transformers
.\.venv\Scripts\python.exe -m onnxruntime_genai.models.builder `
  -m Qwen/Qwen3-0.6B -o .\qwen3-0.6b-int4-cpu -p int4 -e cpu -c .\hf-cache
```

> **Treat a checkpoint you did not make as untrusted code.** Loading one runs
> inside this Python environment with your user's permissions.
> - Prefer `*.safetensors`. A `pytorch_model*.bin` file is a pickle and can run
>   code when loaded; use PyTorch 2.6 or newer, which loads weights-only by default.
> - Leave `hf_remote` at its default (`false`). The builder's README states that
>   `hf_remote=true` is equivalent to running arbitrary code from that repository
>   as the current user; set it only for a repository you fully trust.
> - Build in a disposable VM or container, not in a shell that holds cloud, SSH or
>   Hugging Face credentials. A virtual environment does not contain code running with
>   your permissions.

- `-m` is a Hugging Face model id. `-c` is a scratch cache for the download.
- `-p` is the precision (`int4`, `fp16`, `fp32`, …). `-e` is the execution
  provider the output is built for: `cpu`, `cuda`, `dml`, and others the builder
  lists with `--help`. The output only runs on that provider, so build for one
  that Foundry Local registers on the machine that will run it.
- Gated or private repositories need the builder's `--extra_options` for Hugging
  Face authentication; models whose architecture ships its own code need
  `hf_remote=true` (see the warning above). See its
  [README](https://github.com/microsoft/onnxruntime-genai/blob/v0.20.0/src/python/py/models/README.md).
  Flint never handles that token.

Then import the output folder from **Models → Add model folder…**. If the folder
has no `inference_model.json`, Flint writes one in its copy, choosing the prompt
template from the model's `chat_template.jinja` first, then its architecture. When
it is not confident, the dialog opens the template editor; check it. A template
missing the literal `{Content}` placeholder loads but silently drops message text.

## Fine-tuned or local checkpoint

A customized or fine-tuned model of a supported architecture loads in Hugging
Face style from a folder:

```bash
.venv/bin/python -m onnxruntime_genai.models.builder \
  -i ./my-finetune -o ./my-finetune-int4-cpu -p int4 -e cpu -c ./hf-cache
```

On Windows use `.\.venv\Scripts\python.exe` with the same arguments.

An already-quantized AWQ or GPTQ INT4 checkpoint uses the same command with
`-p int4`. The tokenizer and `chat_template.jinja` must be in the input folder
and are copied to the output.

## GGUF

Foundry Local cannot load GGUF; Flint refuses it before any native call.

- **Float16/float32 GGUF:** the builder's
  [README](https://github.com/microsoft/onnxruntime-genai/blob/main/src/python/py/models/README.md#gguf-model)
  documents this input ("your float16/float32 GGUF model"). Its GGUF loader imports the
  `gguf` package, which the install above does not include, so add it first (on
  Windows, `.\.venv\Scripts\python.exe -m pip install gguf`):

  ```bash
  .venv/bin/python -m pip install gguf
  .venv/bin/python -m onnxruntime_genai.models.builder \
    -m <hf-model-id> -i ./model-f16.gguf -o ./out -p int4 -e cpu -c ./hf-cache
  ```

  `<hf-model-id>` is the Hugging Face repository the GGUF was made from (for example
  `Qwen/Qwen3-0.6B`); the builder reads that model's configuration and tokenizer.

  A GGUF file is parsed by a third-party reader; treat one from an unknown
  source with the same caution as a checkpoint.

- **Quantized GGUF (Q4_K_M, Q8_0, …):** that README describes only float16/float32
  GGUF, so do not expect this to work. Use a llama.cpp-based runtime instead:
  [Llama on Windows](https://devblogs.microsoft.com/dotnet/local-models-dotnet-llama-windows/),
  Ollama, or LM Studio. Each serves an OpenAI-compatible endpoint, so Flint's
  generated client configurations work against it with a different base URL
  (see the Integrations view). Flint does not yet drive those endpoints itself
  ([PLATFORM_REVIEW.md](./PLATFORM_REVIEW.md#llama-on-windows-and-peer-runtimes)).

## Embeddings and other non-chat models

The model builder targets generative decoders. Embedding models usually go
through [Olive](https://github.com/microsoft/Olive), and Microsoft publishes
recipes at [`microsoft/olive-recipes`](https://github.com/microsoft/olive-recipes).

- The one recipe Flint has replayed is the Qwen3 Embedding 0.6B CUDA INT4 build,
  recorded in [spikes/qwen3-embedding-olive-recipe.md](./spikes/qwen3-embedding-olive-recipe.md)
  with its pins and required post-export fixes. That note is an evidence record
  for one model on one SDK (2.4.x), **not** a general recipe and not proof for the
  2.5.0 runtime.
- Upstream recipes do not pin the Hugging Face revision, install Olive from
  `main`, and may need metadata fixes after export. Pin all of those yourself and
  keep the lock file with the output.
- Embedding folders import with task `embeddings` (Flint omits `PromptTemplate`).
  Dimensions and cosine agreement with the source model are yours to check.
- Reranking and decision models (`ranking`, `decision` tasks) are catalog models
  in SDK 2.5.0. Flint has no BYOM path for authoring them.

## Verify the result

1. Import it; the dialog shows architecture, context length and template source.
2. **Chat model:** load it and send a prompt in the Playground; check the reply is
   coherent, which catches a wrong prompt template or a provider mismatch.
3. **Embedding model:** the Playground chat picker does not list embedding models.
   Request two related and one unrelated string over `/v1/embeddings` (Integrations
   shows the endpoint) and check the similarity ordering.
4. Run the endpoint self-test before wiring a tool to the model.

## Limits

- **Architecture support is fixed by the builder and the shipped runtime.** The
  builder README lists the supported architectures (for example Llama, Mistral,
  Phi, Qwen, Gemma, DeepSeek, Granite, SmolLM3, Whisper at the time of writing;
  check the version you install). A conversion that stops on an unknown
  architecture needs upstream support; there is nothing for Flint to configure.
- **A newer architecture may build but not load.** The builder and the runtime
  inside Foundry Local ship separately. See the version note under
  [Hugging Face checkpoint](#hugging-face-checkpoint).
- **A provider-specific build runs on that provider only.** A `cuda` build does
  not run on a machine where only the CPU provider is registered.
- Flint does not download from Hugging Face and does not run Python on your
  behalf. A curated, pinned catalog of validated imports is a later item
  ([BACKLOG.md](./BACKLOG.md)).
