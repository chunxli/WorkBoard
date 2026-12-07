import * as childProcess from "node:child_process";
import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type {
  CaseIqCredentialManagerAutoCleanup,
  CaseIqCredentialManagerCleanup,
  CaseIqCredentialManagerStatus,
} from "@/lib/caseiq-options";

export const CREDENTIAL_STALE_MAX_AGE_DAYS = 7;
export const CREDENTIAL_QUOTA_WARNING_BYTES = 300_000;
export const CREDENTIAL_QUOTA_WARNING_COUNT = 200;
export const CREDENTIAL_AUTO_TRIM_BYTES = 220_000;
export const CREDENTIAL_AUTO_TRIM_COUNT = 165;
export const CREDENTIAL_TARGET_LOW_BYTES = 125_000;
export const CREDENTIAL_TARGET_LOW_COUNT = 100;
export const CREDENTIAL_PROTECTED_RECENT_GROUPS = 14;
export const CREDENTIAL_PROTECTED_RECENT_MINUTES = 10;
export const CREDENTIAL_MAINTENANCE_INTERVAL_MS = 3 * 60_000;
const CREDENTIAL_CACHE_TTL_MS = 20_000;
const MAX_SESSION_LOG_TAIL_BYTES = 256 * 1024;
const MAX_SCANNED_LOG_FILES = 6;

const COPILOT_CREDENTIAL_CHUNK_MATCH = /^copilot-keychain-chunk\.([a-f0-9]+)\.([a-f0-9]+)\.\d+$/;
const COPILOT_MCP_OAUTH_MATCH = /^([a-f0-9]{64})\.copilot-mcp-oauth$/;

export function extractCopilotMcpGroupKey(targetName: string, credType: number): string | null {
  if (credType !== 1 || !targetName) return null;
  const chunk = COPILOT_CREDENTIAL_CHUNK_MATCH.exec(targetName);
  if (chunk) return `chunk:${chunk[1]}.${chunk[2]}`;
  const oauth = COPILOT_MCP_OAUTH_MATCH.exec(targetName);
  if (oauth) return `oauth:${oauth[1]}`;
  return null;
}

export function isStaleEligibleCopilotMcpTarget(targetName: string, credType: number): boolean {
  return extractCopilotMcpGroupKey(targetName, credType) !== null;
}

export interface CredentialMetadataEntry {
  targetName: string;
  credType: number;
  sizeBytes: number;
  lastWrittenMs: number;
}

export interface CredentialCompactionPlan {
  deleteTargets: string[];
  deletedCount: number;
  freedBytes: number;
  remainingCount: number;
  remainingBytes: number;
  staleCopilotCount: number;
  staleCopilotBytes: number;
  reclaimableCopilotCount: number;
  reclaimableCopilotBytes: number;
}

