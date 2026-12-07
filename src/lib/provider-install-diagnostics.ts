/**
 * Explains why a downloadable execution provider is still unregistered, from the
 * Foundry core's own log lines.
 *
 * The SDK result for a failed provider says only that registration failed. The
 * cause reaches Flint as core stderr, which the transport stores in the Diagnostic
 * Log (`source: 'sdk'`, level prefix stripped). For example:
 *
 *   Downloading and registering EP: CUDAExecutionProvider
 *   CUDA EP: installing bundle 'cuda-ep-win-x64-…'
 *   HTTP download failed for https://…/cuda-ep-bins-win-x64-….zip: HTTP status 403
 *   CUDA EP: max install attempts reached
 *
 * A refused download cannot be fixed by deleting the cache. Once the core reports
 * that it reached its install-attempt limit, no further attempt runs in this
 * runtime process, so only a restart can try again.
 */

export interface ProviderInstallLogEntry {
  message?: string | null;
  source?: string | null;
}

export interface ProviderInstallRow {
  name?: string | null;
  isRegistered?: boolean;
}

export interface ProviderInstallIssue {
  provider: string;
  /** HTTP status of the most recent failed download for this provider. */
  httpStatus: number | null;
  /** File name of the artifact whose download failed. */
  artifact: string | null;
  /** The core stopped attempting this install for the life of the runtime process. */
  attemptsExhausted: boolean;
}

/** Core log prefixes such as `CUDA EP:` name the provider they belong to. */
const PREFIX_PROVIDERS: Record<string, string> = {
  cuda: 'CUDAExecutionProvider',
  webgpu: 'WebGpuExecutionProvider',
};

const ATTEMPT_LINE = /^Downloading and registering EP:\s*([A-Za-z0-9.]+)/;
const PREFIX_LINE = /^([A-Za-z0-9]+) EP:\s*(.*)$/;
const HTTP_FAILURE_LINE = /^HTTP download failed for (\S+?):?\s+HTTP status (\d{3})\b/;
const REGISTERED_LINE = /^EP registration: '([^']+)' registered successfully/;

/** One provider, ignoring ExecutionProvider spelling differences. */
export function providerInstallKey(name: string): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/executionprovider$/i, '')
    .replace(/^foundry\./, '')
    .replace(/[^a-z0-9]/g, '');
}

function artifactName(url: string): string {
  const withoutQuery = url.split(/[?#]/)[0];
  const parts = withoutQuery.split('/').filter(Boolean);
  return parts[parts.length - 1] || withoutQuery;
}

/**
 * The latest install outcome per provider, read in log order. A failed download
 * stays attached until that provider registers. The exhausted flag describes only
 * the provider's most recent attempt.
 */
export function parseProviderInstallIssues(
  logs: readonly ProviderInstallLogEntry[],
): Map<string, ProviderInstallIssue> {
  const issues = new Map<string, ProviderInstallIssue>();
  let current: string | null = null;
  const issueFor = (provider: string): ProviderInstallIssue => {
    const key = providerInstallKey(provider);
    let issue = issues.get(key);
    if (!issue) {
      issue = { provider, httpStatus: null, artifact: null, attemptsExhausted: false };
      issues.set(key, issue);
    }
    return issue;
  };

  // The HTTP line does not name its provider. The core follows it with
  // `<X> EP: download failed for artifact`, which does; the info lines that would
  // otherwise identify the provider are absent at warning log level.
  let pendingHttp: { status: number; artifact: string; fallback: string | null } | null = null;
  const settleHttp = (provider: string | null) => {
    const target = provider ?? pendingHttp?.fallback ?? null;
    if (pendingHttp && target) {
      const issue = issueFor(target);
      issue.httpStatus = pendingHttp.status;
      issue.artifact = pendingHttp.artifact;
    }
    pendingHttp = null;
  };

  for (const entry of logs) {
    if (entry?.source !== 'sdk') continue;
    const message = String(entry.message ?? '').trim();
    if (!message) continue;

    const http = HTTP_FAILURE_LINE.exec(message);
    if (http) {
      settleHttp(null);
      pendingHttp = { status: Number(http[2]), artifact: artifactName(http[1]), fallback: current };
      continue;
    }

    const prefixed = PREFIX_LINE.exec(message);
    const prefixedProvider = prefixed ? PREFIX_PROVIDERS[prefixed[1].toLowerCase()] : undefined;
    settleHttp(
      prefixedProvider && /^download failed for artifact/i.test(prefixed?.[2] ?? '')
        ? prefixedProvider
        : null,
    );

    const attempt = ATTEMPT_LINE.exec(message);
    if (attempt) {
      current = attempt[1];
      issueFor(current).attemptsExhausted = false;
      continue;
    }

    const registered = REGISTERED_LINE.exec(message);
    if (registered) {
      issues.delete(providerInstallKey(registered[1]));
      continue;
    }

    if (prefixed && prefixedProvider) {
      current = prefixedProvider;
      const detail = prefixed[2];
      if (/^max install attempts reached/i.test(detail)) {
        issueFor(prefixedProvider).attemptsExhausted = true;
      } else if (/^ready\b/i.test(detail)) {
        issues.delete(providerInstallKey(prefixedProvider));
      }
    }
  }
  settleHttp(null);

  for (const [key, issue] of issues) {
    if (issue.httpStatus === null && !issue.attemptsExhausted) issues.delete(key);
  }
  return issues;
}

/** One sentence per provider; empty when nothing explains a failure. */
export function describeProviderInstallIssue(issue: ProviderInstallIssue): string {
  const parts: string[] = [];
  if (issue.httpStatus !== null) {
    const target = issue.artifact ? ` for ${issue.artifact}` : '';
    parts.push(`${issue.provider} download failed with HTTP ${issue.httpStatus}${target}.`);
  }
  if (issue.attemptsExhausted) {
    const when = issue.httpStatus !== null ? ' once the download is reachable' : '';
    parts.push(
      `Foundry stopped retrying ${issue.provider} for this session; restart Flint${when} to try again.`,
    );
  }
  return parts.join(' ');
}

/** Append the explanation as its own sentence after an existing status. */
export function withProviderInstallIssue(status: string, issue: string): string {
  const base = String(status || '').trim();
  const detail = String(issue || '').trim();
  if (!detail) return base;
  if (!base) return detail;
  return `${base}${/[.!?]$/.test(base) ? '' : '.'} ${detail}`;
}

/**
 * Explanation for every provider the refreshed list still shows unregistered.
 * Providers that registered, or that left no explaining log line, add nothing.
 */
export function providerInstallIssueSummary(
  logs: readonly ProviderInstallLogEntry[],
  providers: readonly ProviderInstallRow[],
): { message: string; restartRequired: boolean } {
  const unregistered = new Set(
    providers
      .filter((provider) => provider.name && provider.isRegistered !== true)
      .map((provider) => providerInstallKey(String(provider.name))),
  );
  const relevant = [...parseProviderInstallIssues(logs).entries()]
    .filter(([key]) => unregistered.has(key))
    .map(([, issue]) => issue);
  return {
    message: relevant.map(describeProviderInstallIssue).filter(Boolean).join(' '),
    restartRequired: relevant.some((issue) => issue.attemptsExhausted),
  };
}
