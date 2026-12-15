import { open } from "node:fs/promises";
import { CopilotCompletionTracker, type CopilotCompletionSummary } from "@/lib/copilot-completion";
import { getCopilotSessionEventsPath, readCopilotSessionSnapshot } from "@/lib/copilot-session-compat";

interface ModelUsageMetrics {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
}

export interface CopilotTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  models: string[];
  modelUsage: Record<string, ModelUsageMetrics>;
}

export interface CopilotSessionInsights {
  eventCount: number;
  completion: CopilotCompletionSummary;
  usage: CopilotTokenUsage | null;
  incompleteTail?: boolean;
}

function nonNegativeNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : 0;
}

function tokenDetail(data: Record<string, unknown>, name: string): number {
  const details = data.tokenDetails as Record<string, { tokenCount?: unknown }> | undefined;
  return nonNegativeNumber(details?.[name]?.tokenCount);
}

function parseUsage(event: unknown): CopilotTokenUsage | null {
  if (!event || typeof event !== "object") return null;
  const candidate = event as { type?: unknown; data?: Record<string, unknown> };
  if (candidate.type !== "session.shutdown" || !candidate.data) return null;

  const modelMetrics = candidate.data.modelMetrics as Record<string, {
    requests?: { count?: unknown };
    usage?: Record<string, unknown>;
  }> | undefined;
  const modelUsage: Record<string, ModelUsageMetrics> = {};
  for (const [model, metrics] of Object.entries(modelMetrics ?? {})) {
    const usage = metrics.usage ?? {};
    modelUsage[model] = {
      requests: nonNegativeNumber(metrics.requests?.count),
      inputTokens: nonNegativeNumber(usage.inputTokens),
      outputTokens: nonNegativeNumber(usage.outputTokens),
      cacheReadTokens: nonNegativeNumber(usage.cacheReadTokens),
      cacheWriteTokens: nonNegativeNumber(usage.cacheWriteTokens),
      reasoningTokens: nonNegativeNumber(usage.reasoningTokens),
    };
  }

  const uncachedInputTokens = tokenDetail(candidate.data, "input");
  const cacheReadTokens = tokenDetail(candidate.data, "cache_read");
  const cacheWriteTokens = tokenDetail(candidate.data, "cache_write");
  const detailInputTokens = uncachedInputTokens + cacheReadTokens + cacheWriteTokens;
  const modelValues = Object.values(modelUsage);
  return {
    inputTokens: detailInputTokens || modelValues.reduce((total, item) => total + item.inputTokens, 0),
    outputTokens: tokenDetail(candidate.data, "output") || modelValues.reduce((total, item) => total + item.outputTokens, 0),
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens: modelValues.reduce((total, item) => total + item.reasoningTokens, 0),
    models: Object.keys(modelUsage),
    modelUsage,
  };
}

export function analyzeCopilotSessionEvents(
  events: unknown[],
  fromEvent = 0,
  incompleteTail = false
): CopilotSessionInsights {
  const tracker = new CopilotCompletionTracker();
  for (const event of events.slice(fromEvent)) {
    tracker.push(`${JSON.stringify(event)}\n`);
  }
  let usage: CopilotTokenUsage | null = null;
  for (let index = events.length - 1; index >= 0 && !usage; index--) {
    usage = parseUsage(events[index]);
  }
  const finished = tracker.finish();
  const completion = incompleteTail
    ? { ...finished, taskComplete: false, sessionIdle: false }
    : finished;
  return { eventCount: events.length, completion, usage, incompleteTail };
}

export async function readCopilotSessionInsights(
  sessionId: string,
  fromEvent = 0
): Promise<CopilotSessionInsights> {
  let snapshot = await readCopilotSessionSnapshot(sessionId);
  if (snapshot.incompleteTail) {
    // Allow a brief flush window if the child process is still writing the final newline.
    for (const delayMs of [50, 150]) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      snapshot = await readCopilotSessionSnapshot(sessionId);
      if (!snapshot.incompleteTail) break;
    }
  }
  return analyzeCopilotSessionEvents(
    snapshot.events,
    fromEvent,
    snapshot.incompleteTail
  );
}

