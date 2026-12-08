import type { Dirent } from "node:fs";
import { lstat } from "node:fs/promises";

export type ClassifiedEntryKind = "directory" | "file" | "symlink" | "other";

/**
 * Classifies a `readdir(..., { withFileTypes: true })` entry accurately on Windows.
 *
 * On Windows, libuv treats NTFS Cloud Files reparse points (such as OneDrive Files
 * On-Demand folders like `OneDrive - Microsoft` and cloud-placeholder files) as
 * `dirent.isSymbolicLink() === true` with `dirent.isDirectory() === false`.
 * Re-checking only those entries via `lstat()` distinguishes real symlinks/junctions
 * (`lstat.isSymbolicLink() === true`) from regular cloud-backed directories and files
 * without adding extra syscalls for ordinary entries.
 */
export async function classifyDirectoryEntry(
  fullPath: string,
  entry: Pick<Dirent, "isDirectory" | "isFile" | "isSymbolicLink">,
): Promise<ClassifiedEntryKind> {
  if (!entry.isSymbolicLink()) {
    if (entry.isDirectory()) return "directory";
    if (entry.isFile()) return "file";
    return "other";
  }
  const info = await lstat(/* turbopackIgnore: true */ fullPath).catch(() => null);
  if (!info || info.isSymbolicLink()) return "symlink";
  if (info.isDirectory()) return "directory";
  if (info.isFile()) return "file";
  return "other";
}
