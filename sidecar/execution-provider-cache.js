// On-disk cache for a downloadable Foundry execution provider.
//
// Foundry 1.2.4 and 2.0.1 both keep a downloaded provider under
// ~/.${appName}/ep/<slug>-ep. CUDAExecutionProvider is cuda-ep;
// WebGpuExecutionProvider is webgpu-ep. A provider that failed to register
// often still has that directory, and the next registration loads the same
// files again. Removing the directory is what makes the following download a
// new copy. CPU has no such directory.
//
// 1.2.4 returns { failedEps } for a partial failure. 2.0.1 throws, and a
// successful return always has failedEps: [] with registeredEps equal to the
// names that were requested. A call with no names registers one preferred
// provider. A provider is one cache slug. Recheck remembers every slug that
// was not registered at the start, and a later discoverEps is the only proof
// that slug is registered. Deleting the directory, or Foundry omitting the
// provider after that delete, is not success. Each native call names one
// provider, because 2.0.1 fails the whole call when one provider fails.
//
// Core 2.4.x manages its own cache: `<slug>-ep/bundles/<bundle>/bin` plus an
// `active` marker. Before activation it hash-verifies each bundle, and it
// reinstalls a bundle that fails verification. Deleting such a cache gains
// nothing when the download host works. When the download is refused, the
// delete destroys the only verified copy, so a runtime-managed cache is kept.

import fs from 'node:fs';
import path from 'node:path';

/**
 * Directory name Foundry uses for one provider, or null when this name must
 * not be mapped onto a cache folder.
 * @param {unknown} epName
 * @returns {string|null}
 */
export function providerCacheSlug (epName) {
  const raw = String(epName || '').trim();
  const prefix = raw.replace(/ExecutionProvider$/i, '');
  if (!prefix || prefix === raw || !/^[A-Za-z0-9]+$/.test(prefix)) return null;
  const slug = `${prefix.toLowerCase()}-ep`;
  if (!knownProviderCacheSlugs().has(slug)) return null;
  return slug;
}

function knownProviderCacheSlugs () {
  return new Set(KNOWN_PROVIDERS.map((name) => {
    const prefix = name.replace(/ExecutionProvider$/i, '').toLowerCase();
    return `${prefix}-ep`;
  }));
}

/**
 * Absolute cache directory for one provider, or null when the name is not a
 * single folder inside epRoot.
 * @param {string} epRoot
 * @param {unknown} epName
 * @returns {string|null}
 */
export function providerCacheDirectory (epRoot, epName) {
  const slug = providerCacheSlug(epName);
  if (!slug) return null;
  const root = path.resolve(epRoot);
  const dir = path.resolve(root, slug);
  const rel = path.relative(root, dir);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  if (rel !== slug) return null;
  return dir;
}

/** True when Windows still has the cache file loaded. */
function isFileBusy (error) {
  const code = error?.code;
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES';
}

/** Prefix of a tree that was renamed out of the way before being deleted. */
function removalPrefix (dir) {
  return `${path.basename(dir)}.removing-`;
}

/** Best-effort delete of trees left behind by an interrupted removal. */
async function sweepAbandonedRemovals (dir) {
  const parent = path.dirname(dir);
  const prefix = removalPrefix(dir);
  let entries = [];
  try {
    entries = await fs.promises.readdir(parent);
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.startsWith(prefix)) continue;
    try {
      await fs.promises.rm(path.join(parent, entry), { recursive: true, force: true });
    } catch {
      // A file in the abandoned tree is still loaded. Try again next time.
    }
  }
}

/**
 * True when the cache directory uses the runtime-managed bundle layout
 * (`bundles/` or the `active` marker), which the core verifies itself.
 * @param {string} dir
 */
export function isRuntimeManagedProviderCache (dir) {
  return fs.existsSync(path.join(dir, 'bundles')) || fs.existsSync(path.join(dir, 'active'));
}

/**
 * Delete one provider cache.
 * Returns true when the directory was removed, false when it was already
 * gone, 'busy' when Windows still has a file in it loaded, and 'managed' when
 * the runtime owns verification of this cache, which is then left in place.
 * A loaded DLL cannot be replaced in this process, so the caller must leave
 * that provider out of the registration batch.
 *
 * The tree is renamed aside before it is deleted. A recursive delete unlinks
 * one entry at a time, so a loaded DLL would otherwise refuse after its
 * siblings are already gone, and the provider would be reported as left in
 * place while half of it was missing. A rename moves the whole directory or
 * nothing, so a refused rename is the only busy case. A tree left behind by
 * an interrupted delete is swept on the next call.
 * @param {string} epRoot
 * @param {unknown} epName
 * @returns {Promise<true|false|'busy'|'managed'>}
 */
export async function removeProviderCache (epRoot, epName) {
  const dir = providerCacheDirectory(epRoot, epName);
  if (!dir) return false;
  await sweepAbandonedRemovals(dir);
  if (!fs.existsSync(dir)) return false;
  if (isRuntimeManagedProviderCache(dir)) return 'managed';
  const aside = `${dir}.removing-${process.pid.toString(36)}-${Date.now().toString(36)}`;
  try {
    await fs.promises.rename(dir, aside);
  } catch (error) {
    if (isFileBusy(error)) return 'busy';
    throw error;
  }
  try {
    await fs.promises.rm(aside, { recursive: true, force: true });
  } catch (error) {
    if (!isFileBusy(error)) throw error;
    // The cache is out of the way, so the next download writes a new copy.
    // The renamed tree is swept on a later call.
  }
  return true;
}

// Foundry 1.2.4 and 2.0.1 download only cuda-ep and webgpu-ep into epRoot;
// neither core names another cache folder. The other providers come from the
// Windows ML catalog or the runtime itself, so their slug finds no folder,
// removal is a no-op, and Recheck only asks Foundry to register them again.
const KNOWN_PROVIDERS = [
  'CUDAExecutionProvider',
  'WebGpuExecutionProvider',
  'QNNExecutionProvider',
  'OpenVINOExecutionProvider',
  'DmlExecutionProvider',
  'NvTensorRTRTXExecutionProvider',
];

/**
 * Execution-provider names mentioned in a 1.2.4 status string or a 2.0.1 throw.
 * @param {unknown} text
 * @returns {string[]}
 */
export function providerNamesInText (text) {
  return [...new Set(String(text || '').match(/[A-Za-z0-9]+ExecutionProvider/g) ?? [])];
}

/**
 * Cache slugs the latest discover marks registered.
 * @param {Array<{ name?: string, isRegistered?: boolean }>|null|undefined} discovered
 * @returns {Set<string>}
 */
function registeredCacheSlugs (discovered) {
  const slugs = new Set();
  for (const ep of discovered ?? []) {
    if (!ep?.isRegistered || !ep.name) continue;
    const slug = providerCacheSlug(ep.name);
    if (slug) slugs.add(slug);
  }
  return slugs;
}

/**
 * Known provider caches on disk that discover does not currently mark registered.
 * A broken CUDA install is sometimes absent from discoverEps entirely.
 * @param {string|undefined|null} epRoot
 * @param {Array<{ name?: string, isRegistered?: boolean }>|null|undefined} discovered
 * @returns {string[]}
 */
