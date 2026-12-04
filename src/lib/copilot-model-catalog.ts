import { z } from "zod";

export const REASONING_EFFORT_LEVELS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type CopilotReasoningEffort = (typeof REASONING_EFFORT_LEVELS)[number];

export const copilotModelOptionSchema = z.object({
  id: z.string().min(1),
  availability: z.enum(["available", "unavailable", "unverified"]),
  reason: z.string().nullable(),
  supportedReasoningEfforts: z.array(z.enum(REASONING_EFFORT_LEVELS)).optional(),
  supportsReasoningEffort: z.boolean().optional(),
  supportsLongContext: z.boolean().optional(),
});
export const copilotModelCatalogSchema = z.object({
  models: z.array(z.string()),
  modelOptions: z.array(copilotModelOptionSchema),
  verified: z.boolean(),
  checkedAt: z.string().nullable(),
  error: z.string().optional(),
  warning: z.string().optional(),
});
export type CopilotModelOption = z.infer<typeof copilotModelOptionSchema>;
export type CopilotModelCatalog = z.infer<typeof copilotModelCatalogSchema>;

export interface AccountModel {
  id: string;
  policy?: { state: "enabled" | "disabled" | "unconfigured" };
  supportedReasoningEfforts?: readonly string[];
  capabilities?: {
    supports?: {
      reasoningEffort?: boolean;
      reasoning_effort?: readonly string[];
    };
  };
  billing?: {
    tokenPrices?: {
      longContext?: unknown;
    };
  };
}

const VALID_EFFORT_SET = new Set<string>(REASONING_EFFORT_LEVELS);

function extractSupportedEfforts(model: AccountModel): CopilotReasoningEffort[] | undefined {
  const raw = Array.isArray(model.supportedReasoningEfforts)
    ? model.supportedReasoningEfforts
    : Array.isArray(model.capabilities?.supports?.reasoning_effort)
      ? model.capabilities.supports.reasoning_effort
      : undefined;
  if (!raw) return undefined;
  return raw.filter((item): item is CopilotReasoningEffort => VALID_EFFORT_SET.has(item));
}

export function buildModelCatalog(supported: string[], account: AccountModel[] | null): CopilotModelCatalog {
  const accountModels = new Map(account?.map((model) => [model.id, model]) ?? []);
  const ids = [...new Set([...supported, ...accountModels.keys()])].filter((id) => id && id !== "auto");
  const modelOptions: CopilotModelOption[] = ids.map((id) => {
    if (account === null) return { id, availability: "unverified", reason: "Account availability has not been verified." };
    const model = accountModels.get(id);
    if (!model) return { id, availability: "unavailable", reason: "Not available in this Copilot account's model catalog." };
    const supportedReasoningEfforts = extractSupportedEfforts(model);
    const supportsReasoningEffort =
      model.capabilities?.supports?.reasoningEffort !== undefined
        ? Boolean(model.capabilities.supports.reasoningEffort)
        : supportedReasoningEfforts !== undefined
          ? supportedReasoningEfforts.length > 0
          : undefined;
    const supportsLongContext =
      model.billing?.tokenPrices !== undefined
        ? Boolean(model.billing.tokenPrices.longContext)
        : undefined;
    const capabilityMeta = {
      ...(supportedReasoningEfforts !== undefined ? { supportedReasoningEfforts } : {}),
      ...(supportsReasoningEffort !== undefined ? { supportsReasoningEffort } : {}),
      ...(supportsLongContext !== undefined ? { supportsLongContext } : {}),
    };
    if (model.policy?.state === "disabled") {
      return { id, availability: "unavailable", reason: "Disabled by account or organization policy.", ...capabilityMeta };
    }
    if (model.policy?.state === "unconfigured") {
      return { id, availability: "unavailable", reason: "Model policy has not been enabled.", ...capabilityMeta };
    }
    return { id, availability: "available", reason: null, ...capabilityMeta };
  });
  const rank = { available: 0, unverified: 1, unavailable: 2 };
  modelOptions.sort((left, right) => rank[left.availability] - rank[right.availability]);
  return {
    models: modelOptions.filter((model) => model.availability !== "unavailable").map((model) => model.id),
    modelOptions, verified: account !== null, checkedAt: account === null ? null : new Date().toISOString(),
  };
}

