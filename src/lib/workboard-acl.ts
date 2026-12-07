import { spawn } from "node:child_process";
import { lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";

const WORKBOARD_DIRECTORY = ".workboard";
const securedWorkboardDirs = new Set<string>();
let cachedWindowsSidPromise: Promise<string | null> | null = null;

function canonicalizePath(target: string): string {
  const resolved = path.resolve(target);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isWithinDirectory(root: string, candidate: string): boolean {
  const rel = path.relative(canonicalizePath(root), canonicalizePath(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function runSystemCommand(command: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `${command} exited with code ${code}`));
    });
  });
}

async function getWindowsCurrentUserSid(): Promise<string | null> {
  if (process.platform !== "win32") return null;
  if (cachedWindowsSidPromise) return cachedWindowsSidPromise;
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const whoami = path.join(system32, "whoami.exe");
  cachedWindowsSidPromise = runSystemCommand(whoami, ["/user", "/fo", "csv", "/nh"], system32)
    .then((stdout) => {
      const match = stdout.trim().match(/,"?(S-1-[0-9-]+)"?\s*$/m);
      return match ? match[1] : null;
    })
    .catch(() => null);
  return cachedWindowsSidPromise;
}

/**
 * Rejects any pre-existing symlink or non-regular file at `filePath` before writes or appends.
 */
function createForbiddenError(message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status: 403 });
}

export async function assertNotSymlinkFile(filePath: string): Promise<void> {
  let info;
  try {
    info = await lstat(/* turbopackIgnore: true */ filePath);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile()) {
    throw createForbiddenError("Refusing redirected or non-regular artifact file");
  }
}

/**
 * Safely creates and verifies every directory segment from `.workboard` down to `targetDir`,
 * rejecting any symlink or NTFS junction at `.workboard` or any descendant directory, and
 * locks `.workboard`'s Windows NTFS ACL to SYSTEM and the current user SID.
 */
export async function ensureSafeWorkboardDirectory(targetDir: string): Promise<void> {
  const resolvedTarget = path.resolve(targetDir);
  const segments = resolvedTarget.split(path.sep);
  const boardIdx = segments.findIndex((segment) => segment.toLowerCase() === WORKBOARD_DIRECTORY);
  if (boardIdx <= 0) {
    await mkdir(/* turbopackIgnore: true */ resolvedTarget, { recursive: true, mode: 0o700 });
    return;
  }

  let workRoot = segments.slice(0, boardIdx).join(path.sep);
  if (/^[A-Za-z]:$/.test(workRoot)) {
    workRoot += path.sep;
  } else if (!workRoot && path.isAbsolute(resolvedTarget)) {
    workRoot = path.sep;
  }
  const realWorkRoot = await realpath(/* turbopackIgnore: true */ workRoot).catch(() => null);
  if (!realWorkRoot) {
    throw new Error("Work root directory does not exist");
  }

  let current = workRoot;
  let boardDir = "";
  for (let i = boardIdx; i < segments.length; i++) {
    const segment = segments[i];
    if (!segment) continue;
    current = path.join(current, segment);
    const existing = await lstat(/* turbopackIgnore: true */ current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        throw createForbiddenError("Refusing redirected .workboard directory");
      }
    } else {
      await mkdir(/* turbopackIgnore: true */ current, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      const created = await lstat(/* turbopackIgnore: true */ current);
      if (created.isSymbolicLink() || !created.isDirectory()) {
        throw createForbiddenError("Refusing redirected .workboard directory");
      }
    }
    const realCurrent = await realpath(/* turbopackIgnore: true */ current);
    if (!isWithinDirectory(realWorkRoot, realCurrent)) {
      throw createForbiddenError("Refusing redirected .workboard directory");
    }
    if (i === boardIdx) {
      boardDir = current;
      const key = boardDir.toLowerCase();
      if (process.platform === "win32" && !securedWorkboardDirs.has(key)) {
        const sid = await getWindowsCurrentUserSid();
        if (sid) {
          const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
          const icacls = path.join(system32, "icacls.exe");
          await runSystemCommand(
            icacls,
            [boardDir, "/inheritance:r", "/grant:r", "*S-1-5-18:(OI)(CI)F", `*${sid}:(OI)(CI)F`, "/c"],
            system32,
          ).then(
            () => {
              securedWorkboardDirs.add(key);
            },
            () => {},
          );
        }
      }
    }
  }
}

/**
 * Verifies that `.workboard` and every ancestor directory of `filePath` under `.workboard`
 * are plain non-symlink directories inside the Work root and locks Windows NTFS ACLs.
 */
export async function ensurePrivateBoardDirectoryAcl(filePath: string): Promise<void> {
  const resolved = path.resolve(filePath);
  const info = await lstat(/* turbopackIgnore: true */ resolved).catch(() => null);
  if (info?.isSymbolicLink()) {
    throw createForbiddenError("Refusing redirected .workboard directory");
  }
  const isBoardDirTarget = path.basename(resolved).toLowerCase() === WORKBOARD_DIRECTORY;
  const targetDir = info?.isDirectory() || isBoardDirTarget ? resolved : path.dirname(resolved);
  await ensureSafeWorkboardDirectory(targetDir);
}