export function providersWithUnregisteredCache (epRoot, discovered) {
  const registered = registeredCacheSlugs(discovered);
  if (!epRoot || !fs.existsSync(epRoot)) return [];
  let entries = [];
  try {
    entries = fs.readdirSync(epRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = KNOWN_PROVIDERS.find((name) => providerCacheSlug(name) === entry.name);
    if (match && !registered.has(entry.name)) names.push(match);
  }
  return names;
}

/**
 * @param {Array<{ name?: string, isRegistered?: boolean }>|null|undefined} discovered
 * @param {string|undefined|null} epRoot
 * @param {string[]} [extraNames]
 * @returns {string[]}
 */
function brokenProviderNames (discovered, epRoot, extraNames = []) {
  const registered = registeredCacheSlugs(discovered);
  const bySlug = new Map();
  const add = (name) => {
    const slug = providerCacheSlug(name);
    if (!slug || registered.has(slug) || bySlug.has(slug)) return;
    bySlug.set(slug, name);
  };
  for (const ep of discovered ?? []) {
    if (ep && ep.isRegistered === false && ep.name) add(ep.name);
  }
  for (const name of providersWithUnregisteredCache(epRoot, discovered)) add(name);
  for (const name of extraNames) add(name);
  return [...bySlug.values()];
}

/**
 * Candidate names whose cache slug the latest discover does not show as
 * registered. The first spelling wins, so two names for one directory stay
 * one provider. Names discover no longer lists stay in the result.
 * @param {string[]} candidates
 * @param {Array<{ name?: string, isRegistered?: boolean }>|null|undefined} discovered
 * @returns {string[]}
 */
function stillUnregistered (candidates, discovered) {
  const registered = registeredCacheSlugs(discovered);
  const bySlug = new Map();
  for (const name of candidates) {
    const slug = providerCacheSlug(name);
    if (!slug || registered.has(slug) || bySlug.has(slug)) continue;
    bySlug.set(slug, name);
  }
  return [...bySlug.values()];
}

function isCudaProviderName (name) {
  const normalized = String(name || '').toLowerCase();
  return normalized.includes('cuda') && !normalized.includes('tensor');
}

async function cudaPreparationFailure (deps, discovered, extraNames = []) {
  const cudaNames = [];
  const seen = new Set();
  for (const name of [
    ...(discovered ?? []).map((provider) => provider?.name),
    ...extraNames,
  ]) {
    if (!isCudaProviderName(name) || seen.has(name)) continue;
    seen.add(name);
    cudaNames.push(name);
  }
  if (cudaNames.length === 0 || typeof deps.prepareCudaRuntime !== 'function') {
    return { reason: null, names: cudaNames };
  }
  try {
    const prepared = await deps.prepareCudaRuntime();
    if (prepared && prepared.ok === false) {
      return {
        reason: prepared.reason || 'CUDA runtime directory is unavailable',
        names: cudaNames,
      };
    }
    return { reason: null, names: cudaNames };
  } catch (error) {
    return { reason: error?.message || String(error), names: cudaNames };
  }
}

function applyCudaPreparationFailure (result, preparation) {
  if (!preparation?.reason) return result;
  const cudaNames = preparation.names.length ? preparation.names : ['CUDAExecutionProvider'];
  const blocked = new Set(cudaNames.map((name) => name.toLowerCase()));
  const failedEps = [...new Set([...(result.failedEps || []), ...cudaNames])];
  return {
    ...result,
    success: false,
    failedEps,
    registeredEps: (result.registeredEps || []).filter((name) => !blocked.has(String(name).toLowerCase())),
    status: cudaNames.map((name) => `${name} (${preparation.reason})`).join('; '),
  };
}

/**
 * @param {{
 *   downloadAndRegister: (names: string[], onProgress?: (name: string, pct: number) => void) => Promise<{ success?: boolean, failedEps?: string[], status?: string }|null|undefined>,
 *   onProgress?: (name: string, pct: number) => void,
 * }} deps
 * @param {string[]} names
 */
async function registerProviders (deps, names) {
  if (!names.length) return { success: true, failedEps: [], status: '' };
  try {
    const result = await deps.downloadAndRegister(names, deps.onProgress);
    return result ?? { success: false, failedEps: [...names], status: '' };
  } catch (error) {
    const status = error?.message || String(error);
    return { success: false, failedEps: [...names], status };
  }
}

/**
 * Replace providers that are not registered. A provider discover marks
 * registered is left alone, including when a status string mentions it as
 * available. Status text is not a list of providers to delete.
 *
 * Each provider is registered by itself. Foundry 2.0.1 fails the whole call
 * when one name fails, so a locked or broken provider must not share a call
 * with the others. A cache Windows will not delete stays out of that call.
 *
 * The SDK result is not proof. The names that were broken, attempted, or
 * busy stay failed until a later discoverEps shows that cache slug
 * registered. Nothing is sent to Foundry when discover and the cache agree
 * that every provider is ready. Registration always names the provider; the
 * no-name call registers one preferred provider on 2.0.1.
 *
 * @param {{
 *   discover: () => Array<{ name?: string, isRegistered?: boolean }>|null|undefined,
 *   downloadAndRegister: (names: string[], onProgress?: (name: string, pct: number) => void) => Promise<{ success?: boolean, failedEps?: string[], status?: string }|null|undefined>,
 *   removeCache: (name: string) => true|false|'busy'|'managed'|Promise<true|false|'busy'|'managed'>,
 *   onProgress?: (name: string, pct: number) => void,
 *   epRoot?: string|null,
 *   prepareCudaRuntime?: () => Promise<{ ok?: boolean, reason?: string } | null | undefined>,
 * }} deps
 */
export async function rebuildBrokenExecutionProviders (deps) {
  const removed = [];
  const attempted = [];
  const busy = [];
  const kept = [];
  const registeredNames = (discovered) => (discovered ?? [])
    .filter((ep) => ep?.isRegistered && ep.name)
    .map((ep) => ep.name);
  const classify = async (name) => {
    let outcome;
    try {
      outcome = await deps.removeCache(name);
    } catch (error) {
      if (!isFileBusy(error)) throw error;
      outcome = 'busy';
    }
    if (outcome === 'busy') {
      if (!busy.includes(name)) busy.push(name);
      return 'busy';
    }
    if (outcome === 'managed') {
      // Registration still runs: the runtime re-verifies this cache itself.
      if (!kept.includes(name)) kept.push(name);
      return 'kept';
    }
    if (outcome) {
      if (!removed.includes(name)) removed.push(name);
      return 'removed';
    }
    return 'missing';
  };
  const rememberAttempt = (names) => {
    for (const name of names) {
      if (name && !attempted.includes(name)) attempted.push(name);
    }
  };
  let sdkResult = { success: true, failedEps: [], status: '' };
  const initial = deps.discover() ?? [];
  // A cuda-ep directory can be the only evidence of CUDA. Discovery sometimes
  // omits that provider entirely, and repairing the cache is still a CUDA
  // registration: prepare the runtime before touching the directory.
  const broken = brokenProviderNames(initial, deps.epRoot);
  const preparation = await cudaPreparationFailure(deps, initial, broken);
  const registerEach = async (names) => {
    for (const name of names) {
      if (busy.includes(name)) continue;
      // DLL-directory setup is a prerequisite, not a cache rebuild. Removing
      // the CUDA cache here would discard the only copy when the download is
      // unnecessary or still unreachable.
      if (preparation.reason && isCudaProviderName(name)) {
        rememberAttempt([name]);
        continue;
      }
      const outcome = await classify(name);
      if (outcome === 'busy') continue;
      const result = await registerProviders(deps, [name]);
      rememberAttempt([name]);
      if (result?.success === false || sdkResult.success !== false) sdkResult = result;
    }
  };

  if (broken.length === 0) {
    return {
      removed,
      attempted,
      busy,
      kept,
      result: applyCudaPreparationFailure({
        success: true,
        failedEps: [],
        registeredEps: registeredNames(initial),
        status: 'No broken providers',
      }, preparation),
    };
  }

  await registerEach(broken);
  const retryNames = stillUnregistered([...broken, ...attempted], deps.discover() ?? [])
    .filter((name) => !busy.includes(name));
  await registerEach(retryNames);

  const final = deps.discover() ?? [];
  const stillBroken = stillUnregistered(
    [...broken, ...attempted, ...busy, ...brokenProviderNames(final, deps.epRoot)],
    final,
  );
  return {
    removed,
    attempted,
    busy,
    kept,
    result: applyCudaPreparationFailure({
      success: stillBroken.length === 0,
      failedEps: stillBroken,
      registeredEps: registeredNames(final),
      status: stillBroken.length
        ? (sdkResult?.status || 'Provider still not registered')
        : 'Providers rebuilt',
    }, preparation),
  };
}
