import { copyFile, lstat, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  isPotentialCopilotLockHolderName,
  readLiveProcessIdentity,
  type LiveProcessIdentity,
} from "@/lib/copilot-process";
import { boundNativeSessionHome } from "@/lib/native-session-bindings";

const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const repairQueues = new Map<string, Promise<SessionRepairResult>>();

interface LegacyPermissionData {
  previousMode?: unknown;
  mode?: unknown;
  previousAllowAllPermissions?: unknown;
  allowAllPermissions?: unknown;
  previousAllowAllPermissionMode?: unknown;
  allowAllPermissionMode?: unknown;
  [key: string]: unknown;
}

interface SessionEventLike {
  type?: unknown;
  data?: LegacyPermissionData;
  [key: string]: unknown;
}

export interface SessionRepairResult {
  repairedEvents: number;
  backupPath: string | null;
  eventCount: number;
}

export class CopilotSessionInUseError extends Error {
  readonly pid: number;

  constructor(pid: number) {
    super(`Copilot session is still active in process ${pid}. Close that terminal and retry.`);
    this.name = "CopilotSessionInUseError";
    this.pid = pid;
  }
}

function getCopilotHome(baseDirectory?: string): string {
  return path.resolve(
    /* turbopackIgnore: true */ baseDirectory ?? process.env.COPILOT_HOME ?? path.join(os.homedir(), ".copilot")
  );
}

function getSessionPaths(sessionId: string, baseDirectory?: string) {
  if (!SESSION_ID_PATTERN.test(sessionId)) throw new Error("Invalid Copilot session ID");
  const directory = path.join(/* turbopackIgnore: true */ getCopilotHome(baseDirectory ?? boundNativeSessionHome(sessionId)), "session-state", sessionId);
  return { directory, eventsPath: path.join(directory, "events.jsonl") };
}

export function getCopilotSessionEventsPath(sessionId: string, baseDirectory?: string): string {
  return getSessionPaths(sessionId, baseDirectory).eventsPath;
}

async function statCopilotSessionEvents(
  sessionId: string,
  baseDirectory?: string
) {
  const { eventsPath } = getSessionPaths(sessionId, baseDirectory);
  try {
    return await stat(/* turbopackIgnore: true */ eventsPath);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return null;
    throw error;
  }
}

export async function copilotSessionExists(sessionId: string, baseDirectory?: string): Promise<boolean> {
  return (await statCopilotSessionEvents(sessionId, baseDirectory))?.isFile() ?? false;
}

export async function copilotSessionHasHistory(sessionId: string, baseDirectory?: string): Promise<boolean> {
  const events = await statCopilotSessionEvents(sessionId, baseDirectory);
  return events !== null && events.isFile() && events.size > 0;
}

function legacyModeValue(value: unknown, field: string): boolean {
  if (value === "allow-all") return true;
  if (value === "manual") return false;
  throw new Error(`Cannot repair legacy Copilot permission mode ${field}=${JSON.stringify(value)}`);
}

export function upgradeLegacyPermissionEvent(event: unknown): {
  event: unknown;
  changed: boolean;
} {
  if (!event || typeof event !== "object") return { event, changed: false };
  const candidate = event as SessionEventLike;
  if (candidate.type !== "session.permissions_changed" || !candidate.data) {
    return { event, changed: false };
  }

  const data = candidate.data;
  const missingPrevious = typeof data.previousAllowAllPermissions !== "boolean";
  const missingCurrent = typeof data.allowAllPermissions !== "boolean";
  if (!missingPrevious && !missingCurrent) return { event, changed: false };

  const previousAllowAllPermissions = missingPrevious
    ? legacyModeValue(data.previousMode, "previousMode")
    : data.previousAllowAllPermissions as boolean;
  const allowAllPermissions = missingCurrent
    ? legacyModeValue(data.mode, "mode")
    : data.allowAllPermissions as boolean;
  const upgradedData: LegacyPermissionData = {
    ...data,
    previousAllowAllPermissions,
    allowAllPermissions,
    previousAllowAllPermissionMode:
      data.previousAllowAllPermissionMode ?? (previousAllowAllPermissions ? "on" : "off"),
    allowAllPermissionMode:
      data.allowAllPermissionMode ?? (allowAllPermissions ? "on" : "off"),
  };
  delete upgradedData.previousMode;
  delete upgradedData.mode;

  return {
    event: { ...candidate, data: upgradedData },
    changed: true,
  };
}