export function subtractCopilotTokenUsage(
  current: CopilotTokenUsage | null,
  baseline: CopilotTokenUsage | null
): CopilotTokenUsage | null {
  if (!current) return null;
  const difference = (key: keyof Omit<CopilotTokenUsage, "models" | "modelUsage">) =>
    Math.max(0, current[key] - (baseline?.[key] ?? 0));
  const modelUsage: Record<string, ModelUsageMetrics> = {};
  for (const [model, usage] of Object.entries(current.modelUsage)) {
    const prior = baseline?.modelUsage[model];
    const delta = {
      requests: Math.max(0, usage.requests - (prior?.requests ?? 0)),
      inputTokens: Math.max(0, usage.inputTokens - (prior?.inputTokens ?? 0)),
      outputTokens: Math.max(0, usage.outputTokens - (prior?.outputTokens ?? 0)),
      cacheReadTokens: Math.max(0, usage.cacheReadTokens - (prior?.cacheReadTokens ?? 0)),
      cacheWriteTokens: Math.max(0, usage.cacheWriteTokens - (prior?.cacheWriteTokens ?? 0)),
      reasoningTokens: Math.max(0, usage.reasoningTokens - (prior?.reasoningTokens ?? 0)),
    };
    if (delta.requests > 0 || delta.inputTokens > 0 || delta.outputTokens > 0) {
      modelUsage[model] = delta;
    }
  }
  return {
    inputTokens: difference("inputTokens"),
    outputTokens: difference("outputTokens"),
    cacheReadTokens: difference("cacheReadTokens"),
    cacheWriteTokens: difference("cacheWriteTokens"),
    reasoningTokens: difference("reasoningTokens"),
    models: Object.keys(modelUsage),
    modelUsage,
  };
}

export interface CopilotSessionShutdownSignal {
  shutdownAtMs: number;
  fileMtimeMs: number;
}

const SESSION_SHUTDOWN_TAIL_BYTES = 64 * 1024;

/**
 * Reads only the tail of a session's events.jsonl (bounded to 64 KiB) and returns a signal
 * when the very last complete event is `session.shutdown` written on or after `afterMs`.
 */
export async function readCopilotSessionShutdownAt(
  sessionId: string,
  afterMs: number,
  baseDirectory?: string,
): Promise<CopilotSessionShutdownSignal | null> {
  let eventsPath: string;
  try {
    eventsPath = getCopilotSessionEventsPath(sessionId, baseDirectory);
  } catch {
    return null;
  }
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(/* turbopackIgnore: true */ eventsPath, "r");
    const info = await handle.stat();
    if (info.size <= 0) return null;
    const readSize = Math.min(info.size, SESSION_SHUTDOWN_TAIL_BYTES);
    const offset = info.size - readSize;
    const buffer = Buffer.allocUnsafe(readSize);
    const { bytesRead } = await handle.read(buffer, 0, readSize, offset);
    if (bytesRead <= 0) return null;
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    // Require a trailing newline so we never act on a partially flushed final record.
    if (!/\r?\n\s*$/.test(text)) return null;
    const lines = text.split(/\r?\n/);
    if (offset > 0) lines.shift();
    let lastLine = "";
    for (let index = lines.length - 1; index >= 0; index--) {
      const candidate = lines[index]?.trim();
      if (candidate) {
        lastLine = candidate;
        break;
      }
    }
    if (!lastLine) return null;
    const parsed = JSON.parse(lastLine) as { type?: unknown; timestamp?: unknown };
    if (parsed.type !== "session.shutdown") return null;
    const eventTimeMs =
      typeof parsed.timestamp === "string" && Number.isFinite(Date.parse(parsed.timestamp))
        ? Date.parse(parsed.timestamp)
        : info.mtimeMs;
    if (eventTimeMs < afterMs - 2_000) return null;
    return { shutdownAtMs: eventTimeMs, fileMtimeMs: info.mtimeMs };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export function serializeCopilotTokenUsage(usage: CopilotTokenUsage | null) {
  return {
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    cacheReadTokens: usage?.cacheReadTokens ?? null,
    cacheWriteTokens: usage?.cacheWriteTokens ?? null,
    reasoningTokens: usage?.reasoningTokens ?? null,
    modelsUsed: usage?.models.length ? JSON.stringify(usage.models) : null,
  };
}