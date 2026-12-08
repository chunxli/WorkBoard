import { NextRequest, NextResponse } from "next/server";
import { readdir, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { localHostFilesystemAllowedForRequest } from "@/lib/local-terminal-policy";
import { classifyDirectoryEntry } from "@/lib/fs-entry-kind";
import { isDisallowedUncPath, isProtectedHostSecretPath, stripWin32DevicePrefix } from "@/lib/native-runtime-paths";
import { getSessionUserId } from "@/lib/session";

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };

async function listWindowsDrives(): Promise<{ name: string; path: string }[]> {
  const drives: { name: string; path: string }[] = [];
  for (let code = 65; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    const drivePath = `${letter}:\\`;
    try {
      await access(drivePath);
      drives.push({ name: drivePath, path: drivePath });
    } catch {
      // Drive letter not in use; skip.
    }
  }
  return drives;
}

async function listRoots(): Promise<{ name: string; path: string }[]> {
  if (process.platform === "win32") return listWindowsDrives();
  return [{ name: "/", path: "/" }];
}

/**
 * Read-only local directory browser for the "Browse local folder" repo picker. This app is a
 * single-user localhost tool that already lets users type arbitrary local paths and clone
 * arbitrary git URLs, so exposing a read-only directory listing isn't a new privilege boundary.
 */
export async function GET(req: NextRequest) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  }
  if (!localHostFilesystemAllowedForRequest(req)) {
    return NextResponse.json(
      { error: "Local directory browsing is only available on loopback" },
      { status: 403, headers },
    );
  }

  const includeFiles = req.nextUrl.searchParams.get("includeFiles");
  if (includeFiles !== null && includeFiles !== "1") {
    return NextResponse.json({ error: "Invalid directory listing option" }, { status: 400, headers });
  }
  const requested = req.nextUrl.searchParams.get("path");
  if (requested && (isDisallowedUncPath(requested) || /[\u0000\r\n]/.test(requested))) {
    return NextResponse.json(
      { error: "UNC network paths are disabled by default" },
      { status: 400, headers },
    );
  }
  const roots = await listRoots();
  const current = requested ? path.resolve(/* turbopackIgnore: true */ stripWin32DevicePrefix(requested)) : os.homedir();
  if (requested && isDisallowedUncPath(current)) {
    return NextResponse.json(
      { error: "UNC network paths are disabled by default" },
      { status: 400, headers },
    );
  }
  if (isProtectedHostSecretPath(current)) {
    return NextResponse.json(
      { error: "Protected host secret directory cannot be browsed", current, roots },
      { status: 403, headers },
    );
  }

  try {
    const names = await readdir(current, { withFileTypes: true });
    const visibleNames = names.filter(
      (entry) => !isProtectedHostSecretPath(path.join(current, entry.name)),
    );
    const classified = await Promise.all(
      visibleNames.map(async (entry) => {
        const fullPath = path.join(current, entry.name);
        const kind = await classifyDirectoryEntry(fullPath, entry);
        return { name: entry.name, path: fullPath, kind };
      }),
    );
    const entries = classified
      .filter((item) => item.kind === "directory")
      .map((item) => ({ name: item.name, path: item.path }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const parentDir = path.dirname(current);
    return NextResponse.json({
      current,
      parent: parentDir !== current ? parentDir : null,
      entries,
      roots,
      ...(includeFiles === "1" ? {
        items: classified.map((item) => ({
          name: item.name,
          path: item.path,
          kind: item.kind === "directory" ? "directory" : item.kind === "file" ? "file" : "reference",
        })).sort((left, right) =>
          Number(right.kind === "directory") - Number(left.kind === "directory") ||
          left.name.localeCompare(right.name)),
      } : {}),
    }, { headers });
  } catch (err) {
    const parentDir = path.dirname(current);
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : "Failed to read directory",
        current,
        parent: parentDir !== current ? parentDir : null,
        entries: [],
        roots,
      },
      { status: 400, headers }
    );
  }
}
