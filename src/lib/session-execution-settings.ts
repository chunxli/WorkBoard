import { z } from "zod";
import { REASONING_EFFORT_LEVELS, type CopilotReasoningEffort } from "@/lib/copilot-model-catalog";

export interface SessionExecutionSettings {
  model: string | null;
  fallbackModel: string | null;
  contextTier: "default" | "long_context" | null;
  reasoningEffort: CopilotReasoningEffort | null;
  agent: string | null;
}

export type SessionExecutionOverrides = Partial<SessionExecutionSettings>;

export const EMPTY_SESSION_EXECUTION_SETTINGS: SessionExecutionSettings = {
  model: null,
  fallbackModel: null,
  contextTier: null,
  reasoningEffort: null,
  agent: null,
};

const optionalTrimmedString = z
  .string()
  .trim()
  .max(200)
  .nullable()
  .transform((value) => value || null)
  .optional();

const optionalContextTier = z
  .enum(["default", "long_context"])
  .nullable()
  .optional();

const optionalReasoningEffort = z
  .enum(REASONING_EFFORT_LEVELS)
  .nullable()
  .optional();

export const sessionExecutionOverridesSchema = z
  .object({
    model: optionalTrimmedString,
    fallbackModel: optionalTrimmedString,
    contextTier: optionalContextTier,
    reasoningEffort: optionalReasoningEffort,
    agent: optionalTrimmedString,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.model && value.fallbackModel && value.fallbackModel === value.model) {
      ctx.addIssue({
        code: "custom",
        path: ["fallbackModel"],
        message: "Fallback model must differ from the primary model",
      });
    }
    if (value.model === null && value.fallbackModel) {
      ctx.addIssue({
        code: "custom",
        path: ["fallbackModel"],
        message: "A primary model is required when a fallback model is set",
      });
    }
  });

const VALID_EFFORTS = new Set<string>(REASONING_EFFORT_LEVELS);

export function normalizeSessionExecutionSettings(
  raw?: Partial<{
    model: string | null;
    fallbackModel: string | null;
    contextTier: string | null;
    reasoningEffort: string | null;
    agent: string | null;
  }> | null,
): SessionExecutionSettings {
  const model = raw?.model?.trim() || null;
  const rawFallback = raw?.fallbackModel?.trim() || null;
  const fallbackModel = model && rawFallback && rawFallback !== model ? rawFallback : null;
  const contextTier =
    raw?.contextTier === "default" || raw?.contextTier === "long_context"
      ? raw.contextTier
      : null;
  const reasoningEffort =
    raw?.reasoningEffort && VALID_EFFORTS.has(raw.reasoningEffort)
      ? (raw.reasoningEffort as CopilotReasoningEffort)
      : null;
  const agent = raw?.agent?.trim() || null;
  return { model, fallbackModel, contextTier, reasoningEffort, agent };
}

export function diffSessionExecutionOverrides(
  baseline: SessionExecutionSettings,
  draft: SessionExecutionSettings,
  engine: "CLI" | "SDK" | "CASEIQ" | null | undefined,
): SessionExecutionOverrides | undefined {
  const sdk = engine === "SDK";
  const normalizedBase = normalizeSessionExecutionSettings(baseline);
  const normalizedDraft = normalizeSessionExecutionSettings(draft);
  const overrides: SessionExecutionOverrides = {};

  if (normalizedDraft.model !== normalizedBase.model) {
    overrides.model = normalizedDraft.model;
  }
  if (!sdk && normalizedDraft.fallbackModel !== normalizedBase.fallbackModel) {
    overrides.fallbackModel = normalizedDraft.model ? normalizedDraft.fallbackModel : null;
  }
  if (normalizedDraft.contextTier !== normalizedBase.contextTier) {
    overrides.contextTier = normalizedDraft.contextTier;
  }
  if (normalizedDraft.reasoningEffort !== normalizedBase.reasoningEffort) {
    overrides.reasoningEffort = normalizedDraft.reasoningEffort;
  }
  if (!sdk && normalizedDraft.agent !== normalizedBase.agent) {
    overrides.agent = normalizedDraft.agent;
  }

  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

export function hasSessionExecutionOverrides(
  baseline: SessionExecutionSettings,
  draft: SessionExecutionSettings,
  engine: "CLI" | "SDK" | "CASEIQ" | null | undefined,
): boolean {
  return diffSessionExecutionOverrides(baseline, draft, engine) !== undefined;
}

export function formatSessionSettingsLabel(
  settings: SessionExecutionSettings,
  engine: "CLI" | "SDK" | "CASEIQ" | null | undefined,
): string {
  const parts: string[] = [
    settings.model ?? (engine === "CASEIQ" ? "Auto (CaseIQ)" : "Auto"),
  ];
  if (settings.reasoningEffort) parts.push(settings.reasoningEffort);
  if (settings.contextTier === "long_context") parts.push("long_context");
  if (engine !== "SDK" && settings.agent) parts.push(`@${settings.agent}`);
  return parts.join(" · ");
}
