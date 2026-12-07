import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { createTwoFilesPatch } from "diff";
import { isPrivateRuntimePath, isProtectedHostSecretPath } from "@/lib/native-runtime-paths";
import { assertNotSymlinkFile, ensureSafeWorkboardDirectory } from "@/lib/workboard-acl";

const TEXT_CAPTURE_LIMIT = 1024 * 1024;
const IGNORED_DIRECTORY_NAMES = new Set([
  ".git",
  ".next",
  ".nuxt",
  ".output",
  ".turbo",
  ".venv",
  ".workboard",
  "__pycache__",
  "coverage",
  "node_modules",
]);

function isIgnoredSnapshotPath(relativePath: string): boolean {
  return relativePath
    .split("/")
    .some((segment) => IGNORED_DIRECTORY_NAMES.has(segment.toLowerCase()));
}

export function isSensitiveSnapshotPath(relativePath: string): boolean {
  const base = path.posix.basename(relativePath.replaceAll("\\", "/")).toLowerCase();
  if (
    base === ".env" ||
    (base.startsWith(".env.") &&
      base !== ".env.example" &&
      base !== ".env.sample" &&
      base !== ".env.template")
  ) {
    return true;
  }
  if (
    base === "id_rsa" ||
    base === "id_ed25519" ||
    base === "id_ecdsa" ||
    /\.(?:pem|key|pfx|p12|kdbx|jks|keystore|db|db-wal|db-shm|db-journal|sqlite|sqlite3)$/i.test(base)
  ) {
    return true;
  }
  return false;
}

interface DirectorySnapshotEntry {
  kind: "file" | "symlink";
  size: number;
  sha256: string;
  text?: string;
  mtimeMs?: number;
}

export interface DirectorySnapshot {
  schemaVersion: 1;
  capturedAtMs?: number;
  entries: Record<string, DirectorySnapshotEntry>;
}

export interface DirectorySnapshotProgress {
  filesScanned: number;
  bytesRead: number;
}

function hashFile(filePath: string, onBytes?: (length: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => {
      hash.update(chunk);
      try { onBytes?.(typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length); }
      catch (error) {
        stream.destroy(error instanceof Error ? error : new Error("Cannot report snapshot progress.", { cause: error }));
      }
    });
    stream.once("error", reject);
    stream.once("end", () => resolve(hash.digest("hex")));
  });
}

function decodeText(content: Buffer): string | undefined {
  if (content.includes(0)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return undefined;
  }
}

export async function captureDirectorySnapshot(
  rootPath: string,
  previous?: DirectorySnapshot,
  onProgress?: (progress: DirectorySnapshotProgress) => void,
): Promise<DirectorySnapshot> {
  const entries: Record<string, DirectorySnapshotEntry> = {};
  let filesScanned = 0;
  let bytesRead = 0;
  let lastReport = -Infinity;
  const report = (force = false) => {
    if (!onProgress) return;
    const now = performance.now();
    if (!force && now - lastReport < 250) return;
    lastReport = now;
    onProgress({ filesScanned, bytesRead });
  };
  const recordBytes = onProgress ? (length: number) => {
    bytesRead += length;
    report();
  } : undefined;

  async function visit(directoryPath: string, relativeDirectory: string): Promise<void> {
    const children = await readdir(directoryPath, { withFileTypes: true });
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      if (child.isDirectory() && IGNORED_DIRECTORY_NAMES.has(child.name.toLowerCase())) continue;
      const absolutePath = path.join(directoryPath, child.name);
      if (isPrivateRuntimePath(absolutePath) || isProtectedHostSecretPath(absolutePath)) continue;
      const relativePath = path.join(relativeDirectory, child.name).replaceAll("\\", "/");
      const info = await lstat(absolutePath).catch(() => null);
      if (!info) continue;
      if (info.isSymbolicLink()) {
        const target = await readlink(absolutePath);
        entries[relativePath] = {
          kind: "symlink",
          size: Buffer.byteLength(target),
          sha256: createHash("sha256").update(target).digest("hex"),
          text: target,
        };
      } else if (info.isDirectory()) {
        await visit(absolutePath, relativePath);
      } else if (info.isFile()) {
        const prior = previous?.entries[relativePath];
        const unchanged = prior?.kind === "file" && prior.size === info.size && (
          prior.mtimeMs !== undefined
            ? prior.mtimeMs === info.mtimeMs
            : previous?.capturedAtMs !== undefined && info.mtimeMs <= previous.capturedAtMs
        );
        if (unchanged) {
          entries[relativePath] = {
            ...prior,
            mtimeMs: info.mtimeMs,
          };
          continue;
        }
        const entry: DirectorySnapshotEntry = {
          kind: "file",
          size: info.size,
          sha256: await hashFile(absolutePath, recordBytes),
          mtimeMs: info.mtimeMs,
        };
        if (info.size <= TEXT_CAPTURE_LIMIT && !isSensitiveSnapshotPath(relativePath)) {
          entry.text = decodeText(await readFile(absolutePath));
        }
        entries[relativePath] = entry;
        if (onProgress) {
          filesScanned++;
          report();
        }
      }
    }
  }

  report();
  await visit(rootPath, "");
  report(true);
  return { schemaVersion: 1, capturedAtMs: Date.now(), entries };
}

function displayPath(relativePath: string, side: "a" | "b", exists: boolean): string {
  return exists ? `${side}/${relativePath}` : "/dev/null";
}

export function createDirectorySnapshotDiff(
  before: DirectorySnapshot,
  after: DirectorySnapshot
): string {
  const paths = [...new Set([...Object.keys(before.entries), ...Object.keys(after.entries)])]
    .filter((relativePath) => !isIgnoredSnapshotPath(relativePath))
    .sort();
  const patches: string[] = [];
  for (const relativePath of paths) {
    const previous = before.entries[relativePath];
    const current = after.entries[relativePath];
    if (previous?.sha256 === current?.sha256 && previous?.kind === current?.kind) continue;

    if ((!previous || previous.text !== undefined) && (!current || current.text !== undefined)) {
      patches.push(
        createTwoFilesPatch(
          displayPath(relativePath, "a", Boolean(previous)),
          displayPath(relativePath, "b", Boolean(current)),
          previous?.text ?? "",
          current?.text ?? "",
          previous?.sha256 ?? "new file",
          current?.sha256 ?? "deleted file",
          { context: 3 }
        )
      );
    } else {
      patches.push(
        [
          `diff --workboard ${displayPath(relativePath, "a", Boolean(previous))} ${displayPath(relativePath, "b", Boolean(current))}`,
          `Binary or large file changed: ${previous?.sha256 ?? "missing"} -> ${current?.sha256 ?? "missing"}`,
          "",
        ].join("\n")
      );
    }
  }
  return patches.join("\n");
}

export function getDirectorySnapshotPath(workDirectory: string, runId: string): string {
  return path.join(workDirectory, ".workboard", "tmp", "run-snapshots", `${runId}.json`);
}

export async function writeDirectorySnapshot(
  filePath: string,
  snapshot: DirectorySnapshot
): Promise<void> {
  await ensureSafeWorkboardDirectory(path.dirname(filePath));
  await assertNotSymlinkFile(filePath);
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(snapshot)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function readDirectorySnapshot(filePath: string): Promise<DirectorySnapshot> {
  const [content, fileInfo] = await Promise.all([readFile(filePath, "utf8"), lstat(filePath)]);
  const snapshot = JSON.parse(content) as DirectorySnapshot;
  snapshot.capturedAtMs ??= fileInfo.mtimeMs;
  return snapshot;
}

export async function removeDirectorySnapshot(filePath: string): Promise<void> {
  await rm(filePath, { force: true });
}