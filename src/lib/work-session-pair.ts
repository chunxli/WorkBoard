import { z } from "zod";
import { sessionExecutionOverridesSchema } from "@/lib/session-execution-settings";

export const MAX_WORK_SESSIONS = 5;
export const MIN_MULTI_SESSIONS = 2;

export const pairedWorkLanes = ["CLI", "CASEIQ"] as const;
export type PairedWorkLane = typeof pairedWorkLanes[number];

export const pairedLaneInfo = {
  CLI: { label: "Copilot CLI", folder: "copilot-cli" },
  CASEIQ: { label: "CaseIQ", folder: "caseiq" },
} as const;

export interface WorkSessionPairIds {
  cliSessionId: string;
  caseIqSessionId: string;
}

export interface WorkSessionSlotLike {
  position: number;
  slotKey: string;
  label: string;
  engine: string;
  sessionId: string;
  resultsRoot: string;
  folderName: string;
  agent?: string | null;
  model?: string | null;
  fallbackModel?: string | null;
  contextTier?: string | null;
  reasoningEffort?: string | null;
  permissionMode?: string;
  outputFormat?: string;
  timeoutSeconds?: number | null;
}

export interface ResolvedWorkSessionSlot {
  position: number;
  slotKey: string;
  label: string;
  engine: PairedWorkLane;
  sessionId: string;
  resultsRoot: string;
  folderName: string;
  agent: string | null;
  model: string | null;
  fallbackModel: string | null;
  contextTier: string | null;
  reasoningEffort: string | null;
  permissionMode: "default" | "full";
  outputFormat: "text" | "json";
  timeoutSeconds: number | null;
}

export interface WorkSessionGroupContainer {
  sessionPair?: WorkSessionPairIds | null;
  sessionSlots?: readonly WorkSessionSlotLike[] | null;
}

export function pairedSessionId(pair: WorkSessionPairIds, lane: PairedWorkLane): string {
  return lane === "CLI" ? pair.cliSessionId : pair.caseIqSessionId;
}

export function pairedOutputFolder(pair: WorkSessionPairIds): string {
  return `work-results-${pair.cliSessionId}`;
}

export function pairedWorkLane(pair: WorkSessionPairIds, sessionId: string | null): PairedWorkLane | null {
  return pairedWorkLanes.find((lane) => pairedSessionId(pair, lane) === sessionId) ?? null;
}

export function resolveWorkSessionSlots(
  work: WorkSessionGroupContainer | null | undefined,
): ResolvedWorkSessionSlot[] | null {
  if (!work) return null;
  if (work.sessionSlots && work.sessionSlots.length > 0) {
    return [...work.sessionSlots]
      .sort((a, b) => a.position - b.position)
      .map((slot) => ({
        position: slot.position,
        slotKey: slot.slotKey,
        label: slot.label,
        engine: slot.engine === "CASEIQ" ? "CASEIQ" : "CLI",
        sessionId: slot.sessionId,
        resultsRoot: slot.resultsRoot,
        folderName: slot.folderName,
        agent: slot.agent ?? null,
        model: slot.model ?? null,
        fallbackModel: slot.fallbackModel ?? null,
        contextTier: slot.contextTier ?? null,
        reasoningEffort: slot.reasoningEffort ?? null,
        permissionMode: slot.permissionMode === "full" ? "full" : "default",
        outputFormat: slot.outputFormat === "json" ? "json" : "text",
        timeoutSeconds: slot.timeoutSeconds ?? null,
      }));
  }
  if (work.sessionPair) {
    const root = pairedOutputFolder(work.sessionPair);
    return [
      {
        position: 0,
        slotKey: "CLI",
        label: pairedLaneInfo.CLI.label,
        engine: "CLI",
        sessionId: work.sessionPair.cliSessionId,
        resultsRoot: root,
        folderName: pairedLaneInfo.CLI.folder,
        agent: null,
        model: null,
        fallbackModel: null,
        contextTier: null,
        reasoningEffort: null,
        permissionMode: "default",
        outputFormat: "text",
        timeoutSeconds: null,
      },
      {
        position: 1,
        slotKey: "CASEIQ",
        label: pairedLaneInfo.CASEIQ.label,
        engine: "CASEIQ",
        sessionId: work.sessionPair.caseIqSessionId,
        resultsRoot: root,
        folderName: pairedLaneInfo.CASEIQ.folder,
        agent: null,
        model: null,
        fallbackModel: null,
        contextTier: null,
        reasoningEffort: null,
        permissionMode: "default",
        outputFormat: "json",
        timeoutSeconds: null,
      },
    ];
  }
  return null;
}

export function findWorkSessionSlotBySessionId(
  work: WorkSessionGroupContainer | null | undefined,
  sessionId: string | null | undefined,
): ResolvedWorkSessionSlot | null {
  if (!sessionId) return null;
  const slots = resolveWorkSessionSlots(work);
  return slots?.find((slot) => slot.sessionId === sessionId) ?? null;
}

export function findWorkSessionSlotByKey(
  work: WorkSessionGroupContainer | null | undefined,
  slotKey: string | null | undefined,
): ResolvedWorkSessionSlot | null {
  if (!slotKey) return null;
  const slots = resolveWorkSessionSlots(work);
  return slots?.find((slot) => slot.slotKey === slotKey) ?? null;
}

export function workSessionOutputRoot(work: WorkSessionGroupContainer | null | undefined): string | null {
  const slots = resolveWorkSessionSlots(work);
  return slots?.[0]?.resultsRoot ?? null;
}

