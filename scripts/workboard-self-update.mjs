#!/usr/bin/env node

import { closeSync, existsSync, openSync, realpathSync } from "node:fs";
import path from "node:path";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  assertSafePath,
  ensurePrivateDirectory,
  loadRuntimeEnvironment,
  readOptionalText,
  writePrivateFile,
} from "./autostart.mjs";
import { countActiveRunsInDatabase } from "./active-runs-guard.mjs";
import { runBackground } from "./codeboard-background.mjs";
import { resolveNextDistDir } from "./next-output.mjs";
import { hasPreparedRelease } from "./release-backup.mjs";

const ALLOWED_GIT_ENV_KEYS_LOWER = new Set([
  "path",
  "pathext",
  "systemroot",
  "windir",
  "comspec",
  "temp",
  "tmp",
  "tmpdir",
  "home",
  "userprofile",
  "homedrive",
  "homepath",
  "appdata",
  "localappdata",
  "programfiles",
  "programfiles(x86)",
  "programw6432",
  "lang",
  "lc_all",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "ssh_auth_sock",
]);

function resolveGitBinary() {
  if (process.platform !== "win32") return "git";
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const system32 = path.join(systemRoot, "System32");
  try {
    const out = execFileSync(path.join(system32, "where.exe"), ["git"], {
      cwd: system32,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const resolved = out
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => path.isAbsolute(line) && /\.exe$/i.test(line));
    if (resolved) return resolved;
  } catch {
    // Fall through to standard Git for Windows paths.
  }
  for (const candidate of [
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "cmd", "git.exe"),
    path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Git", "cmd", "git.exe"),
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return "git.exe";
}

function buildMinimalGitEnv(source = process.env) {
  const allowInsecureHttp = source.WORKBOARD_ALLOW_INSECURE_HTTP_GIT === "true";
  const env = {
    NODE_ENV: source.NODE_ENV ?? "production",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: allowInsecureHttp ? "http:https:ssh" : "https:ssh",
    GIT_ADVICE: "0",
  };
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && ALLOWED_GIT_ENV_KEYS_LOWER.has(key.toLowerCase())) {
      env[key] = value;
    }
  }
  return env;
}

function runGit(root, gitBin, args, timeout = 30_000) {
  const safePrefix = [
    "-c", "core.fsmonitor=false",
    "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
    "-c", "submodule.recurse=false",
    "-c", "fetch.recurseSubmodules=no",
  ];
  return spawnSync(gitBin, [...safePrefix, ...args], {
    cwd: root,
    env: buildMinimalGitEnv(),
    encoding: "utf8",
    windowsHide: true,
    timeout,
  });
}

function sanitizeError(raw) {
  const text = (raw instanceof Error ? raw.message : String(raw ?? "Update failed")).trim();
  return text
    .replace(/(https?:\/\/)([^:@\s]+):([^@\s]+)@/gi, "$1[redacted]@")
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "$1 [redacted]")
    .slice(0, 500);
}

function resolveNpmCliJs() {
  const nodeDir = path.dirname(process.execPath);
  const candidates = process.platform === "win32"
    ? [path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js")]
    : [
        path.resolve(nodeDir, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js"),
        path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
      ];
  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function runNpmCi(root, environment) {
  const npmEnv = { ...environment };
  delete npmEnv.NODE_ENV;
  delete npmEnv.npm_config_production;
  delete npmEnv.NPM_CONFIG_PRODUCTION;
  const npmCli = resolveNpmCliJs();
  const result = npmCli
    ? spawnSync(process.execPath, [npmCli, "ci"], {
        cwd: root,
        env: npmEnv,
        stdio: "inherit",
        windowsHide: true,
        timeout: 300_000,
      })
    : spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["ci"], {
        cwd: root,
        env: npmEnv,
        stdio: "inherit",
        windowsHide: true,
        timeout: 300_000,
      });
  if (result.error || result.status !== 0) {
    throw new Error(`npm ci failed (${result.error?.code ?? result.status}).`);
  }
}

function parseArgs(argv) {
  let updateId = "";
  let trampoline = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--update-id" && argv[i + 1]) {
      updateId = argv[i + 1];
      i++;
    } else if (argv[i] === "--trampoline") {
      trampoline = true;
    }
  }
  if (!/^[a-zA-Z0-9-]{8,80}$/.test(updateId)) {
    throw new Error("Missing or invalid --update-id argument.");
  }
  return { updateId, trampoline };
}

