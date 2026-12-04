import { describe, expect, it } from "vitest";
import {
  buildMultiSessionSlots,
  MAX_WORK_SESSIONS,
  pairedWorkRequest,
  readPairedFollowUpReceipt,
} from "./work-session-pair";

const cli = { lane: "CLI", sessionId: "e502ce2d-77f1-46f8-b9f7-af45ae1f1586",
  runId: "feb04b0e-9581-4052-84aa-60729ba8a734", queued: true } as const;
const caseIq = { lane: "CASEIQ", sessionId: "f696eb77-17e0-47aa-aa9e-d1943ffdd869",
  runId: "79454509-3587-4e8d-a5a2-fac006e06d61", queued: false } as const;

describe("paired Follow Up receipt", () => {
  it("uses the frozen destination order and preserves each Run's admission outcome", () => {
    expect(readPairedFollowUpReceipt({ runs: [caseIq, cli] }, [cli, caseIq])).toEqual({ runs: [cli, caseIq] });
  });

  it("confirms exactly one Run for a focused send", () => {
    expect(readPairedFollowUpReceipt({ runs: [caseIq] }, [caseIq])).toEqual({ runs: [caseIq] });
    expect(readPairedFollowUpReceipt({ runs: [cli, caseIq] }, [caseIq])).toBeNull();
  });

  it.each([
    ["partial", [cli]],
    ["wrong Session", [cli, { ...caseIq, sessionId: cli.sessionId }]],
    ["duplicate lane", [cli, { ...cli, runId: caseIq.runId }]],
    ["duplicate Run", [cli, { ...caseIq, runId: cli.runId }]],
    ["invalid Run ID", [cli, { ...caseIq, runId: "../work" }]],
  ])("rejects a %s response instead of reporting a confirmed send", (_, runs) => {
    expect(readPairedFollowUpReceipt({ runs }, [cli, caseIq])).toBeNull();
  });
});

describe("multi-session launch configuration (2-5 sessions)", () => {
  it("accepts 2 to 5 CLI/CaseIQ sessions with independent model/Advanced settings and rejects >5 or <2", () => {
    const valid = pairedWorkRequest.safeParse({
      action: "start",
      sessions: [
        { engine: "CLI", model: "claude-sonnet-4", reasoningEffort: "high", permissionMode: "full" },
        { engine: "CLI", model: "gpt-5.4", contextTier: "long_context" },
        { engine: "CASEIQ", model: "claude-opus-4.6", label: "Deep Triage" },
      ],
    });
    expect(valid.success).toBe(true);

    expect(
      pairedWorkRequest.safeParse({
        action: "start",
        sessions: [{ engine: "CLI" }],
      }).success,
    ).toBe(false);

    expect(
      pairedWorkRequest.safeParse({
        action: "start",
        sessions: Array.from({ length: MAX_WORK_SESSIONS + 1 }, () => ({ engine: "CLI" })),
      }).success,
    ).toBe(false);

    expect(
      pairedWorkRequest.safeParse({
        action: "start",
        sessions: [
          { engine: "CLI", model: "gpt-5.4", fallbackModel: "gpt-5.4" },
          { engine: "CASEIQ" },
        ],
      }).success,
    ).toBe(false);
  });

  it("assigns distinct slot keys, labels, and folder names and enforces CaseIQ defaults", () => {
    const groupId = "11111111-1111-4111-8111-111111111111";
    const ids = [
      "22222222-2222-4222-8222-222222222221",
      "22222222-2222-4222-8222-222222222222",
      "22222222-2222-4222-8222-222222222223",
    ];
    const slots = buildMultiSessionSlots(
      [
        { engine: "CLI", model: "gpt-5.4", permissionMode: "full", outputFormat: "text", timeoutSeconds: 900 },
        { engine: "CLI", model: "claude-sonnet-4", permissionMode: "default", outputFormat: "json", timeoutSeconds: null },
        { engine: "CASEIQ", model: "claude-opus-4.6", permissionMode: "full", outputFormat: "text", timeoutSeconds: 1800 },
      ],
      groupId,
      ids,
    );
    expect(slots.map((s) => ({
      slotKey: s.slotKey,
      label: s.label,
      folderName: s.folderName,
      permissionMode: s.permissionMode,
      outputFormat: s.outputFormat,
    }))).toEqual([
      { slotKey: "s1", label: "Copilot CLI 1", folderName: "copilot-cli-1", permissionMode: "full", outputFormat: "text" },
      { slotKey: "s2", label: "Copilot CLI 2", folderName: "copilot-cli-2", permissionMode: "default", outputFormat: "json" },
      { slotKey: "s3", label: "CaseIQ", folderName: "caseiq", permissionMode: "default", outputFormat: "json" },
    ]);
  });

  it("validates 3-slot follow-up receipts by slotKey and sessionId", () => {
    const s1 = { lane: "CLI", slotKey: "s1", label: "Copilot CLI 1", sessionId: "e502ce2d-77f1-46f8-b9f7-af45ae1f1581", runId: "feb04b0e-9581-4052-84aa-60729ba8a731", queued: false } as const;
    const s2 = { lane: "CLI", slotKey: "s2", label: "Copilot CLI 2", sessionId: "e502ce2d-77f1-46f8-b9f7-af45ae1f1582", runId: "feb04b0e-9581-4052-84aa-60729ba8a732", queued: true } as const;
    const s3 = { lane: "CASEIQ", slotKey: "s3", label: "CaseIQ", sessionId: "e502ce2d-77f1-46f8-b9f7-af45ae1f1583", runId: "feb04b0e-9581-4052-84aa-60729ba8a733", queued: false } as const;
    expect(readPairedFollowUpReceipt({ runs: [s3, s1, s2] }, [s1, s2, s3])).toEqual({ runs: [s1, s2, s3] });
    expect(readPairedFollowUpReceipt({ runs: [s1, s3] }, [s1, s2, s3])).toBeNull();
  });
});
