import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeUpdateEligibility,
  getAppUpdateStatus,
  getRunningAppCommit,
  isAppUpdateInProgress,
  readAppUpdateProgress,
  resetAppUpdateCacheForTests,
  type AppCommitInfo,
} from "@/lib/app-update";
import { resolveGitExecutable } from "@/lib/git-env";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync(resolveGitExecutable(), args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test User",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test User",
      GIT_COMMITTER_EMAIL: "test@example.com",
      GIT_ALLOW_PROTOCOL: "file:https:ssh",
    },
  }).trim();
}

afterEach(async () => {
  resetAppUpdateCacheForTests();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

const commitA: AppCommitInfo = {
  sha: "a".repeat(40),
  shortSha: "aaaaaaa",
  subject: "Initial commit",
  committedAt: "2026-12-01T00:00:00Z",
};

const commitB: AppCommitInfo = {
  sha: "b".repeat(40),
  shortSha: "bbbbbbb",
  subject: "Second commit",
  committedAt: "2026-12-02T00:00:00Z",
};

describe("computeUpdateEligibility", () => {
  it("allows one-click update when behind origin/main on clean managed main with no active runs", () => {
    const result = computeUpdateEligibility({
      runningCommit: commitA,
      diskCommit: commitA,
      branch: "main",
      dirtyTracked: false,
      behindCount: 2,
      aheadCount: 0,
      managedBackgroundRunning: true,
      activeRunCount: 0,
      updateProgress: null,
    });
    expect(result).toEqual({
      isMainBranch: true,
      restartRequired: false,
      updateAvailable: true,
      canOneClickUpdate: true,
      cannotUpdateReason: null,
    });
  });

  it("reports up to date when ahead of origin/main without remote updates", () => {
    const result = computeUpdateEligibility({
      runningCommit: commitB,
      diskCommit: commitB,
      branch: "main",
      dirtyTracked: false,
      behindCount: 0,
      aheadCount: 1,
      managedBackgroundRunning: true,
      activeRunCount: 0,
      updateProgress: null,
    });
    expect(result.updateAvailable).toBe(false);
    expect(result.canOneClickUpdate).toBe(false);
    expect(result.cannotUpdateReason).toBeNull();
  });

  it("detects restart-required when disk commit differs from running boot commit", () => {
    const result = computeUpdateEligibility({
      runningCommit: commitA,
      diskCommit: commitB,
      branch: "main",
      dirtyTracked: false,
      behindCount: 0,
      aheadCount: 0,
      managedBackgroundRunning: true,
      activeRunCount: 0,
      updateProgress: null,
    });
    expect(result.restartRequired).toBe(true);
    expect(result.updateAvailable).toBe(true);
    expect(result.canOneClickUpdate).toBe(true);
  });

  it("blocks one-click updates on unmanaged mode, non-main branch, dirty tree, diverged branch, active runs, or in-flight update", () => {
    const base = {
      runningCommit: commitA,
      diskCommit: commitA,
      branch: "main",
      dirtyTracked: false,
      behindCount: 1,
      aheadCount: 0,
      managedBackgroundRunning: true,
      activeRunCount: 0,
      updateProgress: null,
    };

    expect(computeUpdateEligibility({ ...base, managedBackgroundRunning: false }).cannotUpdateReason)
      .toContain("background:start");
    expect(computeUpdateEligibility({ ...base, branch: "feature/test" }).cannotUpdateReason)
      .toContain('branch "feature/test"');
    expect(computeUpdateEligibility({ ...base, dirtyTracked: true }).cannotUpdateReason)
      .toContain("uncommitted changes");
    expect(computeUpdateEligibility({ ...base, aheadCount: 1, behindCount: 1 }).cannotUpdateReason)
      .toContain("diverged");
    expect(computeUpdateEligibility({ ...base, activeRunCount: 2 }).cannotUpdateReason)
      .toContain("2 active or queued Runs");
    expect(computeUpdateEligibility({ ...base, activeRunCount: null }).cannotUpdateReason)
      .toContain("Unable to verify whether any Runs are currently active");
    expect(
      computeUpdateEligibility({
        ...base,
        updateProgress: {
          id: "upd-1",
          status: "building",
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          finishedAt: null,
          fromCommit: commitA.sha,
          toCommit: commitB.sha,
          installedDependencies: false,
          error: null,
          message: "Building",
          pid: process.pid,
        },
      }).cannotUpdateReason,
    ).toContain("already in progress");
  });
});

describe("Git-backed app update inspection", () => {
  it("reads commit metadata and detects newer commits on origin/main", async () => {
    const originDir = await makeTempDir("wb-upd-origin-");
    const localDir = await makeTempDir("wb-upd-local-");
    const seedDir = await makeTempDir("wb-upd-seed-");

    git(originDir, ["init", "--bare", "-b", "main"]);
    git(seedDir, ["init", "-b", "main"]);
    await writeFile(path.join(seedDir, "README.md"), "v1\n");
    git(seedDir, ["add", "README.md"]);
    git(seedDir, ["commit", "-m", "chore: initial release"]);
    git(seedDir, ["remote", "add", "origin", originDir]);
    git(seedDir, ["push", "-u", "origin", "main"]);

    git(localDir, ["clone", "--branch", "main", originDir, "."]);
    const initialSha = git(localDir, ["rev-parse", "HEAD"]);
    const running = getRunningAppCommit(localDir);
    expect(running?.sha).toBe(initialSha);
    expect(running?.subject).toBe("chore: initial release");

    // Push a second commit to origin/main from seedDir.
    await writeFile(path.join(seedDir, "README.md"), "v2\n");
    git(seedDir, ["add", "README.md"]);
    git(seedDir, ["commit", "-m", "feat: add one-click update"]);
    git(seedDir, ["push", "origin", "main"]);
    const latestSha = git(seedDir, ["rev-parse", "HEAD"]);

    // Fetch using standard git first so file:// protocol isn't blocked by minimal GIT_ALLOW_PROTOCOL=https:ssh.
    git(localDir, ["fetch", "origin", "main"]);

    const status = await getAppUpdateStatus({
      root: localDir,
      skipRemoteFetch: true,
      activeRunCountOverride: 0,
    });
    expect(status.runningCommit?.sha).toBe(initialSha);
    expect(status.latestCommit?.sha).toBe(latestSha);
    expect(status.behindCount).toBe(1);
    expect(status.aheadCount).toBe(0);
    expect(status.updateAvailable).toBe(true);
    expect(status.dirtyTracked).toBe(false);
    expect(status.isMainBranch).toBe(true);
  }, 15_000);

  it("preserves baked build commit even when process.cwd() is passed explicitly", () => {
    const prevSha = process.env.WORKBOARD_BUILD_COMMIT_SHA;
    const prevShort = process.env.WORKBOARD_BUILD_COMMIT_SHORT_SHA;
    const prevSubject = process.env.WORKBOARD_BUILD_COMMIT_SUBJECT;
    const prevDate = process.env.WORKBOARD_BUILD_COMMIT_DATE;
    try {
      resetAppUpdateCacheForTests();
      process.env.WORKBOARD_BUILD_COMMIT_SHA = commitA.sha;
      process.env.WORKBOARD_BUILD_COMMIT_SHORT_SHA = commitA.shortSha;
      process.env.WORKBOARD_BUILD_COMMIT_SUBJECT = commitA.subject;
      process.env.WORKBOARD_BUILD_COMMIT_DATE = commitA.committedAt;

      expect(getRunningAppCommit()).toEqual(commitA);
      expect(getRunningAppCommit(process.cwd())).toEqual(commitA);
    } finally {
      if (prevSha === undefined) delete process.env.WORKBOARD_BUILD_COMMIT_SHA;
      else process.env.WORKBOARD_BUILD_COMMIT_SHA = prevSha;
      if (prevShort === undefined) delete process.env.WORKBOARD_BUILD_COMMIT_SHORT_SHA;
      else process.env.WORKBOARD_BUILD_COMMIT_SHORT_SHA = prevShort;
      if (prevSubject === undefined) delete process.env.WORKBOARD_BUILD_COMMIT_SUBJECT;
      else process.env.WORKBOARD_BUILD_COMMIT_SUBJECT = prevSubject;
      if (prevDate === undefined) delete process.env.WORKBOARD_BUILD_COMMIT_DATE;
      else process.env.WORKBOARD_BUILD_COMMIT_DATE = prevDate;
      resetAppUpdateCacheForTests();
    }
  });

  it("rejects symlinked status files and marks stale dead updater PIDs as failed", async () => {
    const root = await makeTempDir("wb-upd-state-");
    const dataDir = path.join(root, "data");
    await mkdir(dataDir, { recursive: true });
    const statusPath = path.join(dataDir, "app-update-status.json");

    // Dead PID with old updatedAt -> marked failed.
    await writeFile(
      statusPath,
      JSON.stringify({
        id: "upd-dead",
        status: "building",
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: null,
        fromCommit: commitA.sha,
        toCommit: commitB.sha,
        installedDependencies: false,
        error: null,
        message: "Building",
        pid: 999999,
      }),
    );
    const deadProgress = readAppUpdateProgress(root);
    expect(deadProgress?.status).toBe("failed");
    expect(deadProgress?.error).toContain("exited unexpectedly");

    // Ancient active status with a live (reused) PID -> also marked failed after max age.
    await writeFile(
      statusPath,
      JSON.stringify({
        id: "upd-reused-pid",
        status: "building",
        startedAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        finishedAt: null,
        fromCommit: commitA.sha,
        toCommit: commitB.sha,
        installedDependencies: false,
        error: null,
        message: "Building",
        pid: process.pid,
      }),
    );
    const reusedPidProgress = readAppUpdateProgress(root);
    expect(reusedPidProgress?.status).toBe("failed");
    expect(reusedPidProgress?.error).toContain("exited unexpectedly");

    // Stale checking status with no PID recorded (trampoline failed before handing off) -> failed after 60s.
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    await writeFile(
      statusPath,
      JSON.stringify({
        id: "upd-no-pid",
        status: "checking",
        startedAt: twoMinutesAgo,
        updatedAt: twoMinutesAgo,
        finishedAt: null,
        fromCommit: commitA.sha,
        toCommit: commitB.sha,
        installedDependencies: false,
        error: null,
        message: "Starting",
        pid: null,
      }),
    );
    const missingPidProgress = readAppUpdateProgress(root);
    expect(missingPidProgress?.status).toBe("failed");
    expect(missingPidProgress?.error).toContain("exited unexpectedly");
    expect(isAppUpdateInProgress(root)).toBe(false);

    // Live recent active updater -> blocks new Run creation.
    const nowIso = new Date().toISOString();
    await writeFile(
      statusPath,
      JSON.stringify({
        id: "upd-live",
        status: "pulling",
        startedAt: nowIso,
        updatedAt: nowIso,
        finishedAt: null,
        fromCommit: commitA.sha,
        toCommit: commitB.sha,
        installedDependencies: false,
        error: null,
        message: "Pulling",
        pid: process.pid,
      }),
    );
    expect(isAppUpdateInProgress(root)).toBe(true);

    // Symlinked status file -> ignored safely.
    const outsideFile = path.join(root, "outside.json");
    await writeFile(outsideFile, "{}");
    await rm(statusPath);
    try {
      await symlink(outsideFile, statusPath);
      expect(readAppUpdateProgress(root)).toBeNull();
    } catch {
      // Unprivileged Windows environments without Developer Mode may disallow file symlinks.
    }
  });
});
