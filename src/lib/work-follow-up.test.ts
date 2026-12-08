import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
const db = vi.hoisted(() => ({ work: vi.fn(), parent: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  work: { findUniqueOrThrow: db.work }, run: { findFirstOrThrow: db.parent, create: db.create },
} }));
import {
  createPendingFollowUpRun,
  getWorkRunQueueKey,
  resolveWorkCliOutputOptions,
  resolveFollowUpExecutionSettings,
} from "./work-executor";
import {
  diffSessionExecutionOverrides,
  sessionExecutionOverridesSchema,
} from "./session-execution-settings";

const work = {
  defaultEngine: "SDK" as const,
  agent: "current-agent",
  model: "current-model",
  fallbackModel: null,
  contextTier: "long_context",
  reasoningEffort: "high",
  permissionMode: "full",
  outputFormat: "text",
  timeoutSeconds: 900,
};

describe("Follow Up Run settings", () => {
  beforeEach(() => { vi.clearAllMocks(); });
  it.each(["SDK", "CLI", "CASEIQ"] as const)("persists attachments and immutable request identity for queued %s Runs", async (engine) => {
    const requestId = randomUUID(); const id = randomUUID();
    const attachments = [{ id, requestId, uploadId: randomUUID(), name: "reference.png", storedName: `${id}-reference.png`,
      size: 12, mediaType: "image/png", sha256: "0".repeat(64) }];
    db.work.mockResolvedValue({ ...work, id: "owning-work", directoryPath: "C:\\owning-work" });
    db.parent.mockResolvedValue({ ...work, engine, ...(engine === "CASEIQ" ? { providerId: "caseiq" } : {}),
      id: "parent-run", copilotSessionId: "same-session", executionPath: "C:\\other-execution-directory" });
    db.create.mockImplementation(async ({ data }) => data);
    const run = await createPendingFollowUpRun({ workId: "owning-work", parentRunId: "parent-run", requestId, prompt: "", attachments, queue: true });
    expect(run).toMatchObject({ id: requestId, status: "PENDING", trigger: "FOLLOW_UP", engine,
      promptSnapshot: "", attachmentsJson: JSON.stringify(attachments), executionPath: "C:\\other-execution-directory", copilotSessionId: "same-session",
      concurrencyMode: "FOLLOW_UP_QUEUED", resumedFromRunId: "parent-run" });
    expect(run.outputDir).toContain("owning-work");
    if (engine === "CASEIQ") expect(run).toMatchObject({ providerId: "caseiq", outputFormat: "json", permissionMode: "default" });
  });
  it("does not convert a legacy CaseIQ Terminal session into a web or ordinary CLI session", async () => {
    db.work.mockResolvedValue({ ...work, id: "owning-work", directoryPath: "C:\\owning-work" });
    db.parent.mockResolvedValue({ ...work, engine: "CLI", providerId: "caseiq", copilotSessionId: "legacy" });
    await expect(createPendingFollowUpRun({ workId: "owning-work", parentRunId: "legacy", prompt: "Next" }))
      .rejects.toThrow("native Terminal");
    expect(db.create).not.toHaveBeenCalled();
  });
  it("does not create a queued message without a parent Run", async () => {
    db.work.mockResolvedValue({ ...work, id: "owning-work", directoryPath: "C:\\owning-work" });
    await expect(createPendingFollowUpRun({ workId: "owning-work", prompt: "Next message", queue: true }))
      .rejects.toThrow("requires a parent Run");
    expect(db.create).not.toHaveBeenCalled();
  });

  it("passes readable text through to the CLI and reserves structured continuation for JSON", () => {
    expect(resolveWorkCliOutputOptions("text")).toEqual({
      outputFormat: "text",
      maxIncompleteContinuations: 3,
    });
    expect(resolveWorkCliOutputOptions("json")).toEqual({
      outputFormat: "json",
      maxIncompleteContinuations: 3,
    });
  });

  it("inherits the direct parent Run settings without mutable Work fallbacks", () => {
    const parent = {
      engine: "CLI" as const,
      agent: null,
      model: null,
      fallbackModel: null,
      contextTier: null,
      reasoningEffort: null,
      permissionMode: "default",
      outputFormat: "json",
      timeoutSeconds: null,
    };

    expect(resolveFollowUpExecutionSettings(work, parent)).toEqual({
      engine: "CLI",
      agent: null,
      model: null,
      fallbackModel: null,
      contextTier: null,
      reasoningEffort: null,
      permissionMode: "default",
      outputFormat: "json",
      timeoutSeconds: null,
    });
  });

  it("uses Work settings for a Follow Up that starts the first session", () => {
    expect(resolveFollowUpExecutionSettings(work, null)).toMatchObject({
      engine: "SDK",
      model: "current-model",
      outputFormat: "text",
      timeoutSeconds: 900,
    });
  });

  it("applies explicit per-session overrides on top of parent Run settings and clears incompatible fallback models", () => {
    const parent = {
      engine: "CLI" as const,
      agent: "planner",
      model: "claude-sonnet-4.6",
      fallbackModel: "gpt-5.4",
      contextTier: "default",
      reasoningEffort: "medium",
      permissionMode: "default",
      outputFormat: "json",
      timeoutSeconds: 600,
    };

    expect(
      resolveFollowUpExecutionSettings(work, parent, {
        model: "gpt-5.4",
        reasoningEffort: "xhigh",
        contextTier: "long_context",
        agent: "reviewer",
      }),
    ).toEqual({
      engine: "CLI",
      agent: "reviewer",
      model: "gpt-5.4",
      fallbackModel: null,
      contextTier: "long_context",
      reasoningEffort: "xhigh",
      permissionMode: "default",
      outputFormat: "json",
      timeoutSeconds: 600,
    });

    // Explicitly switching back to Auto (null) clears fallbackModel too.
    expect(
      resolveFollowUpExecutionSettings(work, parent, {
        model: null,
        reasoningEffort: null,
      }),
    ).toMatchObject({
      model: null,
      fallbackModel: null,
      reasoningEffort: null,
      agent: "planner",
    });

    // SDK ignores CLI-only fallbackModel and agent overrides.
    expect(
      resolveFollowUpExecutionSettings(
        work,
        { ...parent, engine: "SDK", agent: null, fallbackModel: null },
        { model: "gpt-5.4", reasoningEffort: "high", agent: "ignored", fallbackModel: "claude-sonnet-4.6" },
      ),
    ).toMatchObject({
      engine: "SDK",
      model: "gpt-5.4",
      reasoningEffort: "high",
      agent: null,
      fallbackModel: null,
    });
  });

  it("diffs session execution overrides cleanly and rejects matching fallbackModel", () => {
    const baseline = {
      model: "claude-sonnet-4.6",
      fallbackModel: "gpt-5.4",
      contextTier: null,
      reasoningEffort: "medium" as const,
      agent: null,
    };
    expect(diffSessionExecutionOverrides(baseline, baseline, "CLI")).toBeUndefined();
    expect(
      diffSessionExecutionOverrides(
        baseline,
        { ...baseline, model: "gpt-5.4", reasoningEffort: "high" },
        "CLI",
      ),
    ).toEqual({
      model: "gpt-5.4",
      fallbackModel: null,
      reasoningEffort: "high",
    });
    expect(
      sessionExecutionOverridesSchema.safeParse({
        model: "gpt-5.4",
        fallbackModel: "gpt-5.4",
      }).success,
    ).toBe(false);
  });

  it("shares the session queue key between initial Work and Follow Up Runs", () => {
    expect(getWorkRunQueueKey({
      id: "run-1",
      trigger: "FOLLOW_UP",
      copilotSessionId: "session-1",
    })).toBe("session:session-1");
    expect(getWorkRunQueueKey({
      id: "run-2",
      trigger: "WORK",
      copilotSessionId: "session-2",
    })).toBe("session:session-2");
  });
});