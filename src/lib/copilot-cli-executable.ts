import { execFileSync } from "node:child_process";
import path from "node:path";

export function resolveCopilotCliExecutable(): string {
  const isWindows = process.platform === "win32";
  const system32 = isWindows ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32") : undefined;
  const resolver = isWindows ? path.join(system32!, "where.exe") : "which";
  const result = execFileSync(resolver, ["copilot"], {
    ...(system32 ? { cwd: system32 } : {}),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const candidates = result.split(/\r?\n/).map((candidate) => candidate.trim()).filter(Boolean);
  const executable = isWindows
    ? candidates.find((candidate) => path.isAbsolute(candidate) && /\.(exe|com)$/i.test(candidate)) ??
      candidates.find((candidate) => path.isAbsolute(candidate) && !/\.(cmd|bat|ps1|lnk|js|mjs|cjs)$/i.test(candidate))
    : candidates[0];
  if (!executable) {
    throw new Error("Copilot CLI has no directly spawnable executable on PATH; install the CLI executable rather than a shell wrapper.");
  }
  return executable;
}
