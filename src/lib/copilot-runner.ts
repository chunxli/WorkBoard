import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, writeFileSync } from "node:fs";
import { mkdir, appendFile, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import pidusage from "pidusage";
import { CopilotCompletionTracker } from "@/lib/copilot-completion";
import { resolveCopilotCliExecutable } from "@/lib/copilot-cli-executable";
import {
  extractDisabledMcpServersFromArgs,
  resolveSupportIqCliBridgeArgs,
} from "@/lib/copilot-entra";
import { stepDownReasoningEffort } from "@/lib/copilot-model-catalog";
import { inspectWindowsProcessExitHang, stopCopilotProcess } from "@/lib/copilot-process";
import { createLineStreamRedactor, redactSensitiveToolOutput } from "@/lib/secret-redaction";
import { ensureWindowsCredentialManagerHeadroom } from "@/lib/windows-credential-manager";
import { workspaceInstructionEnvironment, type PairedCopilotWorkspace } from "@/lib/work-pair-directories";
import {
  readCopilotSessionInsights,
  readCopilotSessionShutdownAt,
  subtractCopilotTokenUsage,
  type CopilotTokenUsage,
} from "@/lib/copilot-session-insights";

export const RUN_LOG_DIR = path.join(process.cwd(), "data", "runs");

/** Deterministic per-run log file path, stable before the run even starts writing to it. */
export function getRunLogPath(runId: string): string {
  return path.join(RUN_LOG_DIR, `${runId}.log`);
}

export type RunPermissionMode = "default" | "full";
export type RunOutputFormat = "text" | "json";

export interface StartCopilotRunOptions {
  runId: string;
  repoPath: string;
  prompt: string;
  pairedWorkspace?: PairedCopilotWorkspace;
  attachmentPaths?: string[];
  sessionId?: string | null;
  resumeSession?: boolean;
  agent?: string | null;
  model?: string | null;
  fallbackModel?: string | null;
  contextTier?: string | null;
  reasoningEffort?: string | null;
  permissionMode?: RunPermissionMode;
  outputFormat?: RunOutputFormat;
  timeoutSeconds?: number | null;
  maxIncompleteContinuations?: number;
  stdoutLogPath?: string;
  stderrLogPath?: string;
  executable?: string;
  executableArgs?: string[];
  trackProcessStats?: boolean;
  /** @internal Override exit-teardown hang detection intervals (primarily for tests). */
  exitHangCheck?: {
    pollIntervalMs?: number;
    idleBeforeProbeMs?: number;
    shutdownBannerDelayMs?: number;
    postShutdownGraceMs?: number;
    windowsProbeIntervalMs?: number;
    confirmDelayMs?: number;
  };
  /** Fired synchronously right after the child process spawns, so callers can persist pid/command early. */
  onSpawn?: (info: { pid: number | null; command: string; model: string | null }) => void | Promise<void>;
}

export type CopilotRunEvent =
  | { type: "line"; data: string }
  | { type: "exit"; code: number | null; timedOut: boolean; cancelled: boolean }
  | { type: "error"; message: string };

interface RunProcessStats {
  pid: number;
  cpuTimeMs: number;
  memoryMb: number;
  sampledAt: number;
}

// Pinned to globalThis (like jobQueue in job-queue.ts): in dev mode, route handlers can be
// compiled into separate module instances, which would otherwise give the scheduler's run
// and the SSE route handler two disconnected copies of this state.
const globalForRunner = globalThis as unknown as {
  copilotRunEmitters?: Map<string, EventEmitter>;
  copilotRunProcesses?: Map<string, ChildProcess>;
  copilotCancelledRunIds?: Set<string>;
  copilotRunStats?: Map<string, RunProcessStats>;
  copilotRunStops?: Map<string, Promise<boolean>>;
  copilotExternalRunControls?: Map<string, () => Promise<boolean>>;
};

// One emitter per in-flight run; SSE endpoints subscribe to stream live output.
const runEmitters = globalForRunner.copilotRunEmitters ?? new Map<string, EventEmitter>();
// In-flight child processes, keyed by runId, so a run can be cancelled on demand.
const runProcesses =
  globalForRunner.copilotRunProcesses ?? new Map<string, ChildProcess>();
// Runs that were explicitly cancelled, so their `close` handler reports it accurately.
const cancelledRunIds = globalForRunner.copilotCancelledRunIds ?? new Set<string>();
// Latest pidusage sample per in-flight run, for the "process info" panel / live polling endpoint.
const runStats = globalForRunner.copilotRunStats ?? new Map<string, RunProcessStats>();
const runStops = globalForRunner.copilotRunStops ??= new Map<string, Promise<boolean>>();
const externalRunControls = globalForRunner.copilotExternalRunControls ??= new Map<string, () => Promise<boolean>>();

globalForRunner.copilotRunEmitters = runEmitters;
globalForRunner.copilotRunProcesses = runProcesses;
globalForRunner.copilotCancelledRunIds = cancelledRunIds;
globalForRunner.copilotRunStats = runStats;

export function getRunEmitter(runId: string): EventEmitter | undefined {
  return runEmitters.get(runId);
}

export function createRunEmitter(runId: string): EventEmitter {
  const emitter = new EventEmitter();
  runEmitters.set(runId, emitter);
  return emitter;
}

export function releaseRunEmitter(runId: string): void {
  runEmitters.delete(runId);
}

/** Latest known CPU/memory sample for an in-flight run, if any (undefined once the run has finished). */
export function getRunProcessStats(runId: string): RunProcessStats | undefined {
  return runStats.get(runId);
}

/**
 * Attempts to terminate an in-flight run's child process (SIGTERM, then SIGKILL after a
 * grace period). Returns false if no in-memory process is tracked for this runId (e.g. the
 * run already finished, or the server restarted since it started).
 */
export function isNativeCopilotRunActive(runId: string): boolean {
  return runProcesses.has(runId) || externalRunControls.has(runId);
}

export function registerNativeRunControl(runId: string, cancel: () => Promise<boolean>): () => void {
  if (runProcesses.has(runId) || externalRunControls.has(runId)) throw new Error("This Run already owns a native process.");
  externalRunControls.set(runId, cancel);
  return () => { if (externalRunControls.get(runId) === cancel) externalRunControls.delete(runId); };
}

export async function cancelRun(runId: string): Promise<boolean> {
  const stopping = runStops.get(runId);
  if (stopping) return stopping;
  const external = externalRunControls.get(runId);
  if (external) {
    const operation = external().finally(() => { runStops.delete(runId); });
    runStops.set(runId, operation);
    return operation;
  }
  cancelledRunIds.add(runId);
  const child = runProcesses.get(runId);
  if (!child) return false;
  const operation = stopCopilotProcess(child)
    .then(() => true)
    .catch((error: unknown) => { cancelledRunIds.delete(runId); throw error; })
    .finally(() => { runStops.delete(runId); });
  runStops.set(runId, operation);
  return operation;
}

export function buildCopilotEnvironment(
  source: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const allowedNames = new Set([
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
    "PROGRAMDATA",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "PSModulePath",
    "NODE_PATH",
    "NVM_HOME",
    "NVM_SYMLINK",
    "SHELL",
    "TERM",
    "LANG",
    "LC_ALL",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "GH_HOST",
    "COPILOT_GH_HOST",
    "COPILOT_HOME",
    "COPILOT_CACHE_HOME",
    "COPILOT_CUSTOM_INSTRUCTIONS_DIRS",
    "COPILOT_SKILLS_DIRS",
    "COPILOT_ENTRA_ONEAUTH",
    "COPILOT_ENTRA_DISABLE_ONEAUTH",
    "COPILOT_ENTRA_ONEAUTH_SCOPE_BINDING_MODE",
    "COPILOT_GITHUB_TOKEN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "SUPPORTIQ_MCP_URL",
    "SUPPORTIQ_TENANT_ID",
    "SUPPORTIQ_SCOPE",
    "SUPPORTIQ_CLIENT_ID",
    "SUPPORTIQ_ACCOUNT_DOMAIN",
    "SUPPORTIQ_ALLOWED_HOSTS",
    "SUPPORTIQ_TSE_USERNAME",
    "SUPPORTIQ_BRIDGE_CONFIG_PATH",
  ]);
  const environment: NodeJS.ProcessEnv = { NODE_ENV: source.NODE_ENV ?? "production" };
  for (const [name, value] of Object.entries(source)) {
    if (allowedNames.has(name) && value !== undefined) environment[name] = value;
  }
  return environment;
}

export function extractFinalCopilotOutput(output: string): string | null {
  let finalOutput: string | null = null;
  for (const line of output.split(/\r?\n/)) {
    try {
      const event = JSON.parse(line) as {
        type?: unknown;
        agentId?: unknown;
        data?: { content?: unknown };
      };
      if (
        event.type === "assistant.message" &&
        typeof event.agentId !== "string" &&
        typeof event.data?.content === "string" &&
        event.data.content.trim()
      ) {
        finalOutput = event.data.content;
      }
    } catch {
      // Text output and partial JSON lines are handled by the fallback below.
    }
  }
  return finalOutput ?? (output.trim() || null);
}

export const INCOMPLETE_SESSION_PROMPT = `Continue and complete the original task. The previous non-interactive process exited before completion was confirmed, and unfinished background sub-agents may have been cancelled. Inspect the work already produced, restart any unfinished analysis as needed, wait for every background sub-agent and tool to finish, then produce the final requested deliverables and a root-level final answer. Do not return a progress-only message.`;

function windowsQuotedArgLength(arg: string): number {
  if (!arg) return 2;
  if (!/[ \t"]/.test(arg)) return arg.length;

  // libuv doubles backslashes before an embedded quote or the closing quote.
  let length = arg.length + 2;
  let backslashes = 0;
  for (const char of arg) {
    if (char === "\\") {
      backslashes++;
    } else {
      if (char === '"') length += backslashes + 1;
      backslashes = 0;
    }
  }
  return length + backslashes;
}

function exceedsWindowsCommandLine(executable: string, args: readonly string[]): boolean {
  // CreateProcessW counts the quoted executable, argument separators and terminating NUL.
  const length = args.reduce((total, arg) => total + 1 + windowsQuotedArgLength(arg), 1 + windowsQuotedArgLength(executable));
  return length > 32_767;
}

function buildArgs(
  opts: StartCopilotRunOptions,
  model: string | null,
  resumeSession: boolean,
  automaticContinuation: boolean,
  effectiveContextTier: string | null | undefined = opts.contextTier,
  effectiveReasoningEffort: string | null | undefined = opts.reasoningEffort,
): string[] {
  const args: string[] = [
    "-p",
    automaticContinuation ? INCOMPLETE_SESSION_PROMPT
      : !opts.prompt.trim() && opts.attachmentPaths?.length ? "Please review the attached files." : opts.prompt,
    "--output-format",
    opts.outputFormat ?? "text",
  ];

  args.push(opts.permissionMode === "full" ? "--allow-all" : "--allow-all-tools");
  if (opts.pairedWorkspace) args.push("--add-dir", opts.pairedWorkspace.inputDirectory);
  if (opts.outputFormat === "json") args.push("--stream", "on");
  if (!automaticContinuation) {
    for (const attachment of opts.attachmentPaths ?? []) args.push("--attachment", attachment);
  }

  if (opts.sessionId) {
    args.push(resumeSession ? `--resume=${opts.sessionId}` : "--session-id");
    if (!resumeSession) args.push(opts.sessionId);
  }
  if (opts.agent) args.push("--agent", opts.agent);
  if (model) args.push("--model", model);
  if (effectiveContextTier) args.push("--context", effectiveContextTier);
  if (effectiveReasoningEffort) args.push("--effort", effectiveReasoningEffort);

  // Auto-redact common credential env vars from captured output.
  args.push("--secret-env-vars", "GH_TOKEN,GITHUB_TOKEN,COPILOT_GITHUB_TOKEN");

  return args;
}

export function isModelUnavailableError(output: string): boolean {
  return /(?:^Error:\s+|:\s+)Model ".+"(?: from --model flag)? is not available\.?(?:\s|$)/im.test(output);
}

export function isUnsupportedReasoningEffortError(output: string): boolean {
  return /(?:^Error:\s+|:\s+)?Reasoning effort(?: ".+")? is not supported (?:for model|when using the) ".+"\.?(?:\s|$)/im.test(output);
}

export function isUnsupportedContextTierError(output: string): boolean {
  return /(?:^Error:\s+|:\s+)?Context(?: tier)?(?: ".+")? is not supported (?:for model|when using the) ".+"\.?(?:\s|$)/im.test(output);
}

interface CopilotRunResult {
  exitCode: number | null;
  timedOut: boolean;
  cancelled: boolean;
  logPath: string;
  pid: number | null;
  command: string;
  model: string | null;
  cpuTimeMs: number | null;
  peakMemoryMb: number | null;
  finalOutput: string | null;
  incomplete: boolean;
  incompleteReason: string | null;
  continuationCount: number;
  usage: CopilotTokenUsage | null;
}

/**
 * Spawns Copilot in the target repo directory and streams output to a per-run
 * log file and live SSE subscribers, with an optional hard timeout.
 */
export async function startCopilotRun(opts: StartCopilotRunOptions): Promise<CopilotRunResult> {
  await mkdir(RUN_LOG_DIR, { recursive: true });
  await ensureWindowsCredentialManagerHeadroom();
  const logPath = getRunLogPath(opts.runId);
  if (opts.stdoutLogPath) await mkdir(path.dirname(opts.stdoutLogPath), { recursive: true });
  if (opts.stderrLogPath) await mkdir(path.dirname(opts.stderrLogPath), { recursive: true });
  if (cancelledRunIds.delete(opts.runId)) {
    return {
      exitCode: null,
      timedOut: false,
      cancelled: true,
      logPath,
      pid: null,
      command: "copilot <cancelled-before-start>",
      model: opts.model ?? null,
      cpuTimeMs: null,
      peakMemoryMb: null,
      finalOutput: null,
      incomplete: false,
      incompleteReason: null,
      continuationCount: 0,
      usage: null,
    };
  }

  const sessionBaseline = opts.sessionId
    ? await readCopilotSessionInsights(opts.sessionId).catch(() => null)
    : null;

  const executable = process.env.NODE_ENV === "test" && opts.executable
    ? opts.executable : resolveCopilotCliExecutable();
  const emitter = createRunEmitter(opts.runId);

  const timeoutMs = resolveCopilotTimeoutMs(opts.timeoutSeconds);
  const timeoutDeadline = timeoutMs === null ? null : Date.now() + timeoutMs;
  const requestedModel = opts.model ?? null;
  const fallbackModel =
    opts.fallbackModel && opts.fallbackModel !== requestedModel ? opts.fallbackModel : null;
  let fallbackAttempted = false;
  let activeContextTier: string | null = opts.contextTier ?? null;
  let activeReasoningEffort: string | null = opts.reasoningEffort ?? null;
  let effortRetryCount = 0;
  let contextTierDropped = false;
  const maxIncompleteContinuations = opts.maxIncompleteContinuations ?? 0;
  let promptFilePath: string | undefined;

  return new Promise<CopilotRunResult>((resolve, reject) => {
    const startAttempt = (
      model: string | null,
      continuationCount = 0,
      resumeSession = false,
      automaticContinuation = false,
      sessionEventCursor = sessionBaseline?.eventCount ?? 0
    ) => {
      const cliEnvironment = buildCopilotEnvironment();
      const baseArgs = buildArgs(
        opts,
        model,
        resumeSession,
        automaticContinuation,
        activeContextTier,
        activeReasoningEffort,
      );
      const bridgeArgs = resolveSupportIqCliBridgeArgs({
        environment: cliEnvironment,
        workingDirectory: opts.repoPath,
        disabledServers: extractDisabledMcpServersFromArgs(baseArgs),
      });
      const executableArgs = process.env.NODE_ENV === "test" ? opts.executableArgs ?? [] : [];
      const processArgs = [...executableArgs, ...baseArgs, ...bridgeArgs];
      const exceedsLimit = process.platform === "win32" && exceedsWindowsCommandLine(executable, processArgs);
      const usePromptFile = exceedsLimit && !automaticContinuation;
      // Copilot ignores redirected stdin when -p is also present.
      if (usePromptFile) processArgs.splice(executableArgs.length, 2);
      const command = usePromptFile
        ? `copilot ${baseArgs.slice(2).join(" ")} < prompt.txt`
        : `copilot -p <prompt> ${baseArgs.slice(2).join(" ")}`;
      let timedOut = false;
      let settled = false;
      let recentOutput = "";
      let statsTimer: NodeJS.Timeout | undefined;
      let exitHangTimer: NodeJS.Timeout | undefined;
      let pendingWrites = Promise.resolve();
      const attemptStartedAtMs = Date.now();
      let lastOutputAt = attemptStartedAtMs;
      let shutdownBannerObservedAt: number | null = null;
      let jsonShutdownObservedAt: number | null = null;
      let fileShutdownObservedAt: number | null = null;
      let lastWindowsProbeAt = 0;
      let exitHangCheckInFlight = false;
      let reapedExitHang = false;
      let reapedExitCode: number | null = null;
      const completionTracker = new CopilotCompletionTracker();

      let child: ChildProcess;
      let promptFd: number | undefined;
      try {
        if (exceedsLimit && exceedsWindowsCommandLine(executable, processArgs)) {
          throw new Error("Copilot CLI could not start: the Windows command line is too long even without the Prompt. Shorten attachment paths or execution options.");
        }
        if (usePromptFile) {
          try {
            if (!promptFilePath) {
              const directory = mkdtempSync(path.join(/* turbopackIgnore: true */ tmpdir(), "workboard-cli-prompt-"));
              promptFilePath = path.join(directory, "prompt.txt");
              writeFileSync(/* turbopackIgnore: true */ promptFilePath, opts.prompt, { encoding: "utf8", flag: "wx", mode: 0o600 });
            }
            promptFd = openSync(/* turbopackIgnore: true */ promptFilePath, "r");
          } catch (error) {
            console.error("[Work Board] Could not prepare the native CLI Prompt file.", error);
            throw new Error("Could not prepare the long Prompt as a text file. Copilot CLI was not started.", { cause: error });
          }
        }
        child = spawn(
          /* turbopackIgnore: true */ executable,
          processArgs,
          {
            cwd: opts.repoPath,
            env: workspaceInstructionEnvironment(cliEnvironment, opts.pairedWorkspace),
            windowsHide: true,
            detached: process.platform !== "win32",
            stdio: [promptFd ?? "pipe", "pipe", "pipe"],
          }
        );
      } catch (error) {
        releaseRunEmitter(opts.runId);
        cancelledRunIds.delete(opts.runId);
        reject(error);
        return;
      } finally {
        if (promptFd !== undefined) {
          try { closeSync(promptFd); }
          catch (error) { console.warn("[Work Board] Could not close the native CLI Prompt file handle.", error); }
        }
      }
      runProcesses.set(opts.runId, child);
      opts.onSpawn?.({ pid: child.pid ?? null, command, model });

      if (child.pid && opts.trackProcessStats !== false) {
        const pid = child.pid;
        const sample = async () => {
          try {
            const stat = await pidusage(pid);
            runStats.set(opts.runId, {
              pid,
              cpuTimeMs: Math.round(stat.ctime),
              memoryMb: stat.memory / (1024 * 1024),
              sampledAt: Date.now(),
            });
          } catch {
            // Process may have exited between the tick and the sample; ignore.
          }
        };
        void sample();
        statsTimer = setInterval(sample, 3000);
      }

      const remainingTimeoutMs =
        timeoutDeadline === null ? null : Math.max(0, timeoutDeadline - Date.now());
      const timer =
        remainingTimeoutMs === null
          ? undefined
          : setTimeout(() => {
              timedOut = true;
              void stopCopilotProcess(child).catch((error: unknown) => {
                console.error("[Work Board] Native CLI timeout cleanup failed.", error);
                emitter.emit("event", { type: "error", message: "Native CLI timed out but its process could not be stopped. Retry cancellation and inspect local diagnostics." } satisfies CopilotRunEvent);
              });
            }, remainingTimeoutMs);

      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      child.stdin?.end();
      let stdoutCarry = "";
      let stderrCarry = "";
      const stdoutRedactor = createLineStreamRedactor();
      const stderrRedactor = createLineStreamRedactor();
      const emitRedactedLines = (
        lines: string[],
        trailingNewline: boolean,
        which: "stdout" | "stderr",
        streamLogPath?: string,
      ) => {
        if (lines.length === 0) return;
        const redactor = which === "stdout" ? stdoutRedactor : stderrRedactor;
        const redactedLines = lines.map((line) => redactor(line));
        const outputBlock = redactedLines.join("\n") + (trailingNewline ? "\n" : "");
        recentOutput = (recentOutput + outputBlock).slice(-16_384);
        pendingWrites = pendingWrites.then(async () => {
          await appendFile(logPath, outputBlock).catch(() => {});
          if (streamLogPath) await appendFile(streamLogPath, outputBlock).catch(() => {});
        });
        for (const line of redactedLines) {
          if (line.length === 0) continue;
          emitter.emit("event", { type: "line", data: line } satisfies CopilotRunEvent);
        }
      };
      const handleChunk = (
        text: string,
        which: "stdout" | "stderr",
        streamLogPath?: string,
        trackCompletion = false
      ) => {
        lastOutputAt = Date.now();
        if (trackCompletion) completionTracker.push(text);
        const combined = (which === "stdout" ? stdoutCarry : stderrCarry) + text;
        const parts = combined.split("\n");
        const nextCarry = parts.pop() ?? "";
        if (which === "stdout") stdoutCarry = nextCarry;
        else stderrCarry = nextCarry;
        if (parts.length > 0) {
          for (const rawLine of parts) {
            if (which === "stderr" && shutdownBannerObservedAt === null && /^\s*Resume\s+copilot\s+--resume=/.test(rawLine)) {
              shutdownBannerObservedAt = Date.now();
            } else if (
              which === "stdout" &&
              opts.outputFormat === "json" &&
              jsonShutdownObservedAt === null &&
              rawLine.includes("session.shutdown")
            ) {
              try {
                const parsed = JSON.parse(rawLine) as { type?: unknown };
                if (parsed.type === "session.shutdown") jsonShutdownObservedAt = Date.now();
              } catch {
                // Ignore non-JSON lines.
              }
            }
          }
          emitRedactedLines(parts, true, which, streamLogPath);
        }
      };

      child.stdout?.on("data", (text: string) => handleChunk(text, "stdout", opts.stdoutLogPath, true));
      child.stderr?.on("data", (text: string) => handleChunk(text, "stderr", opts.stderrLogPath));

      if (child.pid) {
        const pid = child.pid;
        const pollIntervalMs = opts.exitHangCheck?.pollIntervalMs ?? 10_000;
        const idleBeforeProbeMs = opts.exitHangCheck?.idleBeforeProbeMs ?? 20_000;
        const shutdownBannerDelayMs = opts.exitHangCheck?.shutdownBannerDelayMs ?? 10_000;
        const postShutdownGraceMs = opts.exitHangCheck?.postShutdownGraceMs ?? 30_000;
        const windowsProbeIntervalMs = opts.exitHangCheck?.windowsProbeIntervalMs ?? 25_000;
        const confirmDelayMs = opts.exitHangCheck?.confirmDelayMs ?? 2_000;

        const checkExitHang = async () => {
          if (
            settled ||
            timedOut ||
            reapedExitHang ||
            exitHangCheckInFlight ||
            cancelledRunIds.has(opts.runId) ||
            child.exitCode !== null ||
            child.signalCode !== null
          ) {
            return;
          }
          const now = Date.now();
          const idleMs = now - lastOutputAt;
          const bannerReady =
            shutdownBannerObservedAt !== null && now - shutdownBannerObservedAt >= shutdownBannerDelayMs;
          const jsonShutdownReady =
            jsonShutdownObservedAt !== null && now - jsonShutdownObservedAt >= shutdownBannerDelayMs;
          if (!bannerReady && !jsonShutdownReady && idleMs < idleBeforeProbeMs) return;

          exitHangCheckInFlight = true;
          try {
            let fileShutdown: { shutdownAtMs: number; fileMtimeMs: number } | null = null;
            if (opts.sessionId) {
              fileShutdown = await readCopilotSessionShutdownAt(opts.sessionId, attemptStartedAtMs).catch(() => null);
              if (fileShutdown) {
                fileShutdownObservedAt ??= Math.min(now, fileShutdown.shutdownAtMs);
              } else {
                fileShutdownObservedAt = null;
              }
            }
            const shutdownAt = jsonShutdownObservedAt ?? fileShutdownObservedAt;
            const hasShutdownSignal = bannerReady || shutdownAt !== null;

            if (process.platform === "win32") {
              const minProbeGap = hasShutdownSignal ? Math.min(windowsProbeIntervalMs, shutdownBannerDelayMs) : windowsProbeIntervalMs;
              if (now - lastWindowsProbeAt >= minProbeGap) {
                lastWindowsProbeAt = now;
                const hang = await inspectWindowsProcessExitHang(pid, confirmDelayMs).catch(() => null);
                if (
                  hang?.stuckInExitTeardown &&
                  !settled &&
                  !timedOut &&
                  !cancelledRunIds.has(opts.runId)
                ) {
                  const observedCode = hang.exitCode ?? 0;
                  console.warn(
                    `[Work Board] Native CLI process ${pid} for Run ${opts.runId} deadlocked during Windows exit teardown after recording exit code ${observedCode}; terminating process tree to preserve completion.`
                  );
                  reapedExitHang = true;
                  reapedExitCode = observedCode;
                  try {
                    await stopCopilotProcess(child, { exitCode: observedCode });
                  } catch (error) {
                    reapedExitHang = false;
                    reapedExitCode = null;
                    console.warn("[Work Board] Could not reap exit-deadlocked native CLI process.", pid, error);
                  }
                  return;
                }
              }
            }

            // Cross-platform fallback when the CLI wrote `session.shutdown` yet hung before ExitProcess.
            const checkNow = Date.now();
            const postShutdownIdleMs = checkNow - lastOutputAt;
            const fileQuietEnough =
              !fileShutdown || checkNow - fileShutdown.fileMtimeMs >= idleBeforeProbeMs;
            if (
              shutdownAt !== null &&
              checkNow - shutdownAt >= postShutdownGraceMs &&
              postShutdownIdleMs >= idleBeforeProbeMs &&
              fileQuietEnough &&
              !settled &&
              !timedOut &&
              !cancelledRunIds.has(opts.runId)
            ) {
              const confirmedShutdown =
                jsonShutdownObservedAt !== null ||
                (opts.sessionId
                  ? (await readCopilotSessionShutdownAt(opts.sessionId, attemptStartedAtMs).catch(() => null)) !== null
                  : false);
              if (!confirmedShutdown || settled || timedOut || cancelledRunIds.has(opts.runId)) return;
              console.warn(
                `[Work Board] Native CLI process ${pid} for Run ${opts.runId} remained alive after session.shutdown; terminating stuck teardown process.`
              );
              reapedExitHang = true;
              reapedExitCode = 0;
              try {
                await stopCopilotProcess(child, { exitCode: 0 });
              } catch (error) {
                reapedExitHang = false;
                reapedExitCode = null;
                console.warn("[Work Board] Could not reap post-shutdown hung native CLI process.", pid, error);
              }
            }
          } finally {
            exitHangCheckInFlight = false;
          }
        };

        exitHangTimer = setInterval(() => {
          void checkExitHang();
        }, pollIntervalMs);
        exitHangTimer.unref?.();
      }

      const finish = async (
        exitCode: number | null,
        cancelled: boolean,
        errorMessage?: string,
        incompleteReason: string | null = null,
        rootFinalOutput: string | null = null
      ) => {
        if (stdoutCarry) {
          emitRedactedLines([stdoutCarry], false, "stdout", opts.stdoutLogPath);
          stdoutCarry = "";
        }
        if (stderrCarry) {
          emitRedactedLines([stderrCarry], false, "stderr", opts.stderrLogPath);
          stderrCarry = "";
        }
        await pendingWrites;
        const finalSessionInsights = opts.sessionId
          ? await readCopilotSessionInsights(opts.sessionId).catch(() => null)
          : null;
        const finalStats = runStats.get(opts.runId);
        const wasCancelled = cancelled || cancelledRunIds.has(opts.runId);
        runProcesses.delete(opts.runId);
        runStats.delete(opts.runId);
        cancelledRunIds.delete(opts.runId);
        if (errorMessage) {
          emitter.emit("event", { type: "error", message: errorMessage } satisfies CopilotRunEvent);
        } else {
          emitter.emit("event", {
            type: "exit",
            code: exitCode,
            timedOut,
            cancelled: wasCancelled,
          } satisfies CopilotRunEvent);
        }
        releaseRunEmitter(opts.runId);
        resolve({
          exitCode,
          timedOut,
          cancelled: wasCancelled,
          logPath,
          pid: child.pid ?? null,
          command,
          model,
          cpuTimeMs: finalStats?.cpuTimeMs ?? null,
          peakMemoryMb: finalStats?.memoryMb ?? null,
          finalOutput:
            opts.outputFormat === "json"
              ? null
              : (() => {
                  const raw = rootFinalOutput ?? extractFinalCopilotOutput(recentOutput);
                  return raw ? redactSensitiveToolOutput(raw) : null;
                })(),
          incomplete: incompleteReason !== null,
          incompleteReason,
          continuationCount,
          usage: subtractCopilotTokenUsage(
            finalSessionInsights?.usage ?? null,
            sessionBaseline?.usage ?? null
          ),
        });
      };

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(statsTimer);
        clearInterval(exitHangTimer);
        void finish(null, false, err.message);
      });

      child.on("close", async (rawCode) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(statsTimer);
        clearInterval(exitHangTimer);
        if (stdoutCarry) {
          emitRedactedLines([stdoutCarry], false, "stdout", opts.stdoutLogPath);
          stdoutCarry = "";
        }
        if (stderrCarry) {
          emitRedactedLines([stderrCarry], false, "stderr", opts.stderrLogPath);
          stderrCarry = "";
        }
        const cancelled = cancelledRunIds.has(opts.runId);
        const code =
          reapedExitHang && !cancelled && !timedOut && reapedExitCode !== null
            ? reapedExitCode
            : rawCode;
        const outputCompletion = completionTracker.finish();
        const sessionAttemptInsights = opts.sessionId
          ? await readCopilotSessionInsights(opts.sessionId, sessionEventCursor).catch(() => null)
          : null;
        const completion = sessionAttemptInsights?.completion ?? outputCompletion;
        const writeRetryNotice = async (notice: string) => {
          emitter.emit("event", { type: "line", data: notice } satisfies CopilotRunEvent);
          await appendFile(logPath, `${notice}\n`).catch(() => {});
          if (opts.stdoutLogPath) {
            await appendFile(opts.stdoutLogPath, `${notice}\n`).catch(() => {});
          }
        };

        const shouldStepDownEffort =
          code !== 0 &&
          !timedOut &&
          !cancelled &&
          effortRetryCount < 4 &&
          Boolean(activeReasoningEffort) &&
          isUnsupportedReasoningEffortError(recentOutput);

        if (shouldStepDownEffort) {
          await pendingWrites;
          runProcesses.delete(opts.runId);
          runStats.delete(opts.runId);
          effortRetryCount++;
          const previousEffort = activeReasoningEffort;
          activeReasoningEffort = stepDownReasoningEffort(previousEffort);
          const notice = activeReasoningEffort
            ? `[CodeBoard] Reasoning effort "${previousEffort}" is not supported by "${model ?? "default"}"; retrying with "${activeReasoningEffort}".`
            : `[CodeBoard] Reasoning effort "${previousEffort}" is not supported by "${model ?? "default"}"; retrying with model default effort.`;
          await writeRetryNotice(notice);
          const nextSessionCursor = sessionAttemptInsights?.eventCount ?? sessionEventCursor;
          startAttempt(
            model,
            continuationCount,
            resumeSession,
            automaticContinuation,
            nextSessionCursor,
          );
          return;
        }

        const shouldDropLongContext =
          code !== 0 &&
          !timedOut &&
          !cancelled &&
          !contextTierDropped &&
          activeContextTier === "long_context" &&
          isUnsupportedContextTierError(recentOutput);

        if (shouldDropLongContext) {
          await pendingWrites;
          runProcesses.delete(opts.runId);
          runStats.delete(opts.runId);
          contextTierDropped = true;
          activeContextTier = null;
          const notice = `[CodeBoard] Context tier "long_context" is not supported by "${model ?? "default"}"; retrying with default context.`;
          await writeRetryNotice(notice);
          const nextSessionCursor = sessionAttemptInsights?.eventCount ?? sessionEventCursor;
          startAttempt(
            model,
            continuationCount,
            resumeSession,
            automaticContinuation,
            nextSessionCursor,
          );
          return;
        }

        const shouldFallback =
          code !== 0 &&
          !timedOut &&
          !cancelled &&
          !fallbackAttempted &&
          fallbackModel &&
          isModelUnavailableError(recentOutput);

        if (shouldFallback) {
          await pendingWrites;
          runProcesses.delete(opts.runId);
          runStats.delete(opts.runId);
          fallbackAttempted = true;
          activeReasoningEffort = opts.reasoningEffort ?? null;
          activeContextTier = opts.contextTier ?? null;
          effortRetryCount = 0;
          contextTierDropped = false;
          const notice = `[CodeBoard] Model "${model}" is unavailable; retrying with fallback "${fallbackModel}".`;
          await writeRetryNotice(notice);
          const nextSessionCursor = sessionAttemptInsights?.eventCount ?? sessionEventCursor;
          startAttempt(
            fallbackModel,
            continuationCount,
            resumeSession,
            automaticContinuation,
            nextSessionCursor
          );
          return;
        }

        const completionEvidenceMissing =
          !completion.taskComplete && completion.rootFinalOutput === null;
        const cancelledWithoutFinal =
          completion.cancelledSubagents.length > 0 && completionEvidenceMissing;
        const failedWithoutFinal =
          completion.failedSubagents.length > 0 && completionEvidenceMissing;
        const abortedWithoutFinal = completion.aborted && completionEvidenceMissing;
        const sessionTailIncomplete = Boolean(sessionAttemptInsights?.incompleteTail);
        const sessionEvidenceUnavailable =
          (opts.outputFormat ?? "text") === "text" &&
          Boolean(opts.sessionId) &&
          sessionAttemptInsights === null;
        const completionEvidenceAvailable =
          (opts.outputFormat ?? "text") === "json" || sessionAttemptInsights !== null;
        const incompleteRun =
          code === 0 &&
          !timedOut &&
          !cancelled &&
          (sessionEvidenceUnavailable ||
            sessionTailIncomplete ||
            (completionEvidenceAvailable &&
              (completion.openSubagents.length > 0 ||
                completion.openTools.length > 0 ||
                cancelledWithoutFinal ||
                failedWithoutFinal ||
                abortedWithoutFinal ||
                completionEvidenceMissing)));
        if (
          incompleteRun &&
          opts.sessionId &&
          continuationCount < maxIncompleteContinuations
        ) {
          await pendingWrites;
          runProcesses.delete(opts.runId);
          runStats.delete(opts.runId);
          const issue = sessionTailIncomplete
            ? "the session history ended with an incomplete record"
            : completion.openSubagents.length
            ? `${completion.openSubagents.length} background sub-agent(s) were still active (${completion.openSubagents.map((agent) => agent.name).join(", ")})`
            : completion.openTools.length
              ? `${completion.openTools.length} tool call(s) were still active (${completion.openTools.map((tool) => tool.name).join(", ")})`
              : completion.cancelledSubagents.length
                ? `${completion.cancelledSubagents.length} background sub-agent(s) were cancelled (${completion.cancelledSubagents.map((agent) => agent.name).join(", ")})`
                : completion.failedSubagents.length
                  ? `${completion.failedSubagents.length} background sub-agent(s) failed (${completion.failedSubagents.map((agent) => agent.name).join(", ")})`
                  : completion.aborted
                    ? "the session aborted before a root-level final response"
                    : sessionEvidenceUnavailable
                      ? "session completion evidence could not be read"
            : "no root-level final response was emitted";
          const notice = `[Work Board] Copilot exited before completion: ${issue}. Resuming the same session (${continuationCount + 1}/${maxIncompleteContinuations}).`;
          emitter.emit("event", { type: "line", data: notice } satisfies CopilotRunEvent);
          await appendFile(logPath, `${notice}\n`).catch(() => {});
          if (opts.stdoutLogPath) {
            await appendFile(opts.stdoutLogPath, `${notice}\n`).catch(() => {});
          }
          startAttempt(
            model,
            continuationCount + 1,
            true,
            true,
            sessionAttemptInsights?.eventCount ?? sessionEventCursor
          );
          return;
        }

        const incompleteReason = incompleteRun
          ? sessionTailIncomplete
            ? `Copilot session history ended with an incomplete record after ${continuationCount} automatic continuation attempt(s).`
            : completion.openSubagents.length
            ? `Copilot exited with ${completion.openSubagents.length} unfinished background sub-agent(s) after ${continuationCount} automatic continuation attempt(s).`
            : completion.openTools.length
              ? `Copilot exited with ${completion.openTools.length} unfinished tool call(s) after ${continuationCount} automatic continuation attempt(s).`
              : completion.cancelledSubagents.length
                ? `Copilot exited after cancelling ${completion.cancelledSubagents.length} background sub-agent(s) and exhausting ${continuationCount} automatic continuation attempt(s).`
                : completion.failedSubagents.length
                  ? `Copilot exited after ${completion.failedSubagents.length} background sub-agent(s) failed and exhausting ${continuationCount} automatic continuation attempt(s).`
                  : completion.aborted
                    ? `Copilot aborted before a root-level final response after ${continuationCount} automatic continuation attempt(s).`
                    : sessionEvidenceUnavailable
                      ? `Copilot session completion evidence remained unavailable after ${continuationCount} automatic continuation attempt(s).`
            : `Copilot exited without a root-level final response after ${continuationCount} automatic continuation attempt(s).`
          : null;

        await finish(code, cancelled, undefined, incompleteReason, completion.rootFinalOutput);
      });
    };

    startAttempt(
      requestedModel,
      0,
      opts.resumeSession === true,
      false,
      sessionBaseline?.eventCount ?? 0
    );
  }).finally(async () => {
    if (!promptFilePath) return;
    try {
      await rm(/* turbopackIgnore: true */ promptFilePath, { force: true });
      await rmdir(path.dirname(promptFilePath));
    } catch (error) {
      console.warn("[Work Board] Could not remove the temporary native CLI Prompt file.", error);
    }
  });
}

export function resolveCopilotTimeoutMs(
  timeoutSeconds: number | null | undefined
): number | null {
  return timeoutSeconds === null ? null : (timeoutSeconds ?? 1800) * 1000;
}
