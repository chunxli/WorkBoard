import path from "node:path";

let cachedGitExecutable: string | null = null;

export function resolveGitExecutable(): string {
  if (process.platform !== "win32") return "git";
  if (cachedGitExecutable) return cachedGitExecutable;

  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const system32 = path.join(systemRoot, "System32");
  const proc = process as typeof process & {
    getBuiltinModule?: (id: string) => {
      execFileSync?: (file: string, args: string[], opts: Record<string, unknown>) => string;
      existsSync?: (p: string) => boolean;
    } | undefined;
  };
  const cp = proc.getBuiltinModule?.("node:child_process");
  const fsMod = proc.getBuiltinModule?.("node:fs");

  try {
    const out = cp?.execFileSync?.(path.join(system32, "where.exe"), ["git"], {
      cwd: system32,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const resolved = out
      ?.split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => path.isAbsolute(line) && /\.exe$/i.test(line));
    if (resolved) {
      cachedGitExecutable = resolved;
      return resolved;
    }
  } catch {
    // Fall back to standard installation directories below.
  }

  for (const candidate of [
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "cmd", "git.exe"),
    path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Git", "cmd", "git.exe"),
    path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Git", "cmd", "git.exe"),
  ]) {
    if (candidate && path.isAbsolute(candidate) && fsMod?.existsSync?.(candidate)) {
      cachedGitExecutable = candidate;
      return candidate;
    }
  }

  throw new Error("Git executable (git.exe) was not found on this Windows host.");
}

const ALLOWED_GIT_ENV_KEYS = new Set([
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "LANG",
  "LC_ALL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSH_AUTH_SOCK",
]);

export function buildMinimalGitEnvironment(
  overrides: Record<string, string | undefined> = {},
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: source.NODE_ENV ?? "production",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "http:https:ssh",
    GIT_ADVICE: "0",
  };
  for (const [key, value] of Object.entries(source)) {
    if (ALLOWED_GIT_ENV_KEYS.has(key) && value !== undefined) {
      env[key] = value;
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}
