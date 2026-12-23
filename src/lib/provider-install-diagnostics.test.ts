import { describe, expect, it } from 'vitest';
import {
  describeProviderInstallIssue,
  parseProviderInstallIssues,
  providerInstallIssueSummary,
  providerInstallKey,
  withProviderInstallIssue,
} from './provider-install-diagnostics';
import { classifySidecarStderrLine } from './sidecar-stderr';

/** Raw core stderr as the transport stores it in the Diagnostic Log. */
function fromStderr(raw: string[]) {
  return raw.map((line) => ({ source: 'sdk', message: classifySidecarStderrLine(line).message }));
}

describe('raw core stderr', () => {
  const HOST_URL = 'https://foundrypackages-ffhrdhbxb7gpdreh.b02.azurefd.net';

  it('explains a refused CUDA download from bracketed stderr lines', () => {
    const logs = fromStderr([
      '[info] Downloading and registering EP: CUDAExecutionProvider',
      "[info] CUDA EP: installing bundle 'cuda-ep-win-x64-ort-1.31.0-genai-0.19.0-20261104-010352'",
      `[warning] HTTP download failed for ${HOST_URL}/cuda-ep-bins-win-x64-20261104-010352.zip: HTTP status 403`,
      "[warning] CUDA EP: download failed for artifact 'cuda-ep'",
      '[info] Downloading and registering EP: CUDAExecutionProvider',
      '[warning] CUDA EP: max install attempts reached',
    ]);
    expect(providerInstallIssueSummary(logs, [{ name: 'CUDAExecutionProvider', isRegistered: false }]))
      .toEqual({
        message:
          'CUDAExecutionProvider download failed with HTTP 403 for cuda-ep-bins-win-x64-20261104-010352.zip. '
          + 'Foundry stopped retrying CUDAExecutionProvider for this session; restart Flint once the download is reachable to try again.',
        restartRequired: true,
      });
  });

  it('attributes a refusal by its artifact line when only warnings are logged', () => {
    const logs = fromStderr([
      '[warning] WebGPU EP: install error: adapter unavailable',
      `[warning] HTTP download failed for ${HOST_URL}/cuda-ep-bins-win-x64-20261104-010352.zip: HTTP status 403`,
      "[warning] CUDA EP: download failed for artifact 'cuda-ep'",
      '[warning] Failed to download or register EP(s) [CUDAExecutionProvider]; continuing with the remaining execution providers (CPU is always available). See earlier logs for the underlying cause.',
    ]);
    const issues = parseProviderInstallIssues(logs);
    expect([...issues.keys()]).toEqual(['cuda']);
    expect(issues.get('cuda')).toMatchObject({ httpStatus: 403, attemptsExhausted: false });
  });
});

describe('withProviderInstallIssue', () => {
  it('adds the explanation as a separate sentence', () => {
    expect(withProviderInstallIssue(
      'Registered 2; failed 1: CUDAExecutionProvider (runtime did not confirm registration)',
      'CUDAExecutionProvider download failed with HTTP 403.',
    )).toBe(
      'Registered 2; failed 1: CUDAExecutionProvider (runtime did not confirm registration). '
      + 'CUDAExecutionProvider download failed with HTTP 403.',
    );
    expect(withProviderInstallIssue('Provider rebuild failed for CUDAExecutionProvider.', 'Detail.'))
      .toBe('Provider rebuild failed for CUDAExecutionProvider. Detail.');
    expect(withProviderInstallIssue('Status', '')).toBe('Status');
    expect(withProviderInstallIssue('', 'Detail.')).toBe('Detail.');
  });
});

const HOST = 'https://foundrypackages-ffhrdhbxb7gpdreh.b02.azurefd.net';
const sdk = (message: string) => ({ source: 'sdk', message });

// Core stderr from an SDK/core 2.4.1 startup whose CUDA bundle download was
// refused, with the [level] prefix already stripped by the transport.
const REFUSED_CUDA_STARTUP = [
  sdk('WinML EP discovered: NvTensorRTRTXExecutionProvider (state: 1)'),
  sdk('Auto-registering CUDA EP alongside NvTensorRTRTX (shared GenAI CUDA library)'),
  sdk('Downloading and registering EP: NvTensorRTRTXExecutionProvider'),
  sdk("EP registration: 'NvTensorRTRTXExecutionProvider' registered successfully (library=C:\\Program Files\\WindowsApps\\TRT\\onnxruntime_providers_nv_tensorrt_rtx.dll, version=0.1.0)"),
  sdk('Downloading and registering EP: CUDAExecutionProvider'),
  sdk("CUDA EP: installing bundle 'cuda-ep-win-x64-ort-1.31.0-genai-0.19.0-20261104-010352'"),
  sdk(`HTTP download failed for ${HOST}/cuda-ep-bins-win-x64-20261104-010352.zip: HTTP status 403`),
  sdk("CUDA EP: download failed for artifact 'cuda-ep'"),
  sdk('Failed to download or register EP(s) [CUDAExecutionProvider]; continuing with the remaining execution providers (CPU is always available). See earlier logs for the underlying cause.'),
  sdk('Downloading and registering EP: WebGpuExecutionProvider'),
  sdk("WebGPU EP: reusing verified bundle 'webgpu-ep-0.2.1-win-x64'"),
  sdk("EP registration: 'Foundry.WebGPU' registered successfully (library=C:\\ep\\webgpu-ep\\bin\\onnxruntime_providers_webgpu.dll, version=unknown)"),
  sdk('WebGPU EP: ready (install_path=C:\\ep\\webgpu-ep\\bin)'),
  sdk('Downloading and registering EP: CUDAExecutionProvider'),
  sdk('CUDA EP: max install attempts reached'),
  sdk('Failed to download or register EP(s) [CUDAExecutionProvider]; continuing with the remaining execution providers (CPU is always available). See earlier logs for the underlying cause.'),
];