export function unverifiedModelCatalog(catalog: CopilotModelCatalog): CopilotModelCatalog {
  return buildModelCatalog(catalog.modelOptions.map((model) => model.id), null);
}

export function modelOptionsForSelection(catalog: CopilotModelCatalog | null, value: string): CopilotModelOption[] {
  const options = catalog?.modelOptions ?? [];
  if (!value || options.some((model) => model.id === value)) return options;
  const availability = value === "auto" ? "available" : catalog?.verified ? "unavailable" : "unverified";
  return [{
    id: value, availability,
    reason: availability === "unavailable" ? "The saved model is not available for this Copilot account."
      : availability === "unverified" ? "The saved model has not been verified." : null,
  }, ...options];
}

export function findCatalogModelOption(
  catalog: CopilotModelCatalog | null | undefined,
  modelId: string | null | undefined,
): CopilotModelOption | null {
  const trimmed = modelId?.trim();
  if (!trimmed || trimmed === "auto" || !catalog) return null;
  return catalog.modelOptions.find((option) => option.id === trimmed) ?? null;
}

export function adaptReasoningEffortForModel(
  catalog: CopilotModelCatalog | null | undefined,
  modelId: string | null | undefined,
  currentEffort: string | null | undefined,
): {
  effort: CopilotReasoningEffort | "";
  adjusted: boolean;
  reason: string | null;
} {
  const effort = (currentEffort?.trim() ?? "") as CopilotReasoningEffort | "";
  if (!effort || !VALID_EFFORT_SET.has(effort)) {
    return { effort: "", adjusted: false, reason: null };
  }
  const option = findCatalogModelOption(catalog, modelId);
  if (!option) {
    return { effort, adjusted: false, reason: null };
  }
  if (
    option.supportsReasoningEffort === false ||
    (option.supportedReasoningEfforts !== undefined && option.supportedReasoningEfforts.length === 0)
  ) {
    return {
      effort: "",
      adjusted: true,
      reason: `${option.id} does not support Think effort; reset to Default.`,
    };
  }
  const supported = option.supportedReasoningEfforts;
  if (!supported || supported.includes(effort)) {
    return { effort, adjusted: false, reason: null };
  }
  const targetIndex = REASONING_EFFORT_LEVELS.indexOf(effort);
  let chosen: CopilotReasoningEffort | null = null;
  for (let i = targetIndex - 1; i >= 0; i--) {
    const candidate = REASONING_EFFORT_LEVELS[i];
    if (supported.includes(candidate)) {
      chosen = candidate;
      break;
    }
  }
  if (!chosen) {
    chosen = supported[0];
  }
  return {
    effort: chosen,
    adjusted: true,
    reason: `${option.id} does not support "${effort}" effort; adjusted to "${chosen}".`,
  };
}

export function adaptContextTierForModel(
  catalog: CopilotModelCatalog | null | undefined,
  modelId: string | null | undefined,
  currentContextTier: string | null | undefined,
): {
  contextTier: "" | "default" | "long_context";
  adjusted: boolean;
  reason: string | null;
} {
  const tier = (currentContextTier?.trim() ?? "") as "" | "default" | "long_context";
  if (tier !== "long_context") {
    return { contextTier: tier, adjusted: false, reason: null };
  }
  const option = findCatalogModelOption(catalog, modelId);
  if (!option || option.supportsLongContext !== false) {
    return { contextTier: tier, adjusted: false, reason: null };
  }
  return {
    contextTier: "",
    adjusted: true,
    reason: `${option.id} does not support long_context; adjusted to Default.`,
  };
}

export function stepDownReasoningEffort(currentEffort: string | null | undefined): CopilotReasoningEffort | null {
  const effort = (currentEffort?.trim() ?? "") as CopilotReasoningEffort | "";
  if (!effort || !VALID_EFFORT_SET.has(effort)) return null;
  const fallbackMap: Record<CopilotReasoningEffort, CopilotReasoningEffort | null> = {
    max: "high",
    xhigh: "high",
    high: "medium",
    medium: "low",
    low: null,
    minimal: null,
    none: null,
  };
  return fallbackMap[effort];
}
