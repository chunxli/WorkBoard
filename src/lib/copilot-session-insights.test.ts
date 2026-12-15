import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyzeCopilotSessionEvents,
  readCopilotSessionShutdownAt,
  subtractCopilotTokenUsage,
} from "./copilot-session-insights";

describe("Copilot session insights", () => {
  it("detects aborted subagents and extracts shutdown model/token usage", () => {
    const insights = analyzeCopilotSessionEvents([
      { type: "subagent.started", agentId: "analyst-a", data: { agentDisplayName: "Analyst A" } },
      { type: "abort" },
      { type: "subagent.completed", agentId: "analyst-a", data: { cancelled: true } },
      {
        type: "session.shutdown",
        data: {
          tokenDetails: {
            input: { tokenCount: 100 },
            cache_read: { tokenCount: 900 },
            cache_write: { tokenCount: 50 },
            output: { tokenCount: 25 },
          },
          modelMetrics: {
            "gpt-main": {
              requests: { count: 2 },
              usage: {
                inputTokens: 650,
                outputTokens: 15,
                cacheReadTokens: 500,
                cacheWriteTokens: 50,
                reasoningTokens: 7,
              },
            },
            "gpt-analyst": {
              requests: { count: 1 },
              usage: {
                inputTokens: 400,
                outputTokens: 10,
                cacheReadTokens: 400,
                cacheWriteTokens: 0,
                reasoningTokens: 3,
              },
            },
          },
        },
      },
    ]);

    expect(insights.completion.aborted).toBe(true);
    expect(insights.completion.cancelledSubagents).toEqual([
      { id: "analyst-a", name: "Analyst A" },
    ]);
    expect(insights.completion.rootFinalOutput).toBeNull();
    expect(insights.usage).toMatchObject({
      inputTokens: 1050,
      outputTokens: 25,
      cacheReadTokens: 900,
      cacheWriteTokens: 50,
      reasoningTokens: 10,
      models: ["gpt-main", "gpt-analyst"],
    });
  });

  it("subtracts resumed-session usage and reports only models used by this Run", () => {
    const baseline = analyzeCopilotSessionEvents([{
      type: "session.shutdown",
      data: {
        tokenDetails: { input: { tokenCount: 100 }, output: { tokenCount: 10 } },
        modelMetrics: {
          "gpt-main": { requests: { count: 1 }, usage: { inputTokens: 100, outputTokens: 10 } },
        },
      },
    }]).usage;
    const current = analyzeCopilotSessionEvents([{
      type: "session.shutdown",
      data: {
        tokenDetails: { input: { tokenCount: 250 }, output: { tokenCount: 30 } },
        modelMetrics: {
          "gpt-main": { requests: { count: 2 }, usage: { inputTokens: 200, outputTokens: 20 } },
          "gpt-new": { requests: { count: 1 }, usage: { inputTokens: 50, outputTokens: 10 } },
        },
      },
    }]).usage;

    expect(subtractCopilotTokenUsage(current, baseline)).toMatchObject({
      inputTokens: 150,
      outputTokens: 20,
      models: ["gpt-main", "gpt-new"],
    });
  });

  it("reads only the tail of events.jsonl to detect a terminal session.shutdown after the attempt started", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "workboard-shutdown-tail-"));
    try {
      const sessionId = randomUUID();
      const sessionDir = path.join(base, "session-state", sessionId);
      const eventsPath = path.join(sessionDir, "events.jsonl");
      await mkdir(sessionDir, { recursive: true });

      const attemptStart = Date.parse("2026-12-15T03:00:00.000Z");
      const padding = JSON.stringify({ type: "assistant.message", data: { content: "x".repeat(80_000) } });

      // Older shutdown from a previous run should be ignored.
      await writeFile(
        eventsPath,
        `${padding}\n${JSON.stringify({ type: "session.shutdown", timestamp: "2026-12-15T02:55:00.000Z" })}\n`,
        "utf8",
      );
      expect(await readCopilotSessionShutdownAt(sessionId, attemptStart, base)).toBeNull();

      // Incomplete trailing line (no newline) should be ignored.
      await writeFile(
        eventsPath,
        `${padding}\n${JSON.stringify({ type: "session.shutdown", timestamp: "2026-12-15T03:01:00.000Z" })}`,
        "utf8",
      );
      expect(await readCopilotSessionShutdownAt(sessionId, attemptStart, base)).toBeNull();

      // Complete terminal session.shutdown at/after attemptStart should be detected even past 64 KiB.
      await writeFile(
        eventsPath,
        `${padding}\n${JSON.stringify({ type: "session.shutdown", timestamp: "2026-12-15T03:01:00.000Z" })}\n`,
        "utf8",
      );
      const signal = await readCopilotSessionShutdownAt(sessionId, attemptStart, base);
      expect(signal?.shutdownAtMs).toBe(Date.parse("2026-12-15T03:01:00.000Z"));

      // Any subsequent event invalidates the terminal shutdown signal.
      await writeFile(
        eventsPath,
        `${padding}\n${JSON.stringify({ type: "session.shutdown", timestamp: "2026-12-15T03:01:00.000Z" })}\n${JSON.stringify({ type: "session.resume", timestamp: "2026-12-15T03:02:00.000Z" })}\n`,
        "utf8",
      );
      expect(await readCopilotSessionShutdownAt(sessionId, attemptStart, base)).toBeNull();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});