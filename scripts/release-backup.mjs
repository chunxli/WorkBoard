import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { assertSafePath } from "./autostart.mjs";
import { resolveNextDistDir } from "./next-output.mjs";

const RETRYABLE_FS_CODES = new Set(["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"]);
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Resolves the sibling backup directory name for a Next.js distDir (e.g. `.next-backup`).
 * Matches the project `.gitignore` rule for generated `.next-<name>` directories.
 * @param {string} distName
 */
export function resolveNextBackupDir(distName = ".next") {
  const validated = resolveNextDistDir(distName);
  return `${validated}-backup`;
}

/**
 * Checks whether `dirPath` is an unredirected directory containing a non-empty, regular `BUILD_ID`.
 * @param {string} dirPath
 */
export function hasPreparedRelease(dirPath) {
  assertSafePath(dirPath);
  let dirStat;
  try {
    dirStat = lstatSync(dirPath);
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return false;
  const buildIdPath = path.join(dirPath, "BUILD_ID");
  assertSafePath(buildIdPath);
  let buildIdStat;
  try {
    buildIdStat = lstatSync(buildIdPath);
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
  return buildIdStat.isFile() && !buildIdStat.isSymbolicLink() && buildIdStat.size > 0;
}

/**
 * @param {string} from
 * @param {string} to
 * @param {(ms: number) => Promise<void>} sleep
 */
async function renameWithRetry(from, to, sleep, attempts = 6) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (!error || !RETRYABLE_FS_CODES.has(error.code) || attempt >= attempts) throw error;
      await sleep(100 * attempt);
    }
  }
}

/**
 * @param {string} target
 * @param {(ms: number) => Promise<void>} sleep
 */
async function rmWithRetry(target, sleep, attempts = 6) {
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!error || !RETRYABLE_FS_CODES.has(error.code) || attempt >= attempts) throw error;
      await sleep(100 * attempt);
    }
  }
}

/**
 * Best-effort sweep of temporary `.next-broken-<8hex>` directories left by interrupted swaps.
 * @param {string} root
 * @param {string} distName
 * @param {{ sleep?: (ms: number) => Promise<void> }} [options]
 */
export async function cleanupBrokenReleaseDirs(root, distName = ".next", options = {}) {
  const validated = resolveNextDistDir(distName);
  const prefix = `${validated}-broken-`;
  const sleep = options.sleep ?? defaultSleep;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.name.startsWith(prefix)) continue;
    const suffix = entry.name.slice(prefix.length);
    if (!/^[a-f0-9]{8}$/i.test(suffix)) continue;
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(root, entry.name);
    try {
      assertSafePath(fullPath);
      await rmWithRetry(fullPath, sleep);
    } catch {
      // Best-effort cleanup of stale broken release directories.
    }
  }
}

/**
 * Preserves the current prepared Release into `<distDir>-backup` before running `next build`.
 * If `<distDir>` is already broken (missing `BUILD_ID`) while `<distDir>-backup` holds a valid
 * Release from an earlier interrupted build, the good backup is preserved untouched.
 * @param {string} root
 * @param {string} [distName]
 * @param {{ sleep?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<boolean>} True if a valid backup exists on disk for rollback/recovery.
 */
export async function preservePreparedReleaseForBuild(root, distName = ".next", options = {}) {
  const validated = resolveNextDistDir(distName);
  const backupName = resolveNextBackupDir(validated);
  const distPath = path.join(root, validated);
  const backupPath = path.join(root, backupName);
  const sleep = options.sleep ?? defaultSleep;

  assertSafePath(distPath);
  assertSafePath(backupPath);
  await cleanupBrokenReleaseDirs(root, validated, { sleep });

  if (hasPreparedRelease(distPath)) {
    if (existsSync(backupPath)) {
      assertSafePath(backupPath);
      await rmWithRetry(backupPath, sleep);
    }
    await renameWithRetry(distPath, backupPath, sleep);
    return true;
  }

  if (hasPreparedRelease(backupPath)) {
    if (existsSync(distPath)) {
      assertSafePath(distPath);
      const brokenPath = path.join(root, `${validated}-broken-${randomUUID().slice(0, 8)}`);
      await renameWithRetry(distPath, brokenPath, sleep);
      await rmWithRetry(brokenPath, sleep).catch(() => {});
    }
    return true;
  }

  if (existsSync(backupPath)) {
    assertSafePath(backupPath);
    await rmWithRetry(backupPath, sleep).catch(() => {});
  }
  return false;
}

/**
 * Atomically restores `<distDir>-backup` into `<distDir>` when a build or startup fails
 * (or after a power-loss / OS reboot interrupted a previous build mid-way).
 * @param {string} root
 * @param {string} [distName]
 * @param {{ output?: { log?: (msg: string) => void; error?: (msg: string) => void }; sleep?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<boolean>} True if a valid backup was restored into `<distDir>`.
 */
export async function restorePreparedReleaseFromBackup(root, distName = ".next", options = {}) {
  const validated = resolveNextDistDir(distName);
  const backupName = resolveNextBackupDir(validated);
  const distPath = path.join(root, validated);
  const backupPath = path.join(root, backupName);
  const sleep = options.sleep ?? defaultSleep;

  assertSafePath(backupPath);
  if (!hasPreparedRelease(backupPath)) return false;

  assertSafePath(distPath);
  let brokenPath = null;
  if (existsSync(distPath)) {
    brokenPath = path.join(root, `${validated}-broken-${randomUUID().slice(0, 8)}`);
    await renameWithRetry(distPath, brokenPath, sleep);
  }
  await renameWithRetry(backupPath, distPath, sleep);
  if (brokenPath) {
    await rmWithRetry(brokenPath, sleep).catch((error) => {
      options.output?.error?.(
        `[Work Board] Warning: could not remove interrupted build directory ${path.basename(brokenPath)} (${error?.code ?? error?.message ?? "cleanup failed"}).`,
      );
    });
  }
  await cleanupBrokenReleaseDirs(root, validated, { sleep });
  options.output?.log?.(`[Work Board] Restored previous prepared Release from ${backupName}.`);
  return true;
}

/**
 * Restores `<distDir>-backup` into `<distDir>` only when `<distDir>` does not currently hold a
 * valid prepared Release (used on login / `--skip-build` startup after an interrupted build).
 * @param {string} root
 * @param {string} [distName]
 * @param {{ output?: { log?: (msg: string) => void; error?: (msg: string) => void }; sleep?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<boolean>}
 */
export async function restorePreparedReleaseIfMissing(root, distName = ".next", options = {}) {
  const validated = resolveNextDistDir(distName);
  const distPath = path.join(root, validated);
  if (hasPreparedRelease(distPath)) return false;
  return restorePreparedReleaseFromBackup(root, validated, options);
}

/**
 * Removes `<distDir>-backup` and stale `<distDir>-broken-*` directories after a Release is
 * verified healthy. Errors are logged as warnings so a healthy running server is never failed.
 * @param {string} root
 * @param {string} [distName]
 * @param {{ output?: { error?: (msg: string) => void }; sleep?: (ms: number) => Promise<void> }} [options]
 */
export async function discardPreparedReleaseBackup(root, distName = ".next", options = {}) {
  const validated = resolveNextDistDir(distName);
  const backupName = resolveNextBackupDir(validated);
  const backupPath = path.join(root, backupName);
  const sleep = options.sleep ?? defaultSleep;
  try {
    if (existsSync(backupPath)) {
      assertSafePath(backupPath);
      await rmWithRetry(backupPath, sleep);
    }
  } catch (error) {
    options.output?.error?.(
      `[Work Board] Warning: could not remove previous Release backup ${backupName} (${error?.code ?? error?.message ?? "cleanup failed"}).`,
    );
  }
  await cleanupBrokenReleaseDirs(root, validated, { sleep });
}