export function upgradeLegacySessionContent(content: string): {
  content: string;
  repairedEvents: number;
  events: unknown[];
} {
  const lines = content.split("\n");
  const events: unknown[] = [];
  let repairedEvents = 0;

  const upgradedLines = lines.map((originalLine, index) => {
    const hasCarriageReturn = originalLine.endsWith("\r");
    const line = hasCarriageReturn ? originalLine.slice(0, -1) : originalLine;
    if (!line) return originalLine;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(
        `Copilot session file contains invalid JSON at line ${index + 1}: ${
          error instanceof Error ? error.message : String(error)
        }`
      );
    }
    const upgraded = upgradeLegacyPermissionEvent(parsed);
    events.push(upgraded.event);
    if (!upgraded.changed) return originalLine;
    repairedEvents += 1;
    return `${JSON.stringify(upgraded.event)}${hasCarriageReturn ? "\r" : ""}`;
  });

  return { content: upgradedLines.join("\n"), repairedEvents, events };
}

type CachedSessionSnapshotEntry = {
  stamp: string;
  events: unknown[];
  incompleteTail: boolean;
  size: number;
  modifiedAt: Date;
};

const globalForSessionSnapshotCache = globalThis as unknown as {
  workboardSessionSnapshotCache?: Map<string, CachedSessionSnapshotEntry>;
  workboardSessionSnapshotCacheBytes?: number;
};

const SESSION_SNAPSHOT_CACHE_MAX = 32;
const SESSION_SNAPSHOT_CACHE_MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const SESSION_SNAPSHOT_CACHE_MAX_TOTAL_BYTES = 32 * 1024 * 1024;

function getSessionSnapshotCache(): Map<string, CachedSessionSnapshotEntry> {
  if (!globalForSessionSnapshotCache.workboardSessionSnapshotCache) {
    globalForSessionSnapshotCache.workboardSessionSnapshotCache = new Map();
    globalForSessionSnapshotCache.workboardSessionSnapshotCacheBytes = 0;
  }
  return globalForSessionSnapshotCache.workboardSessionSnapshotCache;
}

function getCachedBytes(): number {
  return globalForSessionSnapshotCache.workboardSessionSnapshotCacheBytes ?? 0;
}

function setCachedBytes(bytes: number): void {
  globalForSessionSnapshotCache.workboardSessionSnapshotCacheBytes = Math.max(0, bytes);
}

function deleteCachedSnapshot(cache: Map<string, CachedSessionSnapshotEntry>, key: string): void {
  const existing = cache.get(key);
  if (!existing) return;
  cache.delete(key);
  setCachedBytes(getCachedBytes() - existing.size);
}

export async function readCompatibleCopilotSessionEvents(
  sessionId: string,
  baseDirectory?: string
): Promise<unknown[]> {
  const snapshot = await readCopilotSessionSnapshot(sessionId, baseDirectory);
  return [...snapshot.events];
}

export async function readCopilotSessionSnapshot(
  sessionId: string,
  baseDirectory?: string
): Promise<{ events: unknown[]; incompleteTail: boolean; size: number; modifiedAt: Date }> {
  const { eventsPath } = getSessionPaths(sessionId, baseDirectory);
  const file = await stat(/* turbopackIgnore: true */ eventsPath);
  const stamp = `${file.ino}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`;
  const cache = getSessionSnapshotCache();
  const hit = cache.get(eventsPath);
  if (hit && hit.stamp === stamp) {
    return {
      events: [...hit.events],
      incompleteTail: hit.incompleteTail,
      size: hit.size,
      modifiedAt: hit.modifiedAt,
    };
  }
  const content = await readFile(/* turbopackIgnore: true */ eventsPath, "utf8");
  const byteSize = Buffer.byteLength(content, "utf8");
  const boundary = content.lastIndexOf("\n") + 1;
  const tail = content.slice(boundary);
  let incompleteTail = false;
  if (tail.trim()) {
    try {
      JSON.parse(tail);
    } catch {
      incompleteTail = true;
    }
  }
  const snapshotText = incompleteTail ? content.slice(0, boundary) : content;
  const parsed = upgradeLegacySessionContent(snapshotText).events;
  const entry: CachedSessionSnapshotEntry = {
    stamp,
    events: parsed,
    incompleteTail,
    size: byteSize,
    modifiedAt: file.mtime,
  };
  // Only cache complete snapshots within the per-entry and total byte budgets when size matches pre-read stat.
  if (
    !incompleteTail &&
    byteSize === file.size &&
    byteSize <= SESSION_SNAPSHOT_CACHE_MAX_ENTRY_BYTES
  ) {
    deleteCachedSnapshot(cache, eventsPath);
    while (
      cache.size >= SESSION_SNAPSHOT_CACHE_MAX ||
      (cache.size > 0 && getCachedBytes() + byteSize > SESSION_SNAPSHOT_CACHE_MAX_TOTAL_BYTES)
    ) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      deleteCachedSnapshot(cache, oldestKey);
    }
    if (getCachedBytes() + byteSize <= SESSION_SNAPSHOT_CACHE_MAX_TOTAL_BYTES) {
      cache.set(eventsPath, entry);
      setCachedBytes(getCachedBytes() + byteSize);
    }
  }
  return {
    events: [...entry.events],
    incompleteTail: entry.incompleteTail,
    size: entry.size,
    modifiedAt: entry.modifiedAt,
  };
}

const LIVE_PROCESS_IDENTITY_CACHE_TTL_MS = 10_000;
const LIVE_PROCESS_IDENTITY_CACHE_MAX = 128;
const LOCK_CLOCK_SKEW_MS = 5_000;

type CachedProcessIdentityEntry = {
  identity: LiveProcessIdentity | null;
  checkedAt: number;
};

const globalForProcessIdentityCache = globalThis as unknown as {
  workboardProcessIdentityCache?: Map<number, CachedProcessIdentityEntry>;
};

function getProcessIdentityCache(): Map<number, CachedProcessIdentityEntry> {
  if (!globalForProcessIdentityCache.workboardProcessIdentityCache) {
    globalForProcessIdentityCache.workboardProcessIdentityCache = new Map();
  }
  return globalForProcessIdentityCache.workboardProcessIdentityCache;
}

export function resetProcessIdentityCacheForTests(): void {
  globalForProcessIdentityCache.workboardProcessIdentityCache?.clear();
}

type ProcessLiveness = "alive" | "dead" | "eperm";

function probeProcessLiveness(pid: number): ProcessLiveness {
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : null;
    if (code === "ESRCH") return "dead";
    if (code === "EPERM") return "eperm";
    throw error;
  }
}

export function processIsAlive(pid: number): boolean {
  return probeProcessLiveness(pid) !== "dead";
}

function isLockFromPreviousBoot(lockMtimeMs: number): boolean {
  const uptimeSeconds = os.uptime();
  if (!Number.isFinite(uptimeSeconds) || uptimeSeconds <= 0) return false;
  const bootCutoffMs = Date.now() - uptimeSeconds * 1_000 - LOCK_CLOCK_SKEW_MS;
  return lockMtimeMs < bootCutoffMs;
}

async function getCachedLiveProcessIdentity(
  pid: number,
  lockMtimeMs: number,
): Promise<LiveProcessIdentity | null> {
  const now = Date.now();
  const cache = getProcessIdentityCache();
  const hit = cache.get(pid);
  // Bypass cache if the lock file was written or updated near/after our last check.
  if (
    hit &&
    now - hit.checkedAt < LIVE_PROCESS_IDENTITY_CACHE_TTL_MS &&
    lockMtimeMs <= hit.checkedAt - 1_000
  ) {
    return hit.identity;
  }
  const identity = typeof readLiveProcessIdentity === "function"
    ? await readLiveProcessIdentity(pid)
    : { pid, name: null, startTimeMs: null };
  if (cache.size >= LIVE_PROCESS_IDENTITY_CACHE_MAX) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(pid, { identity, checkedAt: Date.now() });
  return identity;
}