const PROVIDERS_AFTER = [
  { name: 'NvTensorRTRTXExecutionProvider', isRegistered: true },
  { name: 'CUDAExecutionProvider', isRegistered: false },
  { name: 'WebGpuExecutionProvider', isRegistered: true },
];

describe('providerInstallKey', () => {
  it('matches discovery names to the names the core logs', () => {
    expect(providerInstallKey('CUDAExecutionProvider')).toBe('cuda');
    expect(providerInstallKey('WebGpuExecutionProvider')).toBe(providerInstallKey('Foundry.WebGPU'));
  });
});

describe('parseProviderInstallIssues', () => {
  it('attaches a refused download and the exhausted install budget to CUDA only', () => {
    const issues = parseProviderInstallIssues(REFUSED_CUDA_STARTUP);
    expect([...issues.keys()]).toEqual(['cuda']);
    expect(issues.get('cuda')).toEqual({
      provider: 'CUDAExecutionProvider',
      httpStatus: 403,
      artifact: 'cuda-ep-bins-win-x64-20261104-010352.zip',
      attemptsExhausted: true,
    });
  });

  it('ignores Flint diagnostics and app lines that quote core text', () => {
    const issues = parseProviderInstallIssues([
      { source: 'app', message: 'Downloading and registering EP: CUDAExecutionProvider' },
      { source: 'sidecar', message: `HTTP download failed for ${HOST}/x.zip: HTTP status 403` },
      { source: 'app', message: 'CUDA EP: max install attempts reached' },
    ]);
    expect(issues.size).toBe(0);
  });

  it('clears an earlier refusal once the provider registers', () => {
    const issues = parseProviderInstallIssues([
      ...REFUSED_CUDA_STARTUP,
      sdk('Downloading and registering EP: CUDAExecutionProvider'),
      sdk('CUDA EP: ready (override_env=FOUNDRY_LOCAL_CUDA_EP_LIBRARY install_path=C:\\ep\\onnxruntime_providers_cuda.dll)'),
    ]);
    expect(issues.size).toBe(0);
  });

  it('resets the exhausted flag on a new attempt but keeps the last refusal', () => {
    const issues = parseProviderInstallIssues([
      ...REFUSED_CUDA_STARTUP,
      sdk('Downloading and registering EP: CUDAExecutionProvider'),
      sdk("CUDA EP: installing bundle 'cuda-ep-win-x64-ort-1.31.0-genai-0.19.0-20261104-010352'"),
    ]);
    expect(issues.get('cuda')).toMatchObject({ httpStatus: 403, attemptsExhausted: false });
  });

  it('records a WebGPU refusal under WebGPU, not under the previous provider', () => {
    const issues = parseProviderInstallIssues([
      sdk('Downloading and registering EP: CUDAExecutionProvider'),
      sdk("WebGPU EP: installing bundle 'webgpu-ep-0.2.1-win-x64'"),
      sdk(`HTTP download failed for ${HOST}/webgpu_ep_0.2.1_win-x64.zip?sig=x: HTTP status 404`),
    ]);
    expect([...issues.keys()]).toEqual(['webgpu']);
    expect(issues.get('webgpu')).toMatchObject({
      provider: 'WebGpuExecutionProvider',
      httpStatus: 404,
      artifact: 'webgpu_ep_0.2.1_win-x64.zip',
    });
  });

  it('drops an attempt that left no explaining line', () => {
    expect(parseProviderInstallIssues([
      sdk('Downloading and registering EP: CUDAExecutionProvider'),
      sdk('CUDA EP: ORT registration failed'),
    ]).size).toBe(0);
  });
});

describe('describeProviderInstallIssue', () => {
  it('names the refused artifact and the restart requirement', () => {
    expect(describeProviderInstallIssue({
      provider: 'CUDAExecutionProvider',
      httpStatus: 403,
      artifact: 'cuda-ep-bins-win-x64-20261104-010352.zip',
      attemptsExhausted: true,
    })).toBe(
      'CUDAExecutionProvider download failed with HTTP 403 for cuda-ep-bins-win-x64-20261104-010352.zip. '
      + 'Foundry stopped retrying CUDAExecutionProvider for this session; restart Flint once the download is reachable to try again.',
    );
  });

  it('reports exhaustion alone when no download line was kept', () => {
    expect(describeProviderInstallIssue({
      provider: 'CUDAExecutionProvider',
      httpStatus: null,
      artifact: null,
      attemptsExhausted: true,
    })).toBe('Foundry stopped retrying CUDAExecutionProvider for this session; restart Flint to try again.');
  });
});

describe('providerInstallIssueSummary', () => {
  it('explains only providers the refreshed list still shows unregistered', () => {
    expect(providerInstallIssueSummary(REFUSED_CUDA_STARTUP, PROVIDERS_AFTER)).toEqual({
      message:
        'CUDAExecutionProvider download failed with HTTP 403 for cuda-ep-bins-win-x64-20261104-010352.zip. '
        + 'Foundry stopped retrying CUDAExecutionProvider for this session; restart Flint once the download is reachable to try again.',
      restartRequired: true,
    });
  });

  it('says nothing when the failing provider has since registered', () => {
    expect(providerInstallIssueSummary(REFUSED_CUDA_STARTUP, [
      { name: 'CUDAExecutionProvider', isRegistered: true },
    ])).toEqual({ message: '', restartRequired: false });
  });

  it('says nothing without log lines', () => {
    expect(providerInstallIssueSummary([], PROVIDERS_AFTER)).toEqual({ message: '', restartRequired: false });
  });
});
