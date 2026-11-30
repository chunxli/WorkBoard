import { z } from "zod";

export const workCapabilityScopeSchema = z.enum(["COPILOT", "CASEIQ"]);
export type WorkCapabilityScope = z.infer<typeof workCapabilityScopeSchema>;

export const skillSourceKindSchema = z.enum([
  "project",
  "user",
  "skill-directory",
  "plugin",
  "caseiq-runtime",
  "caseiq-pack",
]);
export type SkillSourceKind = z.infer<typeof skillSourceKindSchema>;

export const availableSkillItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  source: skillSourceKindSchema,
  sourceLabel: z.string().min(1),
  scopes: z.array(workCapabilityScopeSchema).min(1),
  locationLabel: z.string().min(1),
  enabled: z.boolean(),
  disabledReason: z.string().nullable(),
});
export type AvailableSkillItem = z.infer<typeof availableSkillItemSchema>;

export const mcpTransportKindSchema = z.enum(["http", "sse", "stdio", "wam-bridge"]);
export type McpTransportKind = z.infer<typeof mcpTransportKindSchema>;

export const availableMcpItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  transport: mcpTransportKindSchema,
  transportLabel: z.string().min(1),
  targetSummary: z.string().min(1),
  sourceLabel: z.string().min(1),
  scopes: z.array(workCapabilityScopeSchema).min(1),
  enabled: z.boolean(),
  disabledReason: z.string().nullable(),
  tools: z.array(z.string()),
  caseIqApproval: z
    .object({
      mode: z.enum(["automatic", "individual"]),
      approvedToolCount: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type AvailableMcpItem = z.infer<typeof availableMcpItemSchema>;

export const workCapabilitiesResponseSchema = z.object({
  workId: z.string().min(1),
  availableOnHost: z.boolean(),
  unavailableReason: z.string().nullable(),
  paired: z.boolean(),
  activeScopes: z.array(
    z.object({
      scope: workCapabilityScopeSchema,
      label: z.string().min(1),
      sessionId: z.string().nullable(),
    }),
  ),
  hasCaseIqMcpConfigTab: z.boolean(),
  skills: z.array(availableSkillItemSchema),
  mcpServers: z.array(availableMcpItemSchema),
  warnings: z.array(z.string()),
});
export type WorkCapabilitiesResponse = z.infer<typeof workCapabilitiesResponseSchema>;