function launchDetachedWorker(updateId) {
  const root = realpathSync(path.resolve(import.meta.dirname, ".."));
  const dataDir = path.join(root, "data");
  const statusFile = path.join(dataDir, "app-update-status.json");
  const logFile = path.join(dataDir, "app-update.log");
  const scriptPath = path.join(root, "scripts", "workboard-self-update.mjs");
  ensurePrivateDirectory(dataDir);
  assertSafePath(statusFile);
  assertSafePath(logFile);

  const logFd = openSync(logFile, "a", 0o600);
  let workerPid = null;
  try {
    const child = spawn(process.execPath, [scriptPath, "--update-id", updateId], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", logFd, logFd],
      env: process.env,
    });
    workerPid = child.pid ?? null;
    child.unref();
  } finally {
    closeSync(logFd);
  }

  if (!workerPid) {
    throw new Error("Failed to spawn detached self-update worker.");
  }

  const existingText = readOptionalText(statusFile);
  if (existingText) {
    try {
      const existing = JSON.parse(existingText);
      if (existing && existing.id === updateId) {
        existing.pid = workerPid;
        existing.updatedAt = new Date().toISOString();
        writePrivateFile(statusFile, `${JSON.stringify(existing, null, 2)}\n`);
      }
    } catch {
      // Ignore malformed status file; worker will rewrite it immediately.
    }
  }
}

export async function runSelfUpdate({ updateId, root: explicitRoot } = {}) {
  const root = realpathSync(explicitRoot ?? path.resolve(import.meta.dirname, ".."));
  const dataDir = path.join(root, "data");
  const statusFile = path.join(dataDir, "app-update-status.json");
  ensurePrivateDirectory(dataDir);
  assertSafePath(statusFile);

  let existing = null;
  const existingText = readOptionalText(statusFile);
  if (existingText) {
    try {
      existing = JSON.parse(existingText);
    } catch {
      existing = null;
    }
  }

  const state = {
    id: updateId,
    status: "checking",
    startedAt: typeof existing?.startedAt === "string" ? existing.startedAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    finishedAt: null,
    fromCommit: typeof existing?.fromCommit === "string" ? existing.fromCommit : null,
    toCommit: typeof existing?.toCommit === "string" ? existing.toCommit : null,
    installedDependencies: false,
    error: null,
    message: "Checking repository state and fetching origin/main…",
    pid: process.pid,
  };

  const writeStatus = (patch) => {
    Object.assign(state, patch, { updatedAt: new Date().toISOString() });
    writePrivateFile(statusFile, `${JSON.stringify(state, null, 2)}\n`);
  };

  writeStatus({});
  console.log(`[Work Board self-update] Starting update ${updateId} (PID ${process.pid})`);
  // Allow the triggering HTTP 202 response to flush cleanly to the browser before restarting.
  await new Promise((resolve) => setTimeout(resolve, 500));

  const gitBin = resolveGitBinary();
  let diskBefore = null;
  let targetCommit = null;
  let pulled = false;
  let hasNewMigrations = false;
  let needsNpmCi = false;
  let serverStopped = false;

  try {
    const branchRes = runGit(root, gitBin, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (branchRes.error || branchRes.status !== 0) {
      throw new Error("Unable to inspect current Git branch.");
    }
    const branch = branchRes.stdout.trim();
    if (branch !== "main") {
      throw new Error(`Refusing one-click update on branch "${branch}". Switch to "main" first.`);
    }

    const dirtyRes = runGit(root, gitBin, ["status", "--porcelain", "--untracked-files=no"]);
    if (dirtyRes.error || dirtyRes.status !== 0) {
      throw new Error("Unable to inspect Git working tree status.");
    }
    if (dirtyRes.stdout.trim().length > 0) {
      throw new Error("Repository has uncommitted tracked changes. Commit or stash them before updating.");
    }

    const headRes = runGit(root, gitBin, ["rev-parse", "HEAD"]);
    if (headRes.error || headRes.status !== 0) {
      throw new Error("Unable to resolve current HEAD commit.");
    }
    diskBefore = headRes.stdout.trim();
    if (!state.fromCommit) state.fromCommit = diskBefore;

    const fetchRes = runGit(root, gitBin, ["fetch", "--no-tags", "--quiet", "origin", "main"], 45_000);
    if (fetchRes.error || fetchRes.status !== 0) {
      throw new Error(`git fetch origin main failed: ${sanitizeError(fetchRes.stderr || fetchRes.error)}`);
    }

    const remoteRes = runGit(root, gitBin, ["rev-parse", "refs/remotes/origin/main"]);
    if (remoteRes.error || remoteRes.status !== 0) {
      throw new Error("Unable to resolve refs/remotes/origin/main.");
    }
    targetCommit = remoteRes.stdout.trim();
    writeStatus({ toCommit: targetCommit });

    const countRes = runGit(root, gitBin, ["rev-list", "--left-right", "--count", "HEAD...refs/remotes/origin/main"]);
    if (countRes.error || countRes.status !== 0) {
      throw new Error("Unable to compare HEAD with origin/main.");
    }
    const [aheadRaw, behindRaw] = countRes.stdout.trim().split(/\s+/);
    const ahead = Number(aheadRaw ?? 0);
    const behind = Number(behindRaw ?? 0);
    if (ahead > 0 && behind > 0) {
      throw new Error("Local main branch has diverged from origin/main. Reconcile manually via Git.");
    }

    const runtimeEnv = loadRuntimeEnvironment(root, process.env);
    const activeRunsBeforePull = countActiveRunsInDatabase(root, runtimeEnv);
    if (activeRunsBeforePull > 0) {
      throw new Error(
        `Cannot apply update while ${activeRunsBeforePull} active or queued Run${activeRunsBeforePull === 1 ? "" : "s"} ${activeRunsBeforePull === 1 ? "is" : "are"} in progress. Wait for them to finish and retry.`,
      );
    }

    if (behind > 0) {
      writeStatus({
        status: "pulling",
        message: `Fast-forwarding main to ${targetCommit.slice(0, 7)} (${behind} commit${behind === 1 ? "" : "s"})…`,
      });
      const mergeRes = runGit(root, gitBin, ["merge", "--ff-only", "refs/remotes/origin/main"], 30_000);
      if (mergeRes.error || mergeRes.status !== 0) {
        throw new Error(`git merge --ff-only failed: ${sanitizeError(mergeRes.stderr || mergeRes.error)}`);
      }
      pulled = true;
    }

    const diffBase =
      state.fromCommit && /^[a-f0-9]{40}$/i.test(state.fromCommit)
        ? state.fromCommit
        : diskBefore;
    if (diffBase && targetCommit && diffBase !== targetCommit) {
      const diffRes = runGit(root, gitBin, ["diff", "--name-only", diffBase, targetCommit]);
      if (!diffRes.error && diffRes.status === 0) {
        const changedFiles = diffRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        needsNpmCi = changedFiles.some((file) => file === "package-lock.json" || file === "package.json");
        hasNewMigrations = changedFiles.some((file) => file.startsWith("prisma/migrations/"));
      }
    }

    const environment = loadRuntimeEnvironment(root, process.env);
    delete environment.NODE_ENV;
    await runBackground("restart", {
      root,
      environment,
      onPhase: (phase) => {
        if (phase === "stopping") {
          writeStatus({ status: "restarting", message: "Stopping current Work Board instance…" });
        } else if (phase === "building") {
          writeStatus({
            status: "building",
            message: "Generating Prisma client, applying migrations, and building release…",
          });
        } else if (phase === "starting") {
          writeStatus({ status: "restarting", message: "Starting updated Work Board instance…" });
        }
      },
      afterStop: async () => {
        serverStopped = true;
        // Brief grace period for Windows socket/file handles to release before npm ci / build.
        await new Promise((resolve) => setTimeout(resolve, 600));
        if (needsNpmCi) {
          writeStatus({ status: "installing", message: "Installing updated npm dependencies (npm ci)…" });
          runNpmCi(root, environment);
          writeStatus({ installedDependencies: true });
        }
      },
    });

    writeStatus({
      status: "succeeded",
      finishedAt: new Date().toISOString(),
      toCommit: targetCommit,
      error: null,
      message: `Updated Work Board to ${targetCommit.slice(0, 7)}.`,
    });
  } catch (error) {
    const message = sanitizeError(error);
    let recoveryNote = "";

    // If the server was stopped before a failed install/build and no DB migrations ran,
    // attempt to restore the prior clean commit and restart so the user isn't stranded.
    if (serverStopped) {
      try {
        if (pulled && !hasNewMigrations && diskBefore) {
          const currentHead = runGit(root, gitBin, ["rev-parse", "HEAD"]).stdout.trim();
          if (currentHead === targetCommit) {
            runGit(root, gitBin, ["reset", "--hard", diskBefore]);
            if (needsNpmCi) {
              runNpmCi(root, loadRuntimeEnvironment(root, process.env));
            }
          }
        }
        const recoveryEnv = loadRuntimeEnvironment(root, process.env);
        delete recoveryEnv.NODE_ENV;
        const distName = resolveNextDistDir(recoveryEnv.WORKBOARD_NEXT_DIST_DIR ?? "");
        const canSkipBuild = hasPreparedRelease(path.join(root, distName));
        await runBackground("start", { root, environment: recoveryEnv, skipBuild: canSkipBuild });
        recoveryNote = pulled && !hasNewMigrations
          ? " Restored previous commit and restarted Work Board."
          : canSkipBuild
            ? " Restored previous build and restarted Work Board."
            : " Restarted Work Board.";
      } catch (recoveryError) {
        recoveryNote = ` Recovery restart also failed (${sanitizeError(recoveryError)}). Run "npm run background:start" from a terminal.`;
      }
    }

    writeStatus({
      status: "failed",
      finishedAt: new Date().toISOString(),
      error: `${message}${recoveryNote}`,
      message: "Update failed.",
    });
    throw error;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const { updateId, trampoline } = parseArgs(process.argv.slice(2));
  if (trampoline) {
    try {
      launchDetachedWorker(updateId);
    } catch (error) {
      console.error(`[Work Board self-update] ${sanitizeError(error)}`);
      process.exitCode = 1;
    }
  } else {
    runSelfUpdate({ updateId }).catch((error) => {
      console.error(`[Work Board self-update] ${sanitizeError(error)}`);
      process.exitCode = 1;
    });
  }
}
