import { execFile, type ChildProcess } from "node:child_process";
import path from "node:path";
import { stopOwnedProcess } from "../../scripts/owned-process.mjs";

// Windows FILETIME stays a string so its 100-nanosecond precision is not lost.
export const WINDOWS_PROCESS_START_TIME = /^[1-9]\d{0,18}$/;

export interface LiveProcessIdentity {
  pid: number;
  name: string | null;
  startTimeMs: number | null;
}

const ALLOWED_COPILOT_LOCK_HOLDER_NAMES = new Set([
  "copilot",
  "copilot-cli",
  "copilot-runtime",
  "node",
  "nodejs",
  "bun",
  "deno",
]);

export function isPotentialCopilotLockHolderName(processName: string): boolean {
  const normalized = path.basename(processName.trim().replaceAll("\\", "/"))
    .toLowerCase()
    .replace(/\.exe$/i, "");
  if (!normalized) return true;
  return ALLOWED_COPILOT_LOCK_HOLDER_NAMES.has(normalized) || normalized.startsWith("copilot-");
}

export function parsePosixPsElapsedMs(etime: string): number | null {
  const trimmed = etime.trim();
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(trimmed);
  if (!match) return null;
  const days = match[1] ? Number(match[1]) : 0;
  const hours = match[2] ? Number(match[2]) : 0;
  const minutes = Number(match[3]);
  const seconds = Number(match[4]);
  if (![days, hours, minutes, seconds].every(Number.isFinite)) return null;
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1_000;
}

export async function readLiveProcessIdentity(pid: number): Promise<LiveProcessIdentity | null> {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fff_ffff) return null;
  if (pid === process.pid) {
    return {
      pid,
      name: path.basename(process.execPath),
      startTimeMs: Date.now() - Math.floor(process.uptime() * 1_000),
    };
  }
  if (process.platform === "win32") {
    const script = `
      $ErrorActionPreference = 'Stop'
      try { $item = [Diagnostics.Process]::GetProcessById(${pid}) }
      catch [ArgumentException] { [Console]::Write('missing'); exit 0 }
      try {
        if ($item.HasExited) { [Console]::Write('missing') }
        else {
          $ms = [DateTimeOffset]::new($item.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
          [Console]::Write("$ms\`n$($item.ProcessName)")
        }
      }
      catch [InvalidOperationException] {
        if ($item.HasExited) { [Console]::Write('missing') } else { throw }
      }
      finally { $item.Dispose() }
    `;
    const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    const powerShellExe = path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        powerShellExe,
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
        { cwd: system32, windowsHide: true, timeout: 10_000 },
        (error, stdout) => (error ? reject(error) : resolve(stdout.trim())),
      );
    });
    if (output === "missing") return null;
    const [rawMs, ...nameLines] = output.split(/\r?\n/);
    const startTimeMs = Number(rawMs?.trim());
    const name = nameLines.join(" ").trim() || null;
    if (!Number.isFinite(startTimeMs) || startTimeMs <= 0) {
      throw new Error("Windows returned an invalid process identity.");
    }
    return { pid, name, startTimeMs };
  }
  if (process.platform === "linux" || process.platform === "darwin") {
    const output = await new Promise<string | null>((resolve, reject) => {
      execFile(
        "ps",
        ["-p", String(pid), "-o", "etime=,comm="],
        { env: { ...process.env, LC_ALL: "C" }, windowsHide: true, timeout: 5_000 },
        (error, stdout) => {
          if (error) {
            const exitCode = typeof error.code === "number" ? error.code : null;
            if (exitCode === 1 && !stdout.trim()) return resolve(null);
            return reject(error);
          }
          resolve(stdout.trim());
        },
      );
    });
    if (!output) return null;
    const firstLine = output.split(/\r?\n/)[0]?.trim() ?? "";
    const match = /^(\S+)\s+(.+)$/.exec(firstLine);
    if (!match) return { pid, name: null, startTimeMs: null };
    const elapsedMs = parsePosixPsElapsedMs(match[1]);
    return {
      pid,
      name: match[2].trim() || null,
      startTimeMs: elapsedMs === null ? null : Date.now() - elapsedMs,
    };
  }
  return { pid, name: null, startTimeMs: null };
}

export async function readWindowsProcessStartTime(pid: number): Promise<string | null> {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fff_ffff) throw new Error("Invalid Windows process ID.");
  if (process.platform !== "win32") throw new Error("Windows process identity is unavailable on this host.");
  const script = `
    $ErrorActionPreference = 'Stop'
    try { $item = [Diagnostics.Process]::GetProcessById(${pid}) }
    catch [ArgumentException] { [Console]::Write('missing'); exit 0 }
    try {
      if ($item.HasExited) { [Console]::Write('missing') }
      else { [Console]::Write($item.StartTime.ToUniversalTime().ToFileTimeUtc().ToString([Globalization.CultureInfo]::InvariantCulture)) }
    }
    catch [InvalidOperationException] {
      if ($item.HasExited) { [Console]::Write('missing') } else { throw }
    }
    finally { $item.Dispose() }
  `;
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const powerShellExe = path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
  const value = await new Promise<string>((resolve, reject) => {
    execFile(powerShellExe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
      { cwd: system32, windowsHide: true, timeout: 10_000 }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
  });
  if (value === "missing") return null;
  if (!WINDOWS_PROCESS_START_TIME.test(value)) throw new Error("Windows returned an invalid process identity.");
  return value;
}

export async function windowsProcessMatchesStartTime(pid: number, expected: string): Promise<boolean> {
  if (!WINDOWS_PROCESS_START_TIME.test(expected)) throw new Error("Invalid Windows process creation identity.");
  return await readWindowsProcessStartTime(pid) === expected;
}

export class CopilotProcessStopError extends Error {
  constructor(cause: unknown) {
    super("Could not stop the native Copilot process tree.", { cause });
    this.name = "CopilotProcessStopError";
  }
}

export async function stopCopilotProcess(child: ChildProcess): Promise<void> {
  try {
    await stopOwnedProcess(child);
  } catch (error) {
    throw new CopilotProcessStopError(error);
  }
}
