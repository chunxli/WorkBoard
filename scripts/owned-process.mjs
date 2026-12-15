import { execFile } from "node:child_process";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

/** @param {import("node:child_process").ChildProcess} child
 *  @param {{ exitCode?: number }} [options]
 */
export async function stopOwnedProcess(child, options = {}) {
  const pid = child.pid;
  if (
    !Number.isInteger(pid) ||
    pid <= 0 ||
    pid > 0x7fff_ffff ||
    child.exitCode !== null ||
    child.signalCode !== null
  ) {
    return;
  }
  const rawExitCode = options?.exitCode;
  const rootExitCode =
    typeof rawExitCode === "number" &&
    Number.isInteger(rawExitCode) &&
    rawExitCode >= 0 &&
    rawExitCode <= 0xffff_ffff
      ? rawExitCode >>> 0
      : 1;
  if (process.platform === "win32") {
    const script = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WorkBoardWin32Stop {
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern IntPtr OpenProcess(uint dwDesiredAccess, bool bInheritHandle, uint dwProcessId);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool TerminateProcess(IntPtr hProcess, uint uExitCode);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern uint WaitForSingleObject(IntPtr hHandle, uint dwMilliseconds);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool GetProcessTimes(IntPtr hProcess, out long lpCreationTime, out long lpExitTime, out long lpKernelTime, out long lpUserTime);
  [DllImport("kernel32.dll", SetLastError = true)]
  public static extern bool CloseHandle(IntPtr hObject);
}
"@
$processes = @(Get-CimInstance Win32_Process)
$root = $processes | Where-Object { $_.ProcessId -eq ${pid} } | Select-Object -First 1
if (-not $root) { exit 0 }
$owned = [System.Collections.Generic.List[object]]::new()
function Add-OwnedChildren([int]$parentId) {
  foreach ($item in $processes) {
    if ($item.ParentProcessId -eq $parentId -and $null -ne $item.CreationDate -and $null -ne $root.CreationDate -and $item.CreationDate -ge $root.CreationDate) {
      Add-OwnedChildren ([int]$item.ProcessId)
      $owned.Add($item)
    }
  }
}
Add-OwnedChildren ${pid}
$owned.Add($root)
foreach ($item in $owned) {
  if ($null -eq $item.CreationDate) { continue }
  $targetPid = [uint32]$item.ProcessId
  $expectedFt = $item.CreationDate.ToUniversalTime().ToFileTimeUtc()
  # SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE
  $h = [WorkBoardWin32Stop]::OpenProcess(0x00101001, $false, $targetPid)
  if ($h -eq [IntPtr]::Zero) {
    $openErr = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    $remaining = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $item.ProcessId)
    if ($remaining -and $remaining.CreationDate -eq $item.CreationDate) {
      throw "Could not open process $($item.ProcessId) for termination (Win32 error $openErr)."
    }
    continue
  }
  try {
    if ([WorkBoardWin32Stop]::WaitForSingleObject($h, 0) -eq 0) { continue }
    $ct = 0L; $et = 0L; $kt = 0L; $ut = 0L
    if ([WorkBoardWin32Stop]::GetProcessTimes($h, [ref]$ct, [ref]$et, [ref]$kt, [ref]$ut)) {
      if ([Math]::Abs($expectedFt - $ct) -gt 1000000) { continue }
    } else {
      $current = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $item.ProcessId)
      if (-not $current -or $current.CreationDate -ne $item.CreationDate) { continue }
    }
    $code = if ($item.ProcessId -eq ${pid}) { [uint32]${rootExitCode} } else { [uint32]1 }
    # Call Win32 TerminateProcess directly: .NET Stop-Process treats a process deadlocked
    # in ExitProcess/DllMain (ExitCode != STILL_ACTIVE, handle still unsignaled) as HasExited
    # and silently skips termination.
    $ok = [WorkBoardWin32Stop]::TerminateProcess($h, $code)
    $termErr = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
    $wait = [WorkBoardWin32Stop]::WaitForSingleObject($h, 5000)
    if ($wait -ne 0) {
      throw "Process $($item.ProcessId) did not exit after TerminateProcess (ok=$ok, err=$termErr, wait=$wait)."
    }
  } finally {
    [void][WorkBoardWin32Stop]::CloseHandle($h)
  }
}
`;
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const system32 = path.join(systemRoot, "System32");
    const powerShellExe = path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    await new Promise((resolve, reject) => {
      execFile(powerShellExe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
        { cwd: system32, windowsHide: true, timeout: 15000 }, (error) => error ? reject(error) : resolve(undefined));
    });
    return;
  }

  /** @param {NodeJS.Signals | 0} signal */
  const signalGroup = (signal) => {
    try { process.kill(-pid, signal); return true; }
    catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
      throw error;
    }
  };
  if (!signalGroup("SIGTERM")) return;
  const deadline = Date.now() + 5000;
  while (signalGroup(0)) {
    if (Date.now() >= deadline) { signalGroup("SIGKILL"); return; }
    await sleep(50);
  }
}