export function planCopilotCredentialCompaction(
  entries: readonly CredentialMetadataEntry[],
  options: {
    mode: "inspect" | "auto" | "manual";
    nowMs?: number;
    maxAgeDays?: number;
    forceWatermarkTrim?: boolean;
    protectedGroups?: number;
    protectedRecentMinutes?: number;
  },
): CredentialCompactionPlan {
  const nowMs = options.nowMs ?? Date.now();
  const maxAgeDays = options.maxAgeDays ?? CREDENTIAL_STALE_MAX_AGE_DAYS;
  const protectedGroups = options.protectedGroups ?? CREDENTIAL_PROTECTED_RECENT_GROUPS;
  const protectedRecentMinutes = options.protectedRecentMinutes ?? CREDENTIAL_PROTECTED_RECENT_MINUTES;
  const staleCutoffMs = nowMs - maxAgeDays * 86_400_000;
  const recentGraceCutoffMs = nowMs - protectedRecentMinutes * 60_000;

  interface GroupBucket {
    key: string;
    newestMs: number;
    totalBytes: number;
    items: CredentialMetadataEntry[];
  }

  let initialCount = 0;
  let initialBytes = 0;
  const groups = new Map<string, GroupBucket>();

  for (const entry of entries) {
    initialCount += 1;
    initialBytes += entry.sizeBytes;
    const key = extractCopilotMcpGroupKey(entry.targetName, entry.credType);
    if (!key) continue;
    const existing = groups.get(key);
    if (existing) {
      existing.items.push(entry);
      existing.totalBytes += entry.sizeBytes;
      if (entry.lastWrittenMs > existing.newestMs) existing.newestMs = entry.lastWrittenMs;
    } else {
      groups.set(key, {
        key,
        newestMs: entry.lastWrittenMs,
        totalBytes: entry.sizeBytes,
        items: [entry],
      });
    }
  }

  const newestFirst = [...groups.values()].sort(
    (left, right) => right.newestMs - left.newestMs || left.key.localeCompare(right.key),
  );

  const selectedGroups = new Set<string>();
  let projectedCount = initialCount;
  let projectedBytes = initialBytes;

  const isProtectedActive = (group: GroupBucket, rankFromNewest: number) =>
    rankFromNewest < protectedGroups && group.newestMs >= staleCutoffMs;

  if (options.mode === "manual") {
    for (let index = newestFirst.length - 1; index >= 0; index--) {
      const group = newestFirst[index];
      if (isProtectedActive(group, index)) continue;
      selectedGroups.add(group.key);
      projectedCount -= group.items.length;
      projectedBytes -= group.totalBytes;
    }
  } else if (options.mode === "auto") {
    for (let index = newestFirst.length - 1; index >= 0; index--) {
      const group = newestFirst[index];
      if (group.newestMs < staleCutoffMs) {
        selectedGroups.add(group.key);
        projectedCount -= group.items.length;
        projectedBytes -= group.totalBytes;
      }
    }

    const needsWatermarkTrim =
      Boolean(options.forceWatermarkTrim) ||
      initialCount >= CREDENTIAL_AUTO_TRIM_COUNT ||
      initialBytes >= CREDENTIAL_AUTO_TRIM_BYTES;

    if (needsWatermarkTrim) {
      for (let index = newestFirst.length - 1; index >= 0; index--) {
        if (
          projectedCount <= CREDENTIAL_TARGET_LOW_COUNT &&
          projectedBytes <= CREDENTIAL_TARGET_LOW_BYTES
        ) {
          break;
        }
        const group = newestFirst[index];
        if (selectedGroups.has(group.key) || isProtectedActive(group, index)) continue;
        if (group.newestMs >= recentGraceCutoffMs) continue;
        selectedGroups.add(group.key);
        projectedCount -= group.items.length;
        projectedBytes -= group.totalBytes;
      }

      if (
        projectedCount >= CREDENTIAL_QUOTA_WARNING_COUNT ||
        projectedBytes >= CREDENTIAL_QUOTA_WARNING_BYTES
      ) {
        for (let index = newestFirst.length - 1; index >= 0; index--) {
          if (
            projectedCount <= CREDENTIAL_TARGET_LOW_COUNT &&
            projectedBytes <= CREDENTIAL_TARGET_LOW_BYTES
          ) {
            break;
          }
          const group = newestFirst[index];
          if (selectedGroups.has(group.key) || isProtectedActive(group, index)) continue;
          selectedGroups.add(group.key);
          projectedCount -= group.items.length;
          projectedBytes -= group.totalBytes;
        }
      }
    }
  }

  const deleteTargets: string[] = [];
  let deletedCount = 0;
  let freedBytes = 0;
  let staleCopilotCount = 0;
  let staleCopilotBytes = 0;
  let reclaimableCopilotCount = 0;
  let reclaimableCopilotBytes = 0;

  const remainingGroups = newestFirst.filter((group) => !selectedGroups.has(group.key));
  for (const group of newestFirst) {
    if (!selectedGroups.has(group.key)) continue;
    for (const item of group.items) {
      deleteTargets.push(item.targetName);
      deletedCount += 1;
      freedBytes += item.sizeBytes;
    }
  }

  for (let index = 0; index < remainingGroups.length; index++) {
    const group = remainingGroups[index];
    if (group.newestMs < staleCutoffMs) {
      staleCopilotCount += group.items.length;
      staleCopilotBytes += group.totalBytes;
    }
    if (!(index < protectedGroups && group.newestMs >= staleCutoffMs)) {
      reclaimableCopilotCount += group.items.length;
      reclaimableCopilotBytes += group.totalBytes;
    }
  }

  return {
    deleteTargets,
    deletedCount,
    freedBytes,
    remainingCount: projectedCount,
    remainingBytes: projectedBytes,
    staleCopilotCount,
    staleCopilotBytes,
    reclaimableCopilotCount,
    reclaimableCopilotBytes,
  };
}

const CRED_WRITE_QUOTA_LINE = /Windows credential operation failed[\s\S]*?"operation"\s*:\s*"CredWriteW"[\s\S]*?"native_error_code"\s*:\s*8\b/;

export function extractLatestCredWriteFailureAt(logContent: string): string | null {
  if (!logContent) return null;
  let latest: string | null = null;
  for (const line of logContent.split(/\r?\n/)) {
    if (!CRED_WRITE_QUOTA_LINE.test(line)) continue;
    const match = line.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\b/);
    const timestamp = match?.[1] ?? null;
    if (timestamp && (!latest || Date.parse(timestamp) >= Date.parse(latest))) {
      latest = timestamp;
    }
  }
  return latest;
}

async function readFileTail(filePath: string, maxBytes: number): Promise<string> {
  const file = await open(/* turbopackIgnore: true */ filePath, "r").catch(() => null);
  if (!file) return "";
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size <= 0) return "";
    const length = Math.min(info.size, maxBytes);
    const position = Math.max(0, info.size - length);
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset).toString("utf8");
  } finally {
    await file.close();
  }
}

export async function inspectSessionCredWriteFailure(sessionHome: string | null): Promise<string | null> {
  if (!sessionHome) return null;
  const logsDirectory = path.join(sessionHome, "logs");
  const entries = await readdir(/* turbopackIgnore: true */ logsDirectory, { withFileTypes: true }).catch(() => []);
  const logFiles: { filePath: string; mtimeMs: number }[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".log") || entry.isSymbolicLink()) continue;
    const filePath = path.join(logsDirectory, entry.name);
    const info = await lstat(/* turbopackIgnore: true */ filePath).catch(() => null);
    if (info?.isFile() && !info.isSymbolicLink()) {
      logFiles.push({ filePath, mtimeMs: info.mtimeMs });
    }
  }
  logFiles.sort((left, right) => right.mtimeMs - left.mtimeMs);
  let latest: string | null = null;
  for (const { filePath } of logFiles.slice(0, MAX_SCANNED_LOG_FILES)) {
    const detected = extractLatestCredWriteFailureAt(await readFileTail(filePath, MAX_SESSION_LOG_TAIL_BYTES));
    if (detected && (!latest || Date.parse(detected) >= Date.parse(latest))) {
      latest = detected;
    }
  }
  return latest;
}

function windowsPowerShellExecutable(): string {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  return path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

function buildManageStorePowerShell(
  mode: "inspect" | "auto" | "manual",
  maxAgeDays: number,
  forceWatermarkTrim: boolean,
): string {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;

public class WorkBoardCredStore {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL {
        public uint Flags;
        public uint Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint CredentialBlobSize;
        public IntPtr CredentialBlob;
        public uint Persist;
        public uint AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    public class EntryItem {
        public string Target;
        public uint Type;
        public uint Size;
        public DateTime WrittenUtc;
    }

    public class GroupBucket {
        public string Key;
        public DateTime NewestUtc;
        public long TotalBytes;
        public List<EntryItem> Items = new List<EntryItem>();
    }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CredEnumerate(string filter, int flag, out int count, out IntPtr pCredentials);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern bool CredDelete(string target, uint type, uint flags);

    [DllImport("advapi32.dll", SetLastError = true)]
    public static extern void CredFree(IntPtr buffer);

    private static readonly Regex ChunkPattern = new Regex(@"^copilot-keychain-chunk\\.([a-f0-9]+)\\.([a-f0-9]+)\\.\\d+$", RegexOptions.Compiled);
    private static readonly Regex OAuthPattern = new Regex(@"^([a-f0-9]{64})\\.copilot-mcp-oauth$", RegexOptions.Compiled);

    public static string GetGroupKey(string target, uint type) {
        if (type != 1 || string.IsNullOrEmpty(target)) return null;
        Match cm = ChunkPattern.Match(target);
        if (cm.Success) return "chunk:" + cm.Groups[1].Value + "." + cm.Groups[2].Value;
        Match om = OAuthPattern.Match(target);
        if (om.Success) return "oauth:" + om.Groups[1].Value;
        return null;
    }

    private static List<EntryItem> ReadAll() {
        var list = new List<EntryItem>();
        int count;
        IntPtr pCreds;
        if (!CredEnumerate(null, 0, out count, out pCreds)) {
            int err = Marshal.GetLastWin32Error();
            if (err == 1168) return list;
            throw new InvalidOperationException("CredEnumerate failed with Win32 error " + err);
        }
        try {
            for (int i = 0; i < count; i++) {
                IntPtr ptr = Marshal.ReadIntPtr(pCreds, i * IntPtr.Size);
                CREDENTIAL cred = Marshal.PtrToStructure<CREDENTIAL>(ptr);
                long ft = (((long)cred.LastWritten.dwHighDateTime) << 32) | ((uint)cred.LastWritten.dwLowDateTime);
                list.Add(new EntryItem {
                    Target = cred.TargetName ?? "",
                    Type = cred.Type,
                    Size = cred.CredentialBlobSize,
                    WrittenUtc = DateTime.FromFileTimeUtc(ft)
                });
            }
        } finally {
            CredFree(pCreds);
        }
        return list;
    }

    public static long[] Manage(string mode, int maxAgeDays, bool forceTrim) {
        int protectedGroups = ${CREDENTIAL_PROTECTED_RECENT_GROUPS};
        int autoTrimCount = ${CREDENTIAL_AUTO_TRIM_COUNT};
        long autoTrimBytes = ${CREDENTIAL_AUTO_TRIM_BYTES};
        int lowCount = ${CREDENTIAL_TARGET_LOW_COUNT};
        long lowBytes = ${CREDENTIAL_TARGET_LOW_BYTES};
        int warnCount = ${CREDENTIAL_QUOTA_WARNING_COUNT};
        long warnBytes = ${CREDENTIAL_QUOTA_WARNING_BYTES};

        DateTime nowUtc = DateTime.UtcNow;
        DateTime staleCutoff = nowUtc.AddDays(-maxAgeDays);
        DateTime graceCutoff = nowUtc.AddMinutes(-${CREDENTIAL_PROTECTED_RECENT_MINUTES});

        long deletedCount = 0;
        long freedBytes = 0;

        if (mode == "auto" || mode == "manual") {
            List<EntryItem> preEntries = ReadAll();
            long preCount = preEntries.Count;
            long preBytes = 0;
            var groupMap = new Dictionary<string, GroupBucket>(StringComparer.Ordinal);
            foreach (var e in preEntries) {
                preBytes += e.Size;
                string gKey = GetGroupKey(e.Target, e.Type);
                if (gKey == null) continue;
                GroupBucket g;
                if (!groupMap.TryGetValue(gKey, out g)) {
                    g = new GroupBucket { Key = gKey, NewestUtc = e.WrittenUtc, TotalBytes = 0 };
                    groupMap[gKey] = g;
                }
                g.Items.Add(e);
                g.TotalBytes += e.Size;
                if (e.WrittenUtc > g.NewestUtc) g.NewestUtc = e.WrittenUtc;
            }

            var newestFirst = new List<GroupBucket>(groupMap.Values);
            newestFirst.Sort((a, b) => {
                int cmp = b.NewestUtc.CompareTo(a.NewestUtc);
                return cmp != 0 ? cmp : string.CompareOrdinal(a.Key, b.Key);
            });

            var toDelete = new HashSet<string>(StringComparer.Ordinal);
            long projCount = preCount;
            long projBytes = preBytes;

            if (mode == "manual") {
                for (int i = newestFirst.Count - 1; i >= 0; i--) {
                    var g = newestFirst[i];
                    if (i < protectedGroups && g.NewestUtc >= staleCutoff) continue;
                    toDelete.Add(g.Key);
                    projCount -= g.Items.Count;
                    projBytes -= g.TotalBytes;
                }
            } else {
                for (int i = newestFirst.Count - 1; i >= 0; i--) {
                    var g = newestFirst[i];
                    if (g.NewestUtc < staleCutoff) {
                        toDelete.Add(g.Key);
                        projCount -= g.Items.Count;
                        projBytes -= g.TotalBytes;
                    }
                }
                if (forceTrim || preCount >= autoTrimCount || preBytes >= autoTrimBytes) {
                    for (int i = newestFirst.Count - 1; i >= 0; i--) {
                        if (projCount <= lowCount && projBytes <= lowBytes) break;
                        var g = newestFirst[i];
                        if (toDelete.Contains(g.Key)) continue;
                        if (i < protectedGroups && g.NewestUtc >= staleCutoff) continue;
                        if (g.NewestUtc >= graceCutoff) continue;
                        toDelete.Add(g.Key);
                        projCount -= g.Items.Count;
                        projBytes -= g.TotalBytes;
                    }
                    if (projCount >= warnCount || projBytes >= warnBytes) {
                        for (int i = newestFirst.Count - 1; i >= 0; i--) {
                            if (projCount <= lowCount && projBytes <= lowBytes) break;
                            var g = newestFirst[i];
                            if (toDelete.Contains(g.Key)) continue;
                            if (i < protectedGroups && g.NewestUtc >= staleCutoff) continue;
                            toDelete.Add(g.Key);
                            projCount -= g.Items.Count;
                            projBytes -= g.TotalBytes;
                        }
                    }
                }
            }

            foreach (var g in newestFirst) {
                if (!toDelete.Contains(g.Key)) continue;
                foreach (var item in g.Items) {
                    if (CredDelete(item.Target, item.Type, 0)) {
                        deletedCount++;
                        freedBytes += item.Size;
                    }
                }
            }
        }

        List<EntryItem> postEntries = ReadAll();
        long totalBytes = 0;
        var postGroupMap = new Dictionary<string, GroupBucket>(StringComparer.Ordinal);
        foreach (var e in postEntries) {
            totalBytes += e.Size;
            string gKey = GetGroupKey(e.Target, e.Type);
            if (gKey == null) continue;
            GroupBucket g;
            if (!postGroupMap.TryGetValue(gKey, out g)) {
                g = new GroupBucket { Key = gKey, NewestUtc = e.WrittenUtc, TotalBytes = 0 };
                postGroupMap[gKey] = g;
            }
            g.Items.Add(e);
            g.TotalBytes += e.Size;
            if (e.WrittenUtc > g.NewestUtc) g.NewestUtc = e.WrittenUtc;
        }

        var postGroups = new List<GroupBucket>(postGroupMap.Values);
        postGroups.Sort((a, b) => {
            int cmp = b.NewestUtc.CompareTo(a.NewestUtc);
            return cmp != 0 ? cmp : string.CompareOrdinal(a.Key, b.Key);
        });

        DateTime postStaleCutoff = DateTime.UtcNow.AddDays(-maxAgeDays);
        long staleCount = 0;
        long staleBytes = 0;
        long reclaimableCount = 0;
        long reclaimableBytes = 0;
        for (int i = 0; i < postGroups.Count; i++) {
            var g = postGroups[i];
            if (g.NewestUtc < postStaleCutoff) {
                staleCount += g.Items.Count;
                staleBytes += g.TotalBytes;
            }
            if (!(i < protectedGroups && g.NewestUtc >= postStaleCutoff)) {
                reclaimableCount += g.Items.Count;
                reclaimableBytes += g.TotalBytes;
            }
        }

        return new long[] {
            postEntries.Count,
            totalBytes,
            staleCount,
            staleBytes,
            deletedCount,
            freedBytes,
            reclaimableCount,
            reclaimableBytes
        };
    }
}
'@
$r = [WorkBoardCredStore]::Manage('${mode}', ${maxAgeDays}, $${forceWatermarkTrim ? "true" : "false"})
@{
    totalCount = $r[0]
    totalBytes = $r[1]
    staleCopilotCount = $r[2]
    staleCopilotBytes = $r[3]
    deletedCount = $r[4]
    freedBytes = $r[5]
    reclaimableCopilotCount = $r[6]
    reclaimableCopilotBytes = $r[7]
} | ConvertTo-Json -Compress
`.trim();
}

const rawMetricsSchema = z.object({
  totalCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  staleCopilotCount: z.number().int().nonnegative(),
  staleCopilotBytes: z.number().int().nonnegative(),
  deletedCount: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
  reclaimableCopilotCount: z.number().int().nonnegative().optional(),
  reclaimableCopilotBytes: z.number().int().nonnegative().optional(),
}).strict();

export type RawCredentialMetrics = z.infer<typeof rawMetricsSchema>;

const globalCredState = globalThis as typeof globalThis & {
  workboardCredCachedMetrics?: { expiresAt: number; value: RawCredentialMetrics } | null;
  workboardCredInflightOp?: Promise<RawCredentialMetrics> | null;
  workboardCredLastAutoCleanup?: CaseIqCredentialManagerAutoCleanup | null;
  workboardCredLastForceTrimFailureAt?: string | null;
  workboardCredMaintenanceTimer?: NodeJS.Timeout;
};

export function clearCredentialManagerCacheForTests() {
  globalCredState.workboardCredCachedMetrics = null;
  globalCredState.workboardCredInflightOp = null;
  globalCredState.workboardCredLastAutoCleanup = null;
  globalCredState.workboardCredLastForceTrimFailureAt = null;
}

async function runWindowsCredentialStore(
  mode: "inspect" | "auto" | "manual",
  maxAgeDays = CREDENTIAL_STALE_MAX_AGE_DAYS,
  forceWatermarkTrim = false,
): Promise<RawCredentialMetrics> {
  const executeFile = promisify(childProcess.execFile);
  const { stdout } = await executeFile(
    windowsPowerShellExecutable(),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      buildManageStorePowerShell(mode, maxAgeDays, forceWatermarkTrim),
    ],
    { windowsHide: true, timeout: 15_000 },
  );
  const parsed = rawMetricsSchema.parse(JSON.parse(stdout.trim()));
  globalCredState.workboardCredCachedMetrics = {
    expiresAt: Date.now() + CREDENTIAL_CACHE_TTL_MS,
    value: parsed,
  };
  if (mode === "auto" && parsed.deletedCount > 0) {
    globalCredState.workboardCredLastAutoCleanup = {
      deletedCount: parsed.deletedCount,
      freedBytes: parsed.freedBytes,
      cleanedAt: new Date().toISOString(),
    };
    console.info(
      `[credential-manager] Auto-compacted ${parsed.deletedCount} older Copilot MCP credentials (${Math.round(parsed.freedBytes / 1024)} KB freed; ${parsed.totalCount} entries / ${Math.round(parsed.totalBytes / 1024)} KB remaining).`,
    );
  }
  return parsed;
}

async function executeSerializedStoreOp(
  mode: "inspect" | "auto" | "manual",
  maxAgeDays = CREDENTIAL_STALE_MAX_AGE_DAYS,
  forceWatermarkTrim = false,
): Promise<RawCredentialMetrics> {
  const previous = globalCredState.workboardCredInflightOp ?? Promise.resolve(null);
  const current = previous
    .catch(() => null)
    .then(() => runWindowsCredentialStore(mode, maxAgeDays, forceWatermarkTrim))
    .finally(() => {
      if (globalCredState.workboardCredInflightOp === current) {
        globalCredState.workboardCredInflightOp = null;
      }
    });
  globalCredState.workboardCredInflightOp = current;
  return current;
}

function isCredentialMetricsCacheValid(
  cached: { value: RawCredentialMetrics; expiresAt: number } | null | undefined,
): cached is { value: RawCredentialMetrics; expiresAt: number } {
  if (!cached || cached.expiresAt <= Date.now()) return false;
  const overWatermark =
    cached.value.totalCount >= CREDENTIAL_AUTO_TRIM_COUNT ||
    cached.value.totalBytes >= CREDENTIAL_AUTO_TRIM_BYTES;
  // Honor TTL even above watermark when there are zero reclaimable Copilot entries left,
  // so non-Copilot credentials do not trigger endless PowerShell/csc.exe invocations.
  return !overWatermark || cached.value.reclaimableCopilotCount === 0;
}

async function readOrAutoManageCredentialMetrics(options: {
  forceRefresh?: boolean;
  autoManage?: boolean;
  forceWatermarkTrim?: boolean;
  failureTimestamp?: string | null;
} = {}): Promise<RawCredentialMetrics | null> {
  if (process.platform !== "win32" || process.env.NODE_ENV === "test") return null;
  const { forceRefresh = false, autoManage = true, forceWatermarkTrim = false, failureTimestamp = null } = options;
  const alreadyTrimmedThisFailure = Boolean(
    forceWatermarkTrim &&
      failureTimestamp &&
      globalCredState.workboardCredLastForceTrimFailureAt === failureTimestamp,
  );
  const effectiveForceTrim = forceWatermarkTrim && !alreadyTrimmedThisFailure;

  if (!forceRefresh && isCredentialMetricsCacheValid(globalCredState.workboardCredCachedMetrics)) {
    const hasReclaimable = (globalCredState.workboardCredCachedMetrics.value.reclaimableCopilotCount ?? 0) > 0;
    if (!effectiveForceTrim || !hasReclaimable) {
      return globalCredState.workboardCredCachedMetrics.value;
    }
  }
  // Coalesce concurrent non-forced reads onto any in-flight store op instead of queuing N back-to-back runs.
  if (!forceRefresh && globalCredState.workboardCredInflightOp) {
    return globalCredState.workboardCredInflightOp;
  }
  if (effectiveForceTrim && failureTimestamp) {
    globalCredState.workboardCredLastForceTrimFailureAt = failureTimestamp;
  }
  return executeSerializedStoreOp(
    autoManage ? "auto" : "inspect",
    CREDENTIAL_STALE_MAX_AGE_DAYS,
    effectiveForceTrim,
  );
}

export function composeCredentialManagerStatus(options: {
  metrics: Pick<
    RawCredentialMetrics,
    | "totalCount"
    | "totalBytes"
    | "staleCopilotCount"
    | "staleCopilotBytes"
    | "reclaimableCopilotCount"
    | "reclaimableCopilotBytes"
  >;
  lastWriteFailureAt: string | null;
  verifiedAfterFailure?: boolean;
  staleMaxAgeDays?: number;
  autoManaged?: boolean;
  lastAutoCleanup?: CaseIqCredentialManagerAutoCleanup | null;
}): CaseIqCredentialManagerStatus {
  const {
    metrics,
    lastWriteFailureAt,
    verifiedAfterFailure = false,
    staleMaxAgeDays = CREDENTIAL_STALE_MAX_AGE_DAYS,
    autoManaged,
    lastAutoCleanup,
  } = options;
  const nearLimit =
    metrics.totalBytes >= CREDENTIAL_QUOTA_WARNING_BYTES ||
    metrics.totalCount >= CREDENTIAL_QUOTA_WARNING_COUNT;
  const unresolvedWriteFailure = Boolean(
    lastWriteFailureAt && !verifiedAfterFailure && (nearLimit || metrics.staleCopilotCount > 0),
  );
  return {
    supported: true,
    quotaExceeded: unresolvedWriteFailure || nearLimit,
    writeFailureDetected: Boolean(lastWriteFailureAt && !verifiedAfterFailure),
    lastWriteFailureAt: verifiedAfterFailure ? null : lastWriteFailureAt,
    totalCount: metrics.totalCount,
    totalBytes: metrics.totalBytes,
    staleCopilotCount: metrics.staleCopilotCount,
    staleCopilotBytes: metrics.staleCopilotBytes,
    staleMaxAgeDays,
    ...(metrics.reclaimableCopilotCount !== undefined
      ? { reclaimableCopilotCount: metrics.reclaimableCopilotCount }
      : {}),
    ...(metrics.reclaimableCopilotBytes !== undefined
      ? { reclaimableCopilotBytes: metrics.reclaimableCopilotBytes }
      : {}),
    ...(autoManaged !== undefined ? { autoManaged } : {}),
    ...(lastAutoCleanup !== undefined ? { lastAutoCleanup } : {}),
  };
}

export async function inspectWindowsCredentialManager(options: {
  sessionHome?: string | null;
  verifiedAt?: string | null;
  forceRefresh?: boolean;
  autoManage?: boolean;
  metricsOverride?: RawCredentialMetrics | null;
} = {}): Promise<CaseIqCredentialManagerStatus | null> {
  const rawFailureAt = await inspectSessionCredWriteFailure(options.sessionHome ?? null).catch(() => null);
  const verifiedAfterFailure = Boolean(
    rawFailureAt && options.verifiedAt && Date.parse(options.verifiedAt) > Date.parse(rawFailureAt) + 5000,
  );
  const hasUnresolvedFailure = Boolean(rawFailureAt && !verifiedAfterFailure);

  const metrics =
    options.metricsOverride !== undefined
      ? options.metricsOverride
      : await readOrAutoManageCredentialMetrics({
          forceRefresh: options.forceRefresh,
          autoManage: options.autoManage ?? true,
          forceWatermarkTrim: hasUnresolvedFailure,
          failureTimestamp: rawFailureAt,
        }).catch(() => null);

  if (!metrics && !rawFailureAt) return null;
  return composeCredentialManagerStatus({
    metrics: metrics ?? { totalCount: 0, totalBytes: 0, staleCopilotCount: 0, staleCopilotBytes: 0 },
    lastWriteFailureAt: rawFailureAt,
    verifiedAfterFailure,
    ...(options.metricsOverride === undefined
      ? {
          autoManaged: options.autoManage ?? true,
          lastAutoCleanup: globalCredState.workboardCredLastAutoCleanup ?? null,
        }
      : {}),
  });
}

export async function cleanStaleCopilotCredentials(options: {
  maxAgeDays?: number;
  runner?: (maxAgeDays: number) => Promise<RawCredentialMetrics>;
} = {}): Promise<CaseIqCredentialManagerCleanup> {
  const maxAgeDays = options.maxAgeDays ?? CREDENTIAL_STALE_MAX_AGE_DAYS;
  if (!options.runner && process.platform !== "win32") {
    throw new Error("Windows Credential Manager cleanup is supported only on Windows hosts.");
  }
  const metrics = options.runner
    ? await options.runner(maxAgeDays)
    : await executeSerializedStoreOp("manual", maxAgeDays, true);
  return {
    deletedCount: metrics.deletedCount,
    freedBytes: metrics.freedBytes,
    remainingCount: metrics.totalCount,
    remainingBytes: metrics.totalBytes,
    remainingStaleCopilotCount: metrics.staleCopilotCount,
    remainingStaleCopilotBytes: metrics.staleCopilotBytes,
    staleMaxAgeDays: maxAgeDays,
  };
}

export async function ensureWindowsCredentialManagerHeadroom(): Promise<void> {
  if (process.platform !== "win32" || process.env.NODE_ENV === "test") return;
  try {
    await readOrAutoManageCredentialMetrics({ autoManage: true });
  } catch (error) {
    console.warn("[credential-manager] Auto-compaction check skipped:", error);
  }
}

export function startWindowsCredentialManagerMaintenance(): void {
  if (
    process.platform !== "win32" ||
    process.env.NODE_ENV === "test" ||
    globalCredState.workboardCredMaintenanceTimer
  ) {
    return;
  }
  void ensureWindowsCredentialManagerHeadroom();
  const timer = setInterval(() => {
    void ensureWindowsCredentialManagerHeadroom();
  }, CREDENTIAL_MAINTENANCE_INTERVAL_MS);
  timer.unref();
  globalCredState.workboardCredMaintenanceTimer = timer;
}
