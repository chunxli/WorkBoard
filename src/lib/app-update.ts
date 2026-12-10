import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { buildMinimalGitEnvironment, resolveGitExecutable } from "@/lib/git-env";
import { processIsAlive } from "@/lib/copilot-session-compat";
import { TERMINAL_RUN_TRIGGERS } from "@/lib/terminal-run";
import { prisma } from "@/lib/prisma";

export interface AppCommitInfo {
  sha: string;
  shortSha: string;
  subject: string;
  committedAt: string;
}

export type AppUpdateState =
  | "idle"
  | "checking"
  | "pulling"
  | "installing"
  | "building"
  | "restarting"
  | "succeeded"
  | "failed";

export interface AppUpdateProgress {
  id: string;
  status: AppUpdateState;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  fromCommit: string | null;
  toCommit: string | null;
  installedDependencies: boolean;
  error: string | null;
  message: string | null;
  pid: number | null;
}

export interface AppVersionSnapshot {
  runningCommit: AppCommitInfo | null;
  diskCommit: AppCommitInfo | null;
  branch: string | null;
  isMainBranch: boolean;
  dirtyTracked: boolean;
  remoteName: string;
  targetRef: string;
  latestCommit: AppCommitInfo | null;
  behindCount: number;
  aheadCount: number;
  updateAvailable: boolean;
  restartRequired: boolean;
  canOneClickUpdate: boolean;
  cannotUpdateReason: string | null;
  managedBackgroundRunning: boolean;
  activeRunCount: number;
  checkedAt: string | null;
  checkError: string | null;
  updateProgress: AppUpdateProgress | null;
}

const ACTIVE_UPDATE_STATES = new Set<AppUpdateState>([
  "checking",
  "pulling",
  "installing",
  "building",
  "restarting",
]);

const REMOTE_CHECK_TTL_MS = 10 * 60 * 1000;
const MANUAL_REFRESH_COOLDOWN_MS = 4_000;
const MAX_STATE_FILE_BYTES = 64 * 1024;
const STALE_UPDATER_GRACE_MS = 12_000;
const STALE_NO_PID_GRACE_MS = 60_000;
const MAX_ACTIVE_UPDATE_AGE_MS = 20 * 60 * 1000;

const updateProgressSchema = z.object({
  id: z.string().min(1).max(128),
  status: z.enum(["idle", "checking", "pulling", "installing", "building", "restarting", "succeeded", "failed"]),
  startedAt: z.string(),
  updatedAt: z.string(),
  finishedAt: z.string().nullable(),
  fromCommit: z.string().nullable(),
  toCommit: z.string().nullable(),
  installedDependencies: z.boolean().default(false),
  error: z.string().nullable().default(null),
  message: z.string().nullable().default(null),
  pid: z.number().int().positive().nullable().default(null),
});

interface CachedRemoteCheck {
  checkedAt: string;
  fetchedAtMs: number;
  checkError: string | null;
}

const globalForAppUpdate = globalThis as unknown as {
  workboardBootCommit?: AppCommitInfo | null;
  workboardRemoteCheckCache?: CachedRemoteCheck | null;
  workboardRemoteCheckInFlight?: Promise<CachedRemoteCheck> | null;
  workboardUpdateTriggerInFlight?: boolean;
};

function safeGitArgs(args: string[]): string[] {
  return [
    "-c", "core.fsmonitor=false",
    "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
    "-c", "submodule.recurse=false",
    "-c", "fetch.recurseSubmodules=no",
    ...args,
  ];
}

function runGitSync(cwd: string, args: string[], timeout = 5_000): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(resolveGitExecutable(), safeGitArgs(args), {
      cwd,
      env: buildMinimalGitEnvironment(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout,
    });
    return { ok: true, stdout, stderr: "" };
  } catch (error) {
    const stderr = error && typeof error === "object" && "stderr" in error
      ? String((error as { stderr?: unknown }).stderr ?? "")
      : error instanceof Error
        ? error.message
        : String(error);
    return { ok: false, stdout: "", stderr };
  }
}

function runGitAsync(cwd: string, args: string[], timeout = 20_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(resolveGitExecutable(), safeGitArgs(args), {
      cwd,
      env: buildMinimalGitEnvironment(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      resolve({ ok: false, stdout, stderr: "Git command timed out." });
    }, timeout);
    child.stdout.on("data", (chunk: Buffer | string) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer | string) => { stderr += chunk.toString(); });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: false, stdout, stderr: error.message });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok: code === 0, stdout, stderr });
    });
  });
}

function parseCommitInfo(stdout: string): AppCommitInfo | null {
  const parts = stdout.trim().split("\x1f");
  if (parts.length < 4) return null;
  const [sha, shortSha, subject, committedAt] = parts;
  if (!/^[a-f0-9]{40}$/i.test(sha) || !shortSha) return null;
  return {
    sha: sha.toLowerCase(),
    shortSha: shortSha.toLowerCase(),
    subject: subject.trim(),
    committedAt: committedAt.trim(),
  };
}

function readCommitInfoSync(cwd: string, ref: string): AppCommitInfo | null {
  const res = runGitSync(cwd, ["show", "-s", "--format=%H%x1f%h%x1f%s%x1f%cI", ref]);
  return res.ok ? parseCommitInfo(res.stdout) : null;
}

async function readCommitInfoAsync(cwd: string, ref: string): Promise<AppCommitInfo | null> {
  const res = await runGitAsync(cwd, ["show", "-s", "--format=%H%x1f%h%x1f%s%x1f%cI", ref], 5_000);
  return res.ok ? parseCommitInfo(res.stdout) : null;
}

function readBakedBuildCommit(): AppCommitInfo | null {
  const sha = process.env.WORKBOARD_BUILD_COMMIT_SHA?.trim();
  const shortSha = process.env.WORKBOARD_BUILD_COMMIT_SHORT_SHA?.trim();
  if (!sha || !/^[a-f0-9]{40}$/i.test(sha) || !shortSha) return null;
  return {
    sha: sha.toLowerCase(),
    shortSha: shortSha.toLowerCase(),
    subject: (process.env.WORKBOARD_BUILD_COMMIT_SUBJECT ?? "").trim(),
    committedAt: (process.env.WORKBOARD_BUILD_COMMIT_DATE ?? "").trim(),
  };
}

function isDefaultAppRoot(root?: string): boolean {
  return !root || path.resolve(root) === path.resolve(process.cwd());
}

/**
 * Returns the Git commit that this running Work Board server was built/booted with.
 * Uses the build-time baked commit (falling back to a process-wide boot-time capture)
 * so an on-disk `git pull` or `git commit` never masks that the running server needs a restart.
 */
export function getRunningAppCommit(root?: string): AppCommitInfo | null {
  if (isDefaultAppRoot(root)) {
    if (globalForAppUpdate.workboardBootCommit !== undefined) {
      return globalForAppUpdate.workboardBootCommit;
    }
    const info = readBakedBuildCommit() ?? readCommitInfoSync(process.cwd(), "HEAD");
    globalForAppUpdate.workboardBootCommit = info;
    return info;
  }
  return readCommitInfoSync(root!, "HEAD");
}

function readBoundedRegularJson(filePath: string): unknown | null {
  try {
    const info = lstatSync(/* turbopackIgnore: true */ filePath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_STATE_FILE_BYTES) {
      return null;
    }
    return JSON.parse(readFileSync(/* turbopackIgnore: true */ filePath, "utf8"));
  } catch {
    return null;
  }
}

export function readAppUpdateProgress(root = process.cwd()): AppUpdateProgress | null {
  const statusFile = path.join(/* turbopackIgnore: true */ root, "data", "app-update-status.json");
  const raw = readBoundedRegularJson(statusFile);
  if (!raw) return null;
  const parsed = updateProgressSchema.safeParse(raw);
  if (!parsed.success) return null;
  const progress = parsed.data;
  if (ACTIVE_UPDATE_STATES.has(progress.status)) {
    const updatedMs = Date.parse(progress.updatedAt);
    const ageMs = Number.isFinite(updatedMs) ? Date.now() - updatedMs : 0;
    const stale = ageMs > STALE_UPDATER_GRACE_MS;
    const missingPidTimedOut = progress.pid === null && ageMs > STALE_NO_PID_GRACE_MS;
    const timedOut = ageMs > MAX_ACTIVE_UPDATE_AGE_MS;
    if ((progress.pid && !processIsAlive(progress.pid) && stale) || missingPidTimedOut || timedOut) {
      return {
        ...progress,
        status: "failed",
        finishedAt: progress.finishedAt ?? new Date().toISOString(),
        error: progress.error ?? "The updater process exited unexpectedly. Inspect data/app-update.log.",
      };
    }
  }
  return progress;
}

export const APP_UPDATE_IN_PROGRESS_RUN_ERROR =
  "Work Board is currently updating and restarting. Wait for the update to finish before starting a Run.";

export function isAppUpdateInProgress(root = process.cwd()): boolean {
  if (isDefaultAppRoot(root) && globalForAppUpdate.workboardUpdateTriggerInFlight) {
    return true;
  }
  const progress = readAppUpdateProgress(root);
  return Boolean(progress && ACTIVE_UPDATE_STATES.has(progress.status));
}

export function isManagedBackgroundRunning(root = process.cwd()): boolean {
  const pidFile = path.join(/* turbopackIgnore: true */ root, "data", "codeboard.pid.json");
  const raw = readBoundedRegularJson(pidFile);
  if (!raw || typeof raw !== "object") return false;
  const state = raw as { pid?: unknown; root?: unknown };
  if (typeof state.pid !== "number" || !Number.isInteger(state.pid) || state.pid <= 0) {
    return false;
  }
  if (!processIsAlive(state.pid)) return false;
  if (typeof state.root === "string" && state.root) {
    try {
      const actualRoot = realpathSync(/* turbopackIgnore: true */ root);
      const recordedRoot = realpathSync(/* turbopackIgnore: true */ state.root);
      const same = process.platform === "win32"
        ? actualRoot.toLowerCase() === recordedRoot.toLowerCase()
        : actualRoot === recordedRoot;
      if (!same) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function sanitizeGitError(stderr: string): string {
  const clean = stderr
    .replace(/(https?:\/\/)([^:@\s]+):([^@\s]+)@/gi, "$1[redacted]@")
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "$1 [redacted]")
    .trim();
  if (!clean) return "Unable to reach origin/main.";
  const firstLine = clean.split(/\r?\n/).find((line) => line.trim()) ?? clean;
  return firstLine.slice(0, 220);
}

async function fetchOriginMain(root: string, refresh: boolean): Promise<CachedRemoteCheck> {
  const isDefaultRoot = path.resolve(root) === path.resolve(process.cwd());
  const now = Date.now();
  const cached = isDefaultRoot ? globalForAppUpdate.workboardRemoteCheckCache : null;

  if (cached) {
    const age = now - cached.fetchedAtMs;
    if (!refresh && age < REMOTE_CHECK_TTL_MS) return cached;
    if (refresh && age < MANUAL_REFRESH_COOLDOWN_MS) return cached;
  }

  if (isDefaultRoot && globalForAppUpdate.workboardRemoteCheckInFlight) {
    return globalForAppUpdate.workboardRemoteCheckInFlight;
  }

  const task = (async (): Promise<CachedRemoteCheck> => {
    const fetchRes = await runGitAsync(root, ["fetch", "--no-tags", "--quiet", "origin", "main"], 20_000);
    const result: CachedRemoteCheck = {
      checkedAt: new Date().toISOString(),
      fetchedAtMs: Date.now(),
      checkError: fetchRes.ok ? null : sanitizeGitError(fetchRes.stderr),
    };
    if (isDefaultRoot) {
      globalForAppUpdate.workboardRemoteCheckCache = result;
    }
    return result;
  })();

  if (isDefaultRoot) {
    globalForAppUpdate.workboardRemoteCheckInFlight = task;
    try {
      return await task;
    } finally {
      if (globalForAppUpdate.workboardRemoteCheckInFlight === task) {
        globalForAppUpdate.workboardRemoteCheckInFlight = null;
      }
    }
  }
  return task;
}

export interface ComputeUpdateEligibilityInput {
  runningCommit: AppCommitInfo | null;
  diskCommit: AppCommitInfo | null;
  branch: string | null;
  dirtyTracked: boolean;
  behindCount: number;
  aheadCount: number;
  managedBackgroundRunning: boolean;
  activeRunCount: number | null;
  updateProgress: AppUpdateProgress | null;
}

export function computeUpdateEligibility(input: ComputeUpdateEligibilityInput): {
  isMainBranch: boolean;
  restartRequired: boolean;
  updateAvailable: boolean;
  canOneClickUpdate: boolean;
  cannotUpdateReason: string | null;
} {
  const isMainBranch = input.branch === "main";
  const restartRequired = Boolean(
    input.runningCommit && input.diskCommit && input.runningCommit.sha !== input.diskCommit.sha,
  );
  const updateAvailable = input.behindCount > 0 || restartRequired;

  const isUpdating = Boolean(input.updateProgress && ACTIVE_UPDATE_STATES.has(input.updateProgress.status));
  if (isUpdating) {
    return {
      isMainBranch,
      restartRequired,
      updateAvailable,
      canOneClickUpdate: false,
      cannotUpdateReason: "An update is already in progress.",
    };
  }
  if (!updateAvailable) {
    return {
      isMainBranch,
      restartRequired,
      updateAvailable,
      canOneClickUpdate: false,
      cannotUpdateReason: null,
    };
  }
  if (!input.managedBackgroundRunning) {
    return {
      isMainBranch,
      restartRequired,
      updateAvailable,
      canOneClickUpdate: false,
      cannotUpdateReason:
        "One-click updates require managed background mode (npm run background:start). In dev/foreground mode, pull and restart from a terminal.",
    };
  }
  if (!isMainBranch) {
    return {
      isMainBranch,
      restartRequired,
      updateAvailable,
      canOneClickUpdate: false,
      cannotUpdateReason: `Checkout is on branch "${input.branch ?? "detached"}". Switch to "main" before one-click updating.`,
    };
  }
  if (input.dirtyTracked) {
    return {
      isMainBranch,
      restartRequired,
      updateAvailable,
      canOneClickUpdate: false,
      cannotUpdateReason:
        "Local repository has uncommitted changes. Commit or stash them before one-click updating.",
    };
  }
  if (input.aheadCount > 0 && input.behindCount > 0) {
    return {
      isMainBranch,
      restartRequired,
      updateAvailable,
      canOneClickUpdate: false,
      cannotUpdateReason:
        "Local main branch has diverged from origin/main. Reconcile manually via Git before updating.",
    };
  }
  if (input.activeRunCount === null) {
    return {
      isMainBranch,
      restartRequired,
      updateAvailable,
      canOneClickUpdate: false,
      cannotUpdateReason:
        "Unable to verify whether any Runs are currently active. Retry before updating.",
    };
  }
  if (input.activeRunCount > 0) {
    return {
      isMainBranch,
      restartRequired,
      updateAvailable,
      canOneClickUpdate: false,
      cannotUpdateReason: `${input.activeRunCount} active or queued Run${input.activeRunCount === 1 ? "" : "s"} in progress. Wait for them to finish before updating.`,
    };
  }
  return {
    isMainBranch,
    restartRequired,
    updateAvailable,
    canOneClickUpdate: true,
    cannotUpdateReason: null,
  };
}

export async function getAppUpdateStatus(options: {
  refresh?: boolean;
  skipRemoteFetch?: boolean;
  root?: string;
  activeRunCountOverride?: number;
} = {}): Promise<AppVersionSnapshot> {
  const root = options.root ?? process.cwd();
  const runningCommit = getRunningAppCommit(options.root);

  const remoteCheck = options.skipRemoteFetch
    ? { checkedAt: null, fetchedAtMs: 0, checkError: null }
    : await fetchOriginMain(root, options.refresh === true);

  const [diskCommit, branchRes, dirtyRes, latestCommit, countRes, activeRunCount] = await Promise.all([
    readCommitInfoAsync(root, "HEAD"),
    runGitAsync(root, ["rev-parse", "--abbrev-ref", "HEAD"], 5_000),
    runGitAsync(root, ["status", "--porcelain", "--untracked-files=no"], 5_000),
    readCommitInfoAsync(root, "refs/remotes/origin/main"),
    runGitAsync(root, ["rev-list", "--left-right", "--count", "HEAD...refs/remotes/origin/main"], 5_000),
    options.activeRunCountOverride !== undefined
      ? Promise.resolve(options.activeRunCountOverride)
      : prisma.run.count({
          where: {
            status: { in: ["PENDING", "RUNNING"] },
            trigger: { notIn: [...TERMINAL_RUN_TRIGGERS] },
          },
        }).catch(() => null),
  ]);

  const branch = branchRes.ok ? branchRes.stdout.trim() || null : null;
  const dirtyTracked = dirtyRes.ok ? dirtyRes.stdout.trim().length > 0 : false;
  let aheadCount = 0;
  let behindCount = 0;
  if (countRes.ok) {
    const [aheadRaw, behindRaw] = countRes.stdout.trim().split(/\s+/);
    aheadCount = Number.isFinite(Number(aheadRaw)) ? Number(aheadRaw) : 0;
    behindCount = Number.isFinite(Number(behindRaw)) ? Number(behindRaw) : 0;
  }

  const managedBackgroundRunning = isManagedBackgroundRunning(root);
  const updateProgress = readAppUpdateProgress(root);
  const eligibility = computeUpdateEligibility({
    runningCommit,
    diskCommit,
    branch,
    dirtyTracked,
    behindCount,
    aheadCount,
    managedBackgroundRunning,
    activeRunCount,
    updateProgress,
  });

  return {
    runningCommit,
    diskCommit,
    branch,
    isMainBranch: eligibility.isMainBranch,
    dirtyTracked,
    remoteName: "origin",
    targetRef: "origin/main",
    latestCommit,
    behindCount,
    aheadCount,
    updateAvailable: eligibility.updateAvailable,
    restartRequired: eligibility.restartRequired,
    canOneClickUpdate: eligibility.canOneClickUpdate,
    cannotUpdateReason: eligibility.cannotUpdateReason,
    managedBackgroundRunning,
    activeRunCount: activeRunCount ?? 0,
    checkedAt: remoteCheck.checkedAt,
    checkError: remoteCheck.checkError,
    updateProgress,
  };
}

function writeStatusFileAtomic(statusFile: string, progress: AppUpdateProgress): void {
  const dir = path.dirname(statusFile);
  mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true, mode: 0o700 });
  const dirStat = lstatSync(/* turbopackIgnore: true */ dir);
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error("Refusing redirected data directory.");
  }
  const existing = (() => {
    try { return lstatSync(/* turbopackIgnore: true */ statusFile); } catch { return null; }
  })();
  if (existing?.isSymbolicLink()) {
    throw new Error("Refusing redirected app-update status path.");
  }
  const temp = `${statusFile}.${randomUUID()}.tmp`;
  writeFileSync(/* turbopackIgnore: true */ temp, `${JSON.stringify(progress, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  renameSync(/* turbopackIgnore: true */ temp, /* turbopackIgnore: true */ statusFile);
}

export async function triggerAppSelfUpdate(options: { root?: string } = {}): Promise<
  | { started: true; progress: AppUpdateProgress; status: AppVersionSnapshot }
  | { started: false; alreadyUpToDate: true; status: AppVersionSnapshot }
  | { started: false; alreadyUpToDate: false; reason: string; status: AppVersionSnapshot }
> {
  if (globalForAppUpdate.workboardUpdateTriggerInFlight) {
    const status = await getAppUpdateStatus({ skipRemoteFetch: true, root: options.root });
    return { started: false, alreadyUpToDate: false, reason: "An update is already starting.", status };
  }
  globalForAppUpdate.workboardUpdateTriggerInFlight = true;
  try {
    const root = options.root ?? process.cwd();
    const status = await getAppUpdateStatus({ refresh: true, root: options.root });
    if (!status.updateAvailable) {
      return { started: false, alreadyUpToDate: true, status };
    }
    if (!status.canOneClickUpdate) {
      return {
        started: false,
        alreadyUpToDate: false,
        reason: status.cannotUpdateReason ?? "One-click update is currently unavailable.",
        status,
      };
    }

    const updateId = randomUUID();
    const now = new Date().toISOString();
    const progress: AppUpdateProgress = {
      id: updateId,
      status: "checking",
      startedAt: now,
      updatedAt: now,
      finishedAt: null,
      fromCommit: status.runningCommit?.sha ?? status.diskCommit?.sha ?? null,
      toCommit: status.latestCommit?.sha ?? status.diskCommit?.sha ?? null,
      installedDependencies: false,
      error: null,
      message: "Starting Work Board update…",
      pid: null,
    };

    const dataDir = path.join(/* turbopackIgnore: true */ root, "data");
    const statusFile = path.join(/* turbopackIgnore: true */ dataDir, "app-update-status.json");
    const logFile = path.join(/* turbopackIgnore: true */ dataDir, "app-update.log");
    const scriptPath = path.join(/* turbopackIgnore: true */ root, "scripts", "workboard-self-update.mjs");

    writeStatusFileAtomic(statusFile, progress);
    const logStat = (() => {
      try { return lstatSync(/* turbopackIgnore: true */ logFile); } catch { return null; }
    })();
    if (logStat?.isSymbolicLink()) {
      throw new Error("Refusing redirected app-update log path.");
    }

    // Launch via a short-lived --trampoline process that spawns the detached worker and exits
    // immediately. On Windows this severs Win32_Process.ParentProcessId from the Next.js server
    // so `taskkill /PID <serverPid> /T /F` during restart cannot kill the updater itself.
    const logFd = openSync(/* turbopackIgnore: true */ logFile, "a", 0o600);
    let trampolineExit: number | null;
    try {
      trampolineExit = await new Promise<number | null>((resolve, reject) => {
        const trampoline = spawn(
          process.execPath,
          [scriptPath, "--trampoline", "--update-id", updateId],
          {
            cwd: root,
            detached: true,
            windowsHide: true,
            stdio: ["ignore", logFd, logFd],
            env: process.env,
          },
        );
        const timer = setTimeout(() => {
          try { trampoline.kill(); } catch {}
          reject(new Error("Timed out launching the background updater process."));
        }, 10_000);
        trampoline.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        trampoline.once("exit", (code) => {
          clearTimeout(timer);
          resolve(code);
        });
      });
      if (trampolineExit !== 0) {
        throw new Error(`Background updater launcher exited with code ${trampolineExit ?? "unknown"}.`);
      }
    } catch (launchError) {
      const errorMessage = launchError instanceof Error ? launchError.message : "Failed to launch background updater.";
      try {
        writeStatusFileAtomic(statusFile, {
          ...progress,
          status: "failed",
          updatedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          error: errorMessage,
          message: "Update failed to launch.",
        });
      } catch {
        // Ignore secondary status write errors; propagate the original launch failure.
      }
      throw launchError;
    } finally {
      closeSync(logFd);
    }

    const latestProgress = readAppUpdateProgress(root) ?? progress;

    // Invalidate remote cache so post-update status re-reads fresh state.
    if (isDefaultAppRoot(options.root)) {
      globalForAppUpdate.workboardRemoteCheckCache = null;
    }

    return {
      started: true,
      progress: latestProgress,
      status: { ...status, updateProgress: latestProgress, canOneClickUpdate: false },
    };
  } finally {
    globalForAppUpdate.workboardUpdateTriggerInFlight = false;
  }
}

export function resetAppUpdateCacheForTests(): void {
  globalForAppUpdate.workboardBootCommit = undefined;
  globalForAppUpdate.workboardRemoteCheckCache = null;
  globalForAppUpdate.workboardRemoteCheckInFlight = null;
  globalForAppUpdate.workboardUpdateTriggerInFlight = false;
}
