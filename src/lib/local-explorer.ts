import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import path from "node:path";
import { isDisallowedUncPath, isProtectedHostSecretPath, stripWin32DevicePrefix } from "@/lib/native-runtime-paths";

export async function resolveExplorerDirectory(directoryPath: string): Promise<string> {
  const trimmed = directoryPath.trim();
  if (!trimmed || /[\u0000\r\n]/.test(trimmed)) {
    throw new Error("Invalid directory path");
  }
  if (isDisallowedUncPath(trimmed)) {
    throw new Error("UNC network paths are disabled by default");
  }
  const resolved = path.resolve(stripWin32DevicePrefix(trimmed));
  if (isDisallowedUncPath(resolved)) {
    throw new Error("UNC network paths are disabled by default");
  }
  if (isProtectedHostSecretPath(resolved)) {
    throw new Error("Protected host secret directory cannot be opened");
  }
  const info = await stat(resolved).catch(() => null);
  if (!info?.isDirectory()) throw new Error("Directory does not exist");
  return resolved;
}

export async function openDirectoryInExplorer(directoryPath: string): Promise<void> {
  if (process.platform !== "win32") throw new Error("Windows Explorer is only available on Windows");
  const resolved = await resolveExplorerDirectory(directoryPath);
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const child = spawn(path.join(systemRoot, "explorer.exe"), [resolved], {
    cwd: systemRoot,
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
}