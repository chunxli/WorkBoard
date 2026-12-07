import { spawn } from "node:child_process";
import { mkdir, access } from "node:fs/promises";
import path from "node:path";
import type { Repo } from "@/generated/prisma/client";
import { buildMinimalGitEnvironment, inspectRepoLocalGitSafetyEnv, resolveGitExecutable } from "@/lib/git-env";
import { withPinnedGitRemote } from "@/lib/git-remote-guard";
import { isDisallowedUncPath, isProtectedHostSecretPath, stripWin32DevicePrefix } from "@/lib/native-runtime-paths";
import {
  isAllowedGitRemoteUrl,
  isValidGitBranchName,
} from "@/lib/resource-input";
import { redactSensitiveToolOutput } from "@/lib/secret-redaction";

export const CLONE_ROOT = path.join(process.cwd(), "data", "repos");

function run(
  cmd: string,
  args: string[],
  cwd: string,
  envOverrides?: Record<string, string | undefined>,
): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const isGit = cmd === "git";
    const finalCmd = isGit ? resolveGitExecutable() : cmd;
    const redirectArgs =
      isGit && process.env.WORKBOARD_ALLOW_PRIVATE_GIT_REMOTES !== "true"
        ? ["-c", "http.followRedirects=false"]
        : [];
    const finalArgs = isGit
      ? [
          ...redirectArgs,
          "-c", "core.fsmonitor=false",
          "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
          "-c", "submodule.recurse=false",
          "-c", "fetch.recurseSubmodules=no",
          ...args,
        ]
      : args;
    const child = spawn(finalCmd, finalArgs, {
      cwd,
      windowsHide: true,
      env: buildMinimalGitEnvironment(envOverrides),
    });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Working directory a repo resolves to, without any side effects (no cloning/mkdir) —
 * safe to call just to display the path, even if it hasn't been cloned yet.
 */
export function getRepoWorkdirPath(repo: Pick<Repo, "sourceType" | "location" | "id">): string {
  return repo.sourceType === "LOCAL_PATH" ? repo.location : path.join(CLONE_ROOT, repo.id);
}

/**
 * Resolves the working directory a task should run in: the repo's local path as-is
 * (cloning it first under data/repos/<repoId> if it's a GIT_URL repo that hasn't been
 * cloned yet). Read-only otherwise — does NOT switch branches or pull, so it's safe to
 * call from pages/routes that just need the path to read a diff from a finished run.
 * Call `syncRepoToDefaultBranch` separately before starting a new run.
 */
export async function resolveRepoWorkdir(repo: Repo): Promise<string> {
  if (!isValidGitBranchName(repo.defaultBranch)) {
    throw new Error(`Invalid default branch name: ${repo.defaultBranch}`);
  }

  if (repo.sourceType === "LOCAL_PATH") {
    if (isDisallowedUncPath(repo.location)) {
      throw new Error("UNC network repository paths are disabled by default");
    }
    const normalizedLocation = stripWin32DevicePrefix(repo.location);
    if (isDisallowedUncPath(normalizedLocation)) {
      throw new Error("UNC network repository paths are disabled by default");
    }
    if (isProtectedHostSecretPath(normalizedLocation)) {
      throw new Error("Protected host secret directories cannot be used as a repository");
    }
    if (!(await pathExists(normalizedLocation))) {
      throw new Error(`Local repo path does not exist: ${normalizedLocation}`);
    }
    return normalizedLocation;
  }

  if (!isAllowedGitRemoteUrl(repo.location)) {
    throw new Error("Repository URL must use a public https://, ssh://, or git@host:path remote without credentials");
  }

  await mkdir(CLONE_ROOT, { recursive: true });
  const workdir = path.join(CLONE_ROOT, repo.id);

  if (await pathExists(path.join(workdir, ".git"))) {
    return workdir;
  }

  const clone = await withPinnedGitRemote(repo.location, ({ extraGitArgs, extraGitEnv }) =>
    run(
      "git",
      [...extraGitArgs, "clone", "--branch", repo.defaultBranch, "--", repo.location, workdir],
      CLONE_ROOT,
      extraGitEnv,
    ),
  );
  if (clone.code !== 0) {
    throw new Error(`git clone failed: ${redactSensitiveToolOutput(clone.stderr).slice(0, 300)}`);
  }
  return workdir;
}

/**
 * Brings a repo's workdir up to date with its default branch before a run starts:
 * checks out the default branch (discarding any leftover safe branch from a previous
 * run) and fast-forwards it to the remote tip. Throws (failing the run) if it can't.
 */
export async function syncRepoToDefaultBranch(repo: Repo, workdir: string): Promise<void> {
  if (!isValidGitBranchName(repo.defaultBranch)) {
    throw new Error(`Invalid default branch name: ${repo.defaultBranch}`);
  }

  if (repo.sourceType === "LOCAL_PATH") {
    const safetyEnv = await inspectRepoLocalGitSafetyEnv(workdir);
    const checkout = await run("git", ["checkout", repo.defaultBranch, "--"], workdir, safetyEnv);
    if (checkout.code !== 0) {
      throw new Error(`git checkout ${repo.defaultBranch} failed: ${redactSensitiveToolOutput(checkout.stderr)}`);
    }
    const pull = await run("git", ["pull", "--ff-only", "--", "origin", repo.defaultBranch], workdir, safetyEnv);
    if (pull.code !== 0) throw new Error(`git pull failed: ${redactSensitiveToolOutput(pull.stderr)}`);
    return;
  }

  if (!isAllowedGitRemoteUrl(repo.location)) {
    throw new Error("Repository URL must use a public https://, ssh://, or git@host:path remote without credentials");
  }
  const safetyEnv = await inspectRepoLocalGitSafetyEnv(workdir);
  const fetch = await withPinnedGitRemote(repo.location, ({ extraGitArgs, extraGitEnv }) =>
    run("git", [...extraGitArgs, "fetch", "--prune", "origin"], workdir, { ...safetyEnv, ...extraGitEnv }),
  );
  if (fetch.code !== 0) throw new Error(`git fetch failed: ${redactSensitiveToolOutput(fetch.stderr).slice(0, 300)}`);
  // -B (re)creates the local default branch pointed at its remote tip, discarding any
  // leftover safe branch a previous run left checked out.
  const reset = await run(
    "git",
    ["checkout", "-B", repo.defaultBranch, `origin/${repo.defaultBranch}`, "--"],
    workdir,
    safetyEnv,
  );
  if (reset.code !== 0) throw new Error(`git checkout ${repo.defaultBranch} failed: ${redactSensitiveToolOutput(reset.stderr)}`);
}