async function isLockFileActivelyHeld(lockPath: string, pid: number): Promise<boolean> {
  const liveness = probeProcessLiveness(pid);
  if (liveness === "dead") return false;

  let lockStat;
  try {
    lockStat = await lstat(/* turbopackIgnore: true */ lockPath);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "ENOENT") return false;
    throw error;
  }
  if (!lockStat.isFile() || lockStat.isSymbolicLink()) return true;

  const lockMtimeMs = lockStat.mtimeMs;
  if (Number.isFinite(lockMtimeMs) && isLockFromPreviousBoot(lockMtimeMs)) {
    return false;
  }
  // An un-signallable (elevated/other-user) post-boot PID must stay fail-closed.
  if (liveness === "eperm") return true;

  let identity: LiveProcessIdentity | null;
  try {
    identity = await getCachedLiveProcessIdentity(pid, lockMtimeMs);
  } catch {
    // Fail closed if OS process inspection is temporarily unavailable.
    return true;
  }

  if (identity === null) {
    return probeProcessLiveness(pid) !== "dead";
  }
  if (
    identity.startTimeMs !== null &&
    Number.isFinite(lockMtimeMs) &&
    identity.startTimeMs > lockMtimeMs + LOCK_CLOCK_SKEW_MS
  ) {
    return false;
  }
  if (identity.name !== null && !isPotentialCopilotLockHolderName(identity.name)) {
    return false;
  }
  return true;
}

async function assertSessionNotInUse(directory: string): Promise<void> {
  const entries = await readdir(/* turbopackIgnore: true */ directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of entries) {
    const pidMatch = /^inuse\.(\d+)\.lock$/i.exec(entry);
    if (!pidMatch) continue;
    const pid = Number(pidMatch[1]);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (await isLockFileActivelyHeld(path.join(directory, entry), pid)) {
      throw new CopilotSessionInUseError(pid);
    }
  }
}

export async function assertCopilotSessionNotInUse(
  sessionId: string,
  baseDirectory?: string
): Promise<void> {
  const { directory } = getSessionPaths(sessionId, baseDirectory);
  await assertSessionNotInUse(directory);
}

async function repairSessionEvents(
  sessionId: string,
  baseDirectory?: string
): Promise<SessionRepairResult> {
  const { directory, eventsPath } = getSessionPaths(sessionId, baseDirectory);
  await assertSessionNotInUse(directory);
  const before = await stat(/* turbopackIgnore: true */ eventsPath);
  const original = await readFile(/* turbopackIgnore: true */ eventsPath, "utf8");
  const upgraded = upgradeLegacySessionContent(original);
  if (upgraded.repairedEvents === 0) {
    return { repairedEvents: 0, backupPath: null, eventCount: upgraded.events.length };
  }

  await assertSessionNotInUse(directory);
  const after = await stat(/* turbopackIgnore: true */ eventsPath);
  if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
    throw new Error("Copilot session changed while preparing compatibility repair; retry Resume.");
  }

  const suffix = new Date().toISOString().replace(/[:.]/g, "-");
  const backupPath = `${eventsPath}.workboard-backup-${suffix}`;
  const temporaryPath = `${eventsPath}.workboard-${process.pid}-${Date.now()}.tmp`;
  try {
    await copyFile(/* turbopackIgnore: true */ eventsPath, backupPath);
    await writeFile(temporaryPath, upgraded.content, { encoding: "utf8", flag: "wx" });
    await assertSessionNotInUse(directory);
    const beforeRename = await stat(/* turbopackIgnore: true */ eventsPath);
    if (beforeRename.size !== before.size || beforeRename.mtimeMs !== before.mtimeMs) {
      throw new Error("Copilot session changed while writing compatibility repair; retry Resume.");
    }
    await rename(temporaryPath, eventsPath);
    return {
      repairedEvents: upgraded.repairedEvents,
      backupPath,
      eventCount: upgraded.events.length,
    };
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

export function repairLegacyCopilotSessionEvents(
  sessionId: string,
  baseDirectory?: string
): Promise<SessionRepairResult> {
  const key = `${getCopilotHome(baseDirectory)}:${sessionId}`;
  const queued = repairQueues.get(key);
  if (queued) return queued;
  const repair = repairSessionEvents(sessionId, baseDirectory).finally(() => {
    if (repairQueues.get(key) === repair) repairQueues.delete(key);
  });
  repairQueues.set(key, repair);
  return repair;
}