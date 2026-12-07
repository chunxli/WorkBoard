import { NextRequest, NextResponse } from "next/server";
import { access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { buildMinimalGitEnvironment, resolveGitExecutable } from "@/lib/git-env";
import { withPinnedGitRemote } from "@/lib/git-remote-guard";
import { isGitRepo, getCurrentBranch } from "@/lib/git-safety";
import { localHostFilesystemAllowedForRequest } from "@/lib/local-terminal-policy";
import { isDisallowedUncPath, isProtectedHostSecretPath, stripWin32DevicePrefix } from "@/lib/native-runtime-paths";
import {
  inferResourceName,
  inferResourceSourceType,
  isAllowedGitRemoteUrl,
  isValidGitBranchName,
} from "@/lib/resource-input";
import { getSessionUserId } from "@/lib/session";

/** Asks the remote for its default branch without cloning, so users don't have to guess/type it. */
async function detectRemoteDefaultBranch(url: string): Promise<string | null> {
  if (!isAllowedGitRemoteUrl(url)) {
    return null;
  }
  try {
    return await withPinnedGitRemote(url, ({ extraGitArgs, extraGitEnv }) =>
      new Promise<string | null>((resolve) => {
        const child = spawn(
          resolveGitExecutable(),
          [
            ...extraGitArgs,
            "-c", "core.fsmonitor=false",
            "-c", "submodule.recurse=false",
            "-c", "fetch.recurseSubmodules=no",
            "ls-remote", "--symref", "--", url, "HEAD",
          ],
          {
            cwd: process.cwd(),
            windowsHide: true,
            stdio: ["ignore", "pipe", "ignore"],
            env: buildMinimalGitEnvironment(extraGitEnv),
          },
        );
        let stdout = "";
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          child.kill();
          resolve(null);
        }, 12_000);

        child.stdout.on("data", (d) => (stdout += d.toString()));
        child.on("close", () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const match = stdout.match(/refs\/heads\/(\S+)\s+HEAD/);
          const candidate = match ? match[1] : null;
          resolve(candidate && isValidGitBranchName(candidate) ? candidate : null);
        });
        child.on("error", () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(null);
        });
      }),
    );
  } catch {
    return null;
  }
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
 * Best-effort auto-detection for the Add Repo form: infers whether the input is a local path or a
 * git URL, suggests a name, and tries to find the default branch so the user doesn't have to know it.
 */
export async function POST(req: NextRequest) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const location = typeof body?.location === "string" ? body.location.trim() : "";
  if (!location || location.length > 1000 || location.startsWith("-") || /[\u0000\r\n]/.test(location)) {
    return NextResponse.json({ error: "Valid location is required" }, { status: 400 });
  }

  const sourceType = inferResourceSourceType(location);
  const name = inferResourceName(location);

  if (sourceType === "GIT_URL") {
    if (!isAllowedGitRemoteUrl(location)) {
      return NextResponse.json(
        { error: "Repository URL must use a public https:// or ssh:// / git@host:path remote without credentials" },
        { status: 400 },
      );
    }
    const defaultBranch = (await detectRemoteDefaultBranch(location)) ?? "main";
    return NextResponse.json({ sourceType, name, defaultBranch });
  }

  if (!localHostFilesystemAllowedForRequest(req)) {
    return NextResponse.json({ error: "Local filesystem probing is disabled" }, { status: 403 });
  }
  if (isDisallowedUncPath(location) || isProtectedHostSecretPath(location)) {
    return NextResponse.json({ error: "Path is not allowed" }, { status: 400 });
  }
  const normalizedLocation = stripWin32DevicePrefix(location);
  if (isDisallowedUncPath(normalizedLocation) || isProtectedHostSecretPath(normalizedLocation)) {
    return NextResponse.json({ error: "Path is not allowed" }, { status: 400 });
  }

  const exists = await pathExists(normalizedLocation);
  if (!exists) {
    return NextResponse.json({ sourceType, name, defaultBranch: "main", exists: false });
  }

  const gitRepo = await isGitRepo(normalizedLocation);
  const rawBranch = gitRepo ? await getCurrentBranch(normalizedLocation) : null;
  const defaultBranch = rawBranch && isValidGitBranchName(rawBranch) ? rawBranch : "main";
  return NextResponse.json({ sourceType, name, defaultBranch, exists: true, isGitRepo: gitRepo });
}
