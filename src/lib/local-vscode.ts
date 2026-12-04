import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";
import { resolveExplorerDirectory } from "@/lib/local-explorer";

async function fileExists(candidate: string): Promise<boolean> {
  try {
    await access(candidate);
    return true;
  } catch {
    return false;
  }
}

export async function resolveVSCodeExecutable(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const configured = env.WORKBOARD_VSCODE_EXECUTABLE?.trim();
  if (configured && (await fileExists(configured))) {
    return path.resolve(configured);
  }

  const candidates: string[] = [];
  for (const rawDir of (env.PATH ?? "").split(path.delimiter)) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, "");
    if (!dir) continue;
    candidates.push(
      path.join(dir, "Code.exe"),
      path.resolve(dir, "..", "Code.exe"),
      path.join(dir, "Code - Insiders.exe"),
      path.resolve(dir, "..", "Code - Insiders.exe"),
    );
  }

  if (env.LOCALAPPDATA) {
    candidates.push(
      path.join(env.LOCALAPPDATA, "Programs", "Microsoft VS Code", "Code.exe"),
      path.join(env.LOCALAPPDATA, "Programs", "Microsoft VS Code Insiders", "Code - Insiders.exe"),
    );
  }
  if (env.ProgramFiles) {
    candidates.push(
      path.join(env.ProgramFiles, "Microsoft VS Code", "Code.exe"),
      path.join(env.ProgramFiles, "Microsoft VS Code Insiders", "Code - Insiders.exe"),
    );
  }
  if (env["ProgramFiles(x86)"]) {
    candidates.push(path.join(env["ProgramFiles(x86)"], "Microsoft VS Code", "Code.exe"));
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    const normalized = candidate.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    if (await fileExists(candidate)) {
      return candidate;
    }
  }

  throw new Error("Visual Studio Code (Code.exe) could not be found");
}

export async function openDirectoryInVSCode(directoryPath: string): Promise<void> {
  if (process.platform !== "win32") throw new Error("Visual Studio Code is only available on Windows");
  const resolved = await resolveExplorerDirectory(directoryPath);
  const executable = await resolveVSCodeExecutable();
  const child = spawn(executable, [resolved], {
    detached: true,
    stdio: "ignore",
    shell: false,
    windowsHide: false,
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
}
