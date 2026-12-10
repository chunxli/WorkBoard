import { spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";

export type DisplayAwakeMode = "true" | "ac-only" | "false";
export type KeepAwakeMode = "idle" | "active";

interface KeepAwakeGlobalState {
  enabled: boolean;
  activeRuns: number;
  process: ChildProcess | null;
  lastSpawnAt: number;
  lastModeSent: KeepAwakeMode | null;
}

const RESPAWN_COOLDOWN_MS = 10_000;

const globalForKeepAwake = globalThis as typeof globalThis & {
  workboardKeepAwake?: KeepAwakeGlobalState;
};

function getState(): KeepAwakeGlobalState {
  if (!globalForKeepAwake.workboardKeepAwake) {
    globalForKeepAwake.workboardKeepAwake = {
      enabled: false,
      activeRuns: 0,
      process: null,
      lastSpawnAt: 0,
      lastModeSent: null,
    };
  }
  return globalForKeepAwake.workboardKeepAwake;
}

export function resolveDisplayAwakeMode(
  raw: string | undefined = process.env.CODEBOARD_KEEP_DISPLAY_AWAKE_DURING_RUNS,
): DisplayAwakeMode {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "off") return "false";
  if (normalized === "ac-only" || normalized === "ac") return "ac-only";
  return "true";
}

export function buildWindowsKeepAwakeScript(options: {
  parentPid: number;
  displayMode: DisplayAwakeMode;
  initialMode: KeepAwakeMode;
  lowBatteryThresholdPercent?: number;
}): string {
  const lowBattery = options.lowBatteryThresholdPercent ?? 15;
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "Add-Type -TypeDefinition @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class WorkBoardPower {",
    "  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]",
    "  public struct REASON_CONTEXT {",
    "    public uint Version;",
    "    public uint Flags;",
    "    [MarshalAs(UnmanagedType.LPWStr)]",
    "    public string SimpleReasonString;",
    "  }",
    "  [StructLayout(LayoutKind.Sequential)]",
    "  public struct SYSTEM_POWER_STATUS {",
    "    public byte ACLineStatus;",
    "    public byte BatteryFlag;",
    "    public byte BatteryLifePercent;",
    "    public byte SystemStatusFlag;",
    "    public uint BatteryLifeTime;",
    "    public uint BatteryFullLifeTime;",
    "  }",
    "  [DllImport(\"kernel32.dll\", SetLastError = true, CharSet = CharSet.Unicode)]",
    "  public static extern IntPtr PowerCreateRequest(ref REASON_CONTEXT Context);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  [return: MarshalAs(UnmanagedType.Bool)]",
    "  public static extern bool PowerSetRequest(IntPtr PowerRequest, int RequestType);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  [return: MarshalAs(UnmanagedType.Bool)]",
    "  public static extern bool PowerClearRequest(IntPtr PowerRequest, int RequestType);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  [return: MarshalAs(UnmanagedType.Bool)]",
    "  public static extern bool CloseHandle(IntPtr hObject);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)]",
    "  [return: MarshalAs(UnmanagedType.Bool)]",
    "  public static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS status);",
    "  [DllImport(\"kernel32.dll\")]",
    "  public static extern uint SetThreadExecutionState(uint flags);",
    "}",
    "'@",
    `$parentPid = ${Math.trunc(options.parentPid)}`,
    `$displayMode = '${options.displayMode}'`,
    `$mode = '${options.initialMode}'`,
    `$lowBatteryThreshold = ${Math.trunc(lowBattery)}`,
    "$parent = $null",
    "try { $parent = [Diagnostics.Process]::GetProcessById($parentPid) } catch [ArgumentException] { exit 0 }",
    "$ctx = New-Object WorkBoardPower+REASON_CONTEXT",
    "$ctx.Version = 0",
    "$ctx.Flags = 1",
    "$ctx.SimpleReasonString = 'Work Board active Copilot run'",
    "$handle = [WorkBoardPower]::PowerCreateRequest([ref]$ctx)",
    "if ($handle -eq [IntPtr](-1)) { $handle = [IntPtr]::Zero }",
    "$state = @{ Display = $false; System = $false; Execution = $false; ExecState = [uint32]0 }",
    "function Set-PowerReq([int]$reqType, [string]$key, [bool]$want) {",
    "  if ($handle -eq [IntPtr]::Zero) { return }",
    "  if ($want -and -not $state[$key]) {",
    "    if ([WorkBoardPower]::PowerSetRequest($handle, $reqType)) { $state[$key] = $true }",
    "  } elseif (-not $want -and $state[$key]) {",
    "    if ([WorkBoardPower]::PowerClearRequest($handle, $reqType)) { $state[$key] = $false }",
    "  }",
    "}",
    "function Get-PowerInfo {",
    "  $ps = New-Object WorkBoardPower+SYSTEM_POWER_STATUS",
    "  if (-not [WorkBoardPower]::GetSystemPowerStatus([ref]$ps)) {",
    "    return @{ OnBattery = $false; LowBattery = $false }",
    "  }",
    "  $onBattery = ($ps.ACLineStatus -eq 0)",
    "  $lowBattery = ($onBattery -and $ps.BatteryLifePercent -le $lowBatteryThreshold -and $ps.BatteryLifePercent -ne 255)",
    "  return @{ OnBattery = $onBattery; LowBattery = $lowBattery }",
    "}",
    "function Apply-PowerState([string]$currentMode) {",
    "  $power = Get-PowerInfo",
    "  $isActive = ($currentMode -eq 'active')",
    "  $wantDisplay = $false",
    "  $wantSystem = $false",
    "  $wantExecution = $false",
    "  if ($isActive) {",
    "    $wantSystem = $true",
    "    $wantExecution = $true",
    "    if ($displayMode -eq 'true') { $wantDisplay = (-not $power.LowBattery) }",
    "    elseif ($displayMode -eq 'ac-only') { $wantDisplay = (-not $power.OnBattery) }",
    "  } else {",
    "    # When idle, hold system-required only on AC power so battery devices enter Modern Standby cleanly.",
    "    $wantSystem = (-not $power.OnBattery)",
    "  }",
    "  Set-PowerReq 0 'Display' $wantDisplay",
    "  Set-PowerReq 1 'System' $wantSystem",
    "  Set-PowerReq 3 'Execution' $wantExecution",
    "  [uint32]$flags = 2147483648",
    "  if ($wantSystem) { $flags += 1 }",
    "  if ($wantDisplay) { $flags += 2 }",
    "  if ($flags -ne $state['ExecState']) {",
    "    [void][WorkBoardPower]::SetThreadExecutionState($flags)",
    "    $state['ExecState'] = $flags",
    "  }",
    "}",
    "try {",
    "  Apply-PowerState $mode",
    "  $readTask = [Console]::In.ReadLineAsync()",
    "  $ticks = 0",
    "  while ($true) {",
    "    if ($readTask.Wait(1000)) {",
    "      $line = $readTask.Result",
    "      if ($null -eq $line) { break }",
    "      $cmd = $line.Trim().ToLowerInvariant()",
    "      if ($cmd -eq 'exit') { break }",
    "      if ($cmd -eq 'active' -or $cmd -eq 'idle') {",
    "        $mode = $cmd",
    "        Apply-PowerState $mode",
    "        $ticks = 0",
    "      }",
    "      $readTask = [Console]::In.ReadLineAsync()",
    "    }",
    "    if ($null -ne $parent -and $parent.HasExited) { break }",
    "    $ticks++",
    "    if ($ticks -ge 30) {",
    "      $ticks = 0",
    "      Apply-PowerState $mode",
    "    }",
    "  }",
    "} finally {",
    "  Set-PowerReq 0 'Display' $false",
    "  Set-PowerReq 1 'System' $false",
    "  Set-PowerReq 3 'Execution' $false",
    "  [void][WorkBoardPower]::SetThreadExecutionState([uint32]2147483648)",
    "  if ($handle -ne [IntPtr]::Zero) { [void][WorkBoardPower]::CloseHandle($handle) }",
    "  if ($null -ne $parent) { $parent.Dispose() }",
    "}",
  ].join("\r\n");
}

function encodePowerShellCommand(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

function desiredMode(state: KeepAwakeGlobalState): KeepAwakeMode {
  return state.activeRuns > 0 ? "active" : "idle";
}

function sendModeToWindowsHelper(state: KeepAwakeGlobalState, mode: KeepAwakeMode): void {
  const child = state.process;
  if (!child?.stdin || child.stdin.destroyed || !child.stdin.writable) return;
  if (state.lastModeSent === mode) return;
  state.lastModeSent = mode;
  child.stdin.write(`${mode}\n`);
}

function startWindowsKeepAwakeHelper(state: KeepAwakeGlobalState, logStartup: boolean): void {
  const now = Date.now();
  if (state.process) return;
  if (!logStartup && now - state.lastSpawnAt < RESPAWN_COOLDOWN_MS) return;
  state.lastSpawnAt = now;

  const displayMode = resolveDisplayAwakeMode();
  const initialMode = desiredMode(state);
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const script = buildWindowsKeepAwakeScript({
    parentPid: process.pid,
    displayMode,
    initialMode,
  });

  const child = spawn(
    path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encodePowerShellCommand(script)],
    { cwd: system32, stdio: ["pipe", "ignore", "ignore"], windowsHide: true },
  );
  child.stdin?.on("error", () => {});
  child.on("error", handleStartError);
  child.on("exit", () => {
    if (state.process === child) {
      state.process = null;
      state.lastModeSent = null;
    }
  });
  state.process = child;
  state.lastModeSent = initialMode;

  if (logStartup) {
    console.log(
      `[keep-awake] Windows Modern Standby sleep prevention active (display during active runs: ${displayMode}).`,
    );
  }
}

export function preventSystemSleep(): void {
  const state = getState();
  if (process.env.CODEBOARD_PREVENT_SLEEP === "false") return;
  if (state.enabled && state.process) return;
  state.enabled = true;

  const platform = os.platform();
  if (platform === "win32") {
    startWindowsKeepAwakeHelper(state, true);
    return;
  }

  if (platform === "darwin") {
    const child = spawn("caffeinate", ["-dims", "-w", String(process.pid)], { stdio: "ignore" });
    child.on("error", handleStartError);
    child.on("exit", () => {
      if (state.process === child) {
        state.process = null;
        state.lastModeSent = null;
      }
    });
    state.process = child;
    console.log("[keep-awake] caffeinate running — the machine won't sleep while this server is up.");
    return;
  }

  console.log(`[keep-awake] not supported on ${platform}; the machine may sleep and pause scheduled runs.`);
}

/**
 * Acquires an active-run keep-awake hold while a Work or Automation Run is executing.
 * On Windows Modern Standby devices, holding at least one active Run elevates the power request
 * to prevent idle display-off from triggering S0 standby and suspending child CLI/MCP processes,
 * and automatically returns to idle power state once all active Runs complete.
 */
export function acquireActiveRunKeepAwake(): () => void {
  const state = getState();
  state.activeRuns += 1;

  if (state.enabled && os.platform() === "win32" && process.env.CODEBOARD_PREVENT_SLEEP !== "false") {
    if (!state.process) {
      startWindowsKeepAwakeHelper(state, false);
    } else {
      sendModeToWindowsHelper(state, "active");
    }
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    state.activeRuns = Math.max(0, state.activeRuns - 1);
    if (state.enabled && os.platform() === "win32" && state.process && state.activeRuns === 0) {
      sendModeToWindowsHelper(state, "idle");
    }
  };
}

export function getKeepAwakeStateForTests(): {
  enabled: boolean;
  activeRuns: number;
  mode: KeepAwakeMode;
  hasProcess: boolean;
} {
  const state = getState();
  return {
    enabled: state.enabled,
    activeRuns: state.activeRuns,
    mode: desiredMode(state),
    hasProcess: state.process !== null,
  };
}

export function resetKeepAwakeForTests(): void {
  const state = getState();
  if (state.process) {
    try {
      state.process.stdin?.end("exit\n");
    } catch {}
    try {
      state.process.kill();
    } catch {}
  }
  state.enabled = false;
  state.activeRuns = 0;
  state.process = null;
  state.lastSpawnAt = 0;
  state.lastModeSent = null;
}

function handleStartError(err: Error): void {
  console.error("[keep-awake] failed to start:", err.message);
  const state = getState();
  state.process = null;
  state.lastModeSent = null;
}