export function isLegacyTwoLanePair(slots: readonly ResolvedWorkSessionSlot[] | null): boolean {
  return Boolean(
    slots &&
      slots.length === 2 &&
      slots[0].slotKey === "CLI" &&
      slots[0].engine === "CLI" &&
      slots[1].slotKey === "CASEIQ" &&
      slots[1].engine === "CASEIQ",
  );
}

const laneSchema = z.enum(pairedWorkLanes);

export const workSessionStartSpecSchema = z
  .object({
    engine: laneSchema,
    label: z.string().trim().min(1).max(60).optional(),
    agent: z.string().trim().max(200).nullish(),
    model: z.string().trim().max(200).nullish(),
    fallbackModel: z.string().trim().max(200).nullish(),
    contextTier: z.enum(["default", "long_context"]).nullish(),
    reasoningEffort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"]).nullish(),
    permissionMode: z.enum(["default", "full"]).default("default"),
    outputFormat: z.enum(["text", "json"]).default("text"),
    timeoutSeconds: z.number().int().min(30).max(86400).nullable().default(null),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.model && value.fallbackModel === value.model) {
      ctx.addIssue({
        code: "custom",
        path: ["fallbackModel"],
        message: "Fallback model must differ from the primary model",
      });
    }
  });

export type WorkSessionStartSpec = z.infer<typeof workSessionStartSpecSchema>;

export function buildMultiSessionSlots(
  sessions: readonly WorkSessionStartSpec[],
  groupId: string,
  sessionIds: readonly string[],
): ResolvedWorkSessionSlot[] {
  const engineTotals = new Map<PairedWorkLane, number>();
  for (const session of sessions) {
    engineTotals.set(session.engine, (engineTotals.get(session.engine) ?? 0) + 1);
  }
  const engineCounts = new Map<PairedWorkLane, number>();
  const resultsRoot = `work-results-${groupId}`;

  return sessions.map((session, index) => {
    const seq = (engineCounts.get(session.engine) ?? 0) + 1;
    engineCounts.set(session.engine, seq);
    const totalForEngine = engineTotals.get(session.engine) ?? 1;
    const baseInfo = pairedLaneInfo[session.engine];
    const autoLabel = totalForEngine > 1 ? `${baseInfo.label} ${seq}` : baseInfo.label;
    const folderName = totalForEngine > 1 ? `${baseInfo.folder}-${seq}` : baseInfo.folder;
    const isCaseIq = session.engine === "CASEIQ";

    return {
      position: index,
      slotKey: `s${index + 1}`,
      label: session.label?.trim() || autoLabel,
      engine: session.engine,
      sessionId: sessionIds[index],
      resultsRoot,
      folderName,
      agent: session.agent?.trim() || null,
      model: session.model?.trim() || null,
      fallbackModel: session.fallbackModel?.trim() || null,
      contextTier: session.contextTier ?? null,
      reasoningEffort: session.reasoningEffort ?? null,
      permissionMode: isCaseIq ? "default" : session.permissionMode,
      outputFormat: isCaseIq ? "json" : session.outputFormat,
      timeoutSeconds: session.timeoutSeconds ?? null,
    };
  });
}

const target = z
  .object({
    lane: laneSchema,
    slotKey: z.string().trim().min(1).max(64).optional(),
    expectedParentRunId: z.string().min(1).max(128),
    executionOverrides: sessionExecutionOverridesSchema.optional(),
  })
  .strict();

const attachmentIds = z.array(z.string().uuid()).max(10).refine((ids) => new Set(ids).size === ids.length);

export const pairedWorkRequest = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("start"),
      sessions: z.array(workSessionStartSpecSchema).min(MIN_MULTI_SESSIONS).max(MAX_WORK_SESSIONS).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("follow-up"),
      requestId: z.uuid(),
      prompt: z.string().trim().max(100_000),
      targets: z
        .array(target)
        .min(1)
        .max(MAX_WORK_SESSIONS)
        .refine(
          (targets) => new Set(targets.map((item) => item.slotKey ?? item.lane)).size === targets.length,
          "Duplicate session target",
        ),
      attachmentIds: attachmentIds.default([]),
    })
    .strict()
    .refine((value) => value.prompt.length > 0 || value.attachmentIds.length > 0, "Enter a prompt or attach a file."),
]);

export type PairedWorkFollowUp = Extract<z.infer<typeof pairedWorkRequest>, { action: "follow-up" }>;

export const pairedWorkReceipt = z
  .object({
    runs: z
      .array(
        z
          .object({
            lane: laneSchema,
            slotKey: z.string().trim().min(1).max(64).optional(),
            label: z.string().trim().min(1).max(60).optional(),
            runId: z.uuid(),
            sessionId: z.uuid(),
            queued: z.boolean(),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_WORK_SESSIONS),
  })
  .strict();

export type PairedWorkReceipt = z.infer<typeof pairedWorkReceipt>;

export function readPairedFollowUpReceipt(
  value: unknown,
  destinations: readonly {
    lane: PairedWorkLane;
    slotKey?: string;
    sessionId: string;
  }[],
): PairedWorkReceipt | null {
  const parsed = pairedWorkReceipt.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.runs.length !== destinations.length ||
    new Set(parsed.data.runs.map((run) => run.runId)).size !== destinations.length
  ) {
    return null;
  }
  const runs: PairedWorkReceipt["runs"] = [];
  for (const dest of destinations) {
    const destKey = dest.slotKey ?? dest.lane;
    const run = parsed.data.runs.find(
      (candidate) =>
        candidate.lane === dest.lane &&
        (candidate.slotKey ?? candidate.lane) === destKey &&
        candidate.sessionId === dest.sessionId,
    );
    if (!run) return null;
    runs.push(run);
  }
  return { runs };
}
