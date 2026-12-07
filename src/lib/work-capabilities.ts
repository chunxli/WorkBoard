import { lstat, readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import JSON5 from "json5";
import { parse as parseYaml } from "yaml";
import { readCaseIqRegistration } from "@/lib/caseiq-installation";
import {
  caseIqMcpAutomaticMode,
  readCaseIqMcpConfiguration,
  requestedMcpTools,
  type CaseIqMcpConfiguration,
} from "@/lib/caseiq-tool-permissions-state";
import { readCompatibleCopilotSessionEvents } from "@/lib/copilot-session-compat";
import { getCaseIqStateRoot, pathIsWithin } from "@/lib/native-runtime-paths";
import { nativeSessionBindingHome, readNativeSessionBindingSync } from "@/lib/native-session-bindings";
import { workSessionSlotWorkspacePath } from "@/lib/work-pair-directories";
import { resolveWorkSessionSlots, type WorkSessionSlotLike } from "@/lib/work-session-pair";
import { resolveWorkDirectory } from "@/lib/work-files";
import type {
  AvailableMcpItem,
  AvailableSkillItem,
  McpTransportKind,
  SkillSourceKind,
  WorkCapabilitiesResponse,
  WorkCapabilityScope,
} from "@/lib/work-capabilities-types";

const PROJECT_SKILL_LOCATIONS = [
  { relativeDir: ".github/skills", label: "Workspace (.github/skills)" },
  { relativeDir: ".agents/skills", label: "Workspace (.agents/skills)" },
  { relativeDir: ".claude/skills", label: "Workspace (.claude/skills)" },
] as const;

const SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const PACK_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const SUPPORT_IQ_NAME_PATTERN = /^support[-_]?iq$/i;
const MAX_CONFIG_FILE_BYTES = 1024 * 1024;
const MAX_SKILL_FILE_BYTES = 128 * 1024;

export interface InspectWorkCapabilitiesInput {
  workId: string;
  userId: string;
  directoryPath: string;
  workHostname: string | null;
  defaultEngine: string;
  sessionPair: {
    cliSessionId: string;
    caseIqSessionId: string;
  } | null;
  sessionSlots?: readonly WorkSessionSlotLike[] | null;
  runs: {
    id: string;
    engine: string | null;
    providerId: string | null;
    copilotSessionId: string | null;
  }[];
}

export interface InspectWorkCapabilitiesOptions {
  environment?: Readonly<Record<string, string | undefined>>;
  localHostname?: string;
  platform?: NodeJS.Platform;
  caseIqRoot?: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolveCopilotHome(environment: Readonly<Record<string, string | undefined>>): string {
  const explicit = environment.COPILOT_HOME?.trim();
  if (explicit) return path.resolve(/* turbopackIgnore: true */ explicit);
  const home =
    environment.USERPROFILE?.trim() ||
    environment.HOME?.trim() ||
    (environment.HOMEDRIVE && environment.HOMEPATH
      ? path.join(environment.HOMEDRIVE, environment.HOMEPATH)
      : "") ||
    os.homedir();
  return path.join(/* turbopackIgnore: true */ path.resolve(/* turbopackIgnore: true */ home), ".copilot");
}

async function readBoundedText(filePath: string, maxBytes: number): Promise<string | null> {
  try {
    const info = await lstat(/* turbopackIgnore: true */ filePath);
    if (!info.isFile() || info.size > maxBytes) return null;
    return await readFile(/* turbopackIgnore: true */ filePath, "utf8");
  } catch {
    return null;
  }
}

async function readJson5Record(filePath: string): Promise<Record<string, unknown> | null> {
  const raw = await readBoundedText(filePath, MAX_CONFIG_FILE_BYTES);
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON5.parse(raw.replace(/^\uFEFF/, ""));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function sanitizeMcpUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "Unconfigured URL";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return `${parsed.origin}${parsed.pathname}`;
    }
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return trimmed
      .replace(/\/\/[^/?#@]+@/, "//")
      .replace(/[?#][\s\S]*$/, "")
      .slice(0, 200);
  }
}

function isSafeDisplayArg(arg: string): boolean {
  const trimmed = arg.trim();
  if (!trimmed || trimmed.startsWith("-") || trimmed.includes("=")) return false;
  if (/bearer|token|secret|password|key|auth/i.test(trimmed)) return false;
  return trimmed.length <= 120;
}

export function summarizeStdioCommand(
  command: string,
  args: readonly string[],
  env?: Record<string, unknown>,
): { transport: McpTransportKind; transportLabel: string; targetSummary: string } {
  const joinedArgs = args.join(" ");
  if (/supportiq-mcp-bridge\.mjs/i.test(joinedArgs) || /supportiq-mcp-bridge\.mjs/i.test(command)) {
    const configuredUrl =
      typeof env?.SUPPORTIQ_MCP_URL === "string" && env.SUPPORTIQ_MCP_URL.trim()
        ? sanitizeMcpUrl(env.SUPPORTIQ_MCP_URL)
        : typeof process.env.SUPPORTIQ_MCP_URL === "string" && process.env.SUPPORTIQ_MCP_URL.trim()
          ? sanitizeMcpUrl(process.env.SUPPORTIQ_MCP_URL)
          : "SupportIQ endpoint";
    return {
      transport: "wam-bridge",
      transportLabel: "Windows WAM TSE Bridge",
      targetSummary: `${configuredUrl} (via supportiq-mcp-bridge.mjs)`,
    };
  }
  const executable = path.basename(command.trim()) || "stdio";
  const firstPositional = args.find(isSafeDisplayArg);
  if (!firstPositional) {
    return { transport: "stdio", transportLabel: "Local stdio", targetSummary: executable };
  }
  const argDisplay = path.isAbsolute(firstPositional) || firstPositional.includes("\\")
    ? path.basename(firstPositional)
    : firstPositional;
  return {
    transport: "stdio",
    transportLabel: "Local stdio",
    targetSummary: `${executable} ${argDisplay}`,
  };
}

export function parseCatalogSkillMarkdown(
  content: string,
  fallbackFolderName: string,
): { name: string; description: string } | null {
  const normalized = content.replace(/^\uFEFF/, "");
  const lines = normalized.split(/\r?\n/);
  let name = fallbackFolderName.trim();
  let description = "";

  if (lines[0]?.trim() === "---") {
    const closingIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (closingIndex < 0) return null;
    try {
      const frontmatter: unknown = parseYaml(lines.slice(1, closingIndex).join("\n"));
      if (isRecord(frontmatter)) {
        if (typeof frontmatter.name === "string" && frontmatter.name.trim()) {
          name = frontmatter.name.trim();
        }
        if (typeof frontmatter.description === "string" && frontmatter.description.trim()) {
          description = frontmatter.description.replace(/\s+/g, " ").trim();
        }
      }
    } catch {
      return null;
    }
    if (!description) {
      const bodyParagraph = lines
        .slice(closingIndex + 1)
        .map((line) => line.trim())
        .find((line) => line.length > 0 && !line.startsWith("#"));
      if (bodyParagraph) description = bodyParagraph;
    }
  } else {
    return null;
  }

  if (!SKILL_NAME_PATTERN.test(name)) return null;
  return {
    name,
    description: (description || "No description provided.").slice(0, 1024),
  };
}

interface DiscoveredRawSkill {
  name: string;
  description: string;
  source: SkillSourceKind;
  sourceLabel: string;
  scope: WorkCapabilityScope;
  canonicalKey: string;
  locationLabel: string;
  enabled: boolean;
  disabledReason: string | null;
}

async function readSingleSkillFolder(options: {
  skillDir: string;
  folderName: string;
  source: SkillSourceKind;
  sourceLabel: string;
  scope: WorkCapabilityScope;
  locationLabel: string;
  disabledSkills: ReadonlySet<string>;
}): Promise<DiscoveredRawSkill | null> {
  if (!options.folderName || options.folderName.startsWith(".") || options.folderName.startsWith("_")) {
    return null;
  }
  const skillFilePath = path.join(/* turbopackIgnore: true */ options.skillDir, "SKILL.md");
  const raw = await readBoundedText(skillFilePath, MAX_SKILL_FILE_BYTES);
  if (raw === null) return null;
  const parsed = parseCatalogSkillMarkdown(raw, options.folderName);
  if (!parsed) return null;
  const disabled = options.disabledSkills.has(parsed.name.toLowerCase());
  const normalizedPath = process.platform === "win32" ? skillFilePath.toLowerCase() : skillFilePath;
  return {
    name: parsed.name,
    description: parsed.description,
    source: options.source,
    sourceLabel: options.sourceLabel,
    scope: options.scope,
    canonicalKey: `${parsed.name.toLowerCase()}::${normalizedPath}`,
    locationLabel: options.locationLabel,
    enabled: !disabled,
    disabledReason: disabled ? "Disabled in Copilot settings" : null,
  };
}

async function scanSkillCollection(options: {
  rootDir: string;
  source: SkillSourceKind;
  sourceLabel: string;
  scope: WorkCapabilityScope;
  locationPrefix: string;
  disabledSkills: ReadonlySet<string>;
}): Promise<DiscoveredRawSkill[]> {
  let rootInfo;
  try {
    rootInfo = await lstat(/* turbopackIgnore: true */ options.rootDir);
  } catch {
    return [];
  }
  if (!rootInfo.isDirectory()) return [];

  const directSkill = await readSingleSkillFolder({
    skillDir: options.rootDir,
    folderName: path.basename(options.rootDir),
    source: options.source,
    sourceLabel: options.sourceLabel,
    scope: options.scope,
    locationLabel: `${options.locationPrefix}/SKILL.md`,
    disabledSkills: options.disabledSkills,
  });
  if (directSkill) return [directSkill];

  let entries;
  try {
    entries = await readdir(/* turbopackIgnore: true */ options.rootDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const allowSymlinks = options.source !== "project";
  const sorted = entries
    .filter((entry) => (entry.isDirectory() || (allowSymlinks && entry.isSymbolicLink())) && !entry.name.startsWith(".") && !entry.name.startsWith("_"))
    .sort((left, right) => left.name.localeCompare(right.name));

  const discovered = await Promise.all(
    sorted.map((entry) =>
      readSingleSkillFolder({
        skillDir: path.join(/* turbopackIgnore: true */ options.rootDir, entry.name),
        folderName: entry.name,
        source: options.source,
        sourceLabel: options.sourceLabel,
        scope: options.scope,
        locationLabel: `${options.locationPrefix}/${entry.name}/SKILL.md`,
        disabledSkills: options.disabledSkills,
      }),
    ),
  );
  return discovered.filter((item): item is DiscoveredRawSkill => item !== null);
}

function friendlySkillCollectionLabel(directoryPath: string): string {
  const normalized = directoryPath.replace(/[\\/]+$/, "");
  const base = path.basename(normalized);
  if (base.toLowerCase() === "skills") {
    const parent = path.basename(path.dirname(normalized));
    if (parent) return `${parent}/${base}`;
  }
  return base || normalized;
}

async function scanInstalledPluginSkills(
  pluginsRoot: string,
  disabledSkills: ReadonlySet<string>,
): Promise<DiscoveredRawSkill[]> {
  let topEntries;
  try {
    topEntries = await readdir(/* turbopackIgnore: true */ pluginsRoot, { withFileTypes: true });
  } catch {
    return [];
  }
  const results: DiscoveredRawSkill[] = [];
  for (const entry of topEntries.sort((left, right) => left.name.localeCompare(right.name))) {
    if ((!entry.isDirectory() && !entry.isSymbolicLink()) || entry.name.startsWith(".")) continue;
    const candidateDir = path.join(/* turbopackIgnore: true */ pluginsRoot, entry.name);
    const directSkills = await scanSkillCollection({
      rootDir: path.join(/* turbopackIgnore: true */ candidateDir, "skills"),
      source: "plugin",
      sourceLabel: `Plugin (${entry.name})`,
      scope: "COPILOT",
      locationPrefix: `~/.copilot/installed-plugins/${entry.name}/skills`,
      disabledSkills,
    });
    if (directSkills.length > 0) {
      results.push(...directSkills);
      continue;
    }
    let nestedEntries;
    try {
      nestedEntries = await readdir(/* turbopackIgnore: true */ candidateDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const nested of nestedEntries.sort((left, right) => left.name.localeCompare(right.name))) {
      if ((!nested.isDirectory() && !nested.isSymbolicLink()) || nested.name.startsWith(".")) continue;
      const pluginLabel = `${entry.name}/${nested.name}`;
      results.push(
        ...(await scanSkillCollection({
          rootDir: path.join(/* turbopackIgnore: true */ candidateDir, nested.name, "skills"),
          source: "plugin",
          sourceLabel: `Plugin (${pluginLabel})`,
          scope: "COPILOT",
          locationPrefix: `~/.copilot/installed-plugins/${pluginLabel}/skills`,
          disabledSkills,
        })),
      );
    }
  }
  return results;
}

async function collectCopilotSettings(
  copilotHome: string,
  workspaceDirs: readonly string[],
): Promise<{
  skillDirectories: string[];
  disabledMcpServers: Set<string>;
  disabledSkills: Set<string>;
}> {
  const skillDirectories: string[] = [];
  const disabledMcpServers = new Set<string>();
  const disabledSkills = new Set<string>();

  const settingsFiles = [
    path.join(/* turbopackIgnore: true */ copilotHome, "settings.json"),
    ...workspaceDirs.flatMap((dir) => [
      path.join(/* turbopackIgnore: true */ dir, ".github", "copilot", "settings.json"),
      path.join(/* turbopackIgnore: true */ dir, ".github", "copilot", "settings.local.json"),
    ]),
  ];

  for (let index = 0; index < settingsFiles.length; index++) {
    const record = await readJson5Record(settingsFiles[index]);
    if (!record) continue;
    if (index === 0 && Array.isArray(record.skillDirectories)) {
      for (const item of record.skillDirectories) {
        if (typeof item === "string" && item.trim()) {
          skillDirectories.push(item.trim());
        }
      }
    }
    if (Array.isArray(record.disabledMcpServers)) {
      for (const item of record.disabledMcpServers) {
        if (typeof item === "string" && item.trim()) {
          disabledMcpServers.add(item.trim().toLowerCase());
        }
      }
    }
    if (Array.isArray(record.disabledSkills)) {
      for (const item of record.disabledSkills) {
        if (typeof item === "string" && item.trim()) {
          disabledSkills.add(item.trim().toLowerCase());
        }
      }
    }
  }

  return { skillDirectories, disabledMcpServers, disabledSkills };
}

interface ParsedMcpServerEntry {
  name: string;
  transport: McpTransportKind;
  transportLabel: string;
  targetSummary: string;
  sourceLabel: string;
  scope: WorkCapabilityScope;
  enabled: boolean;
  disabledReason: string | null;
  tools: string[];
  caseIqApproval: AvailableMcpItem["caseIqApproval"];
}

function parseMcpServerRecord(options: {
  name: string;
  rawEntry: Record<string, unknown>;
  sourceLabel: string;
  scope: WorkCapabilityScope;
  disabledBySettings: boolean;
  disabledReasonOverride?: string | null;
  platform: NodeJS.Platform;
  caseIqConfiguration: CaseIqMcpConfiguration | null;
}): ParsedMcpServerEntry | null {
  const { name, rawEntry, sourceLabel, scope, platform, caseIqConfiguration } = options;
  const entryDisabled = rawEntry.disabled === true || rawEntry.enabled === false;
  const enabled = !entryDisabled && !options.disabledBySettings && !options.disabledReasonOverride;
  const disabledReason = options.disabledReasonOverride
    ? options.disabledReasonOverride
    : entryDisabled
      ? "Disabled in MCP configuration"
      : options.disabledBySettings
        ? "Disabled in Copilot settings"
        : null;

  const rawType = typeof rawEntry.type === "string" ? rawEntry.type.trim().toLowerCase() : "";
  const url = typeof rawEntry.url === "string" ? rawEntry.url.trim() : "";
  const command = typeof rawEntry.command === "string" ? rawEntry.command.trim() : "";
  const args = Array.isArray(rawEntry.args)
    ? rawEntry.args.filter((item): item is string => typeof item === "string")
    : [];
  const tools = Array.isArray(rawEntry.tools)
    ? rawEntry.tools.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    : ["*"];

  let transport: McpTransportKind;
  let transportLabel: string;
  let targetSummary: string;

  if (rawType === "local" || rawType === "stdio" || (!url && command)) {
    if (!command) return null;
    const summary = summarizeStdioCommand(
      command,
      args,
      isRecord(rawEntry.env) ? rawEntry.env : undefined,
    );
    transport = summary.transport;
    transportLabel = summary.transportLabel;
    targetSummary = summary.targetSummary;
  } else if (url) {
    const cleanUrl = sanitizeMcpUrl(url);
    const isHttpsSupportIq = SUPPORT_IQ_NAME_PATTERN.test(name) && /^https:\/\//i.test(url);
    const fromUserPersonalConfig = sourceLabel.startsWith("Personal (");
    if (platform === "win32" && enabled && isHttpsSupportIq && scope === "COPILOT" && fromUserPersonalConfig) {
      transport = "wam-bridge";
      transportLabel = "Windows WAM TSE Bridge";
      targetSummary = `${cleanUrl} (routed via supportiq-mcp-bridge.mjs)`;
    } else if (platform === "win32" && enabled && isHttpsSupportIq && scope === "CASEIQ" && !sourceLabel.startsWith("Workspace (")) {
      transport = "wam-bridge";
      transportLabel = "HTTP / WAM TSE Bridge";
      targetSummary = `${cleanUrl} (WAM TSE Bridge on task runs)`;
    } else if (rawType === "sse") {
      transport = "sse";
      transportLabel = "SSE";
      targetSummary = cleanUrl;
    } else {
      transport = "http";
      transportLabel = "HTTP";
      targetSummary = cleanUrl;
    }
  } else {
    return null;
  }

  let caseIqApproval: AvailableMcpItem["caseIqApproval"] = null;
  if (scope === "CASEIQ" && caseIqConfiguration) {
    const automatic = caseIqMcpAutomaticMode(caseIqConfiguration, name);
    const approvedTools =
      caseIqConfiguration.servers.find((server) => server.serverName === name)?.approvedTools ?? [];
    caseIqApproval = {
      mode: automatic ? "automatic" : "individual",
      approvedToolCount: approvedTools.length,
    };
  }

  return {
    name,
    transport,
    transportLabel,
    targetSummary,
    sourceLabel,
    scope,
    enabled,
    disabledReason,
    tools,
    caseIqApproval,
  };
}

async function readMcpServersFromFile(options: {
  filePath: string;
  sourceLabel: string;
  scope: WorkCapabilityScope;
  disabledServerNames: ReadonlySet<string>;
  launcherDisabledServerNames?: ReadonlySet<string>;
  platform: NodeJS.Platform;
  caseIqConfiguration: CaseIqMcpConfiguration | null;
}): Promise<Map<string, ParsedMcpServerEntry>> {
  const result = new Map<string, ParsedMcpServerEntry>();
  const record = await readJson5Record(options.filePath);
  if (!record) return result;

  for (const sectionKey of ["mcpServers", "servers"] as const) {
    const section = record[sectionKey];
    if (!isRecord(section)) continue;
    for (const [rawName, rawEntry] of Object.entries(section)) {
      const name = rawName.trim();
      if (!name || !isRecord(rawEntry)) continue;
      const lower = name.toLowerCase();
      const launcherDisabled = options.launcherDisabledServerNames?.has(lower) ?? false;
      const parsed = parseMcpServerRecord({
        name,
        rawEntry,
        sourceLabel: options.sourceLabel,
        scope: options.scope,
        disabledBySettings: options.disabledServerNames.has(lower),
        disabledReasonOverride: launcherDisabled ? "Disabled by CaseIQ launcher for current channel" : null,
        platform: options.platform,
        caseIqConfiguration: options.caseIqConfiguration,
      });
      if (parsed) {
        result.set(lower, parsed);
      }
    }
  }
  return result;
}

const SKILL_SOURCE_ORDER: Record<SkillSourceKind, number> = {
  project: 0,
  "caseiq-runtime": 1,
  "caseiq-pack": 2,
  user: 3,
  plugin: 4,
  "skill-directory": 5,
};

function mergeSkills(rawSkills: readonly DiscoveredRawSkill[]): AvailableSkillItem[] {
  const byKey = new Map<string, AvailableSkillItem>();
  for (const skill of rawSkills) {
    const existing = byKey.get(skill.canonicalKey);
    if (existing) {
      if (!existing.scopes.includes(skill.scope)) {
        existing.scopes = [...existing.scopes, skill.scope];
      }
      if (skill.enabled && !existing.enabled) {
        existing.enabled = true;
        existing.disabledReason = null;
      }
      continue;
    }
    byKey.set(skill.canonicalKey, {
      id: `${skill.source}:${skill.scope}:${skill.name}:${byKey.size}`,
      name: skill.name,
      description: skill.description,
      source: skill.source,
      sourceLabel: skill.sourceLabel,
      scopes: [skill.scope],
      locationLabel: skill.locationLabel,
      enabled: skill.enabled,
      disabledReason: skill.disabledReason,
    });
  }

  return [...byKey.values()].sort(
    (left, right) =>
      Number(right.enabled) - Number(left.enabled) ||
      SKILL_SOURCE_ORDER[left.source] - SKILL_SOURCE_ORDER[right.source] ||
      left.name.localeCompare(right.name) ||
      left.sourceLabel.localeCompare(right.sourceLabel),
  );
}

function mergeMcpServers(entries: readonly ParsedMcpServerEntry[]): AvailableMcpItem[] {
  const byKey = new Map<string, AvailableMcpItem>();
  const usedIds = new Map<string, number>();
  for (const entry of entries) {
    const approvalKey = entry.caseIqApproval
      ? `${entry.caseIqApproval.mode}:${entry.caseIqApproval.approvedToolCount}`
      : "none";
    const toolsKey = [...entry.tools].sort().join(",");
    const mergeKey = `${entry.name.toLowerCase()}::${entry.transport}::${entry.targetSummary}::${entry.enabled}::${approvalKey}::${toolsKey}`;
    const existing = byKey.get(mergeKey);
    if (existing) {
      if (!existing.scopes.includes(entry.scope)) {
        existing.scopes = [...existing.scopes, entry.scope];
      }
      if (entry.caseIqApproval && !existing.caseIqApproval) {
        existing.caseIqApproval = entry.caseIqApproval;
      }
      if (entry.sourceLabel !== existing.sourceLabel && !existing.sourceLabel.includes(entry.sourceLabel)) {
        existing.sourceLabel = `${existing.sourceLabel} · ${entry.sourceLabel}`;
      }
      continue;
    }
    const baseId = `${entry.scope}:${entry.name}`;
    const duplicateCount = usedIds.get(baseId) ?? 0;
    usedIds.set(baseId, duplicateCount + 1);
    byKey.set(mergeKey, {
      id: duplicateCount === 0 ? baseId : `${baseId}:${duplicateCount}`,
      name: entry.name,
      transport: entry.transport,
      transportLabel: entry.transportLabel,
      targetSummary: entry.targetSummary,
      sourceLabel: entry.sourceLabel,
      scopes: [entry.scope],
      enabled: entry.enabled,
      disabledReason: entry.disabledReason,
      tools: entry.tools,
      caseIqApproval: entry.caseIqApproval,
    });
  }

  return [...byKey.values()].sort(
    (left, right) =>
      Number(right.enabled) - Number(left.enabled) ||
      left.name.localeCompare(right.name) ||
      left.scopes.join(",").localeCompare(right.scopes.join(",")),
  );
}

export async function inspectWorkCapabilities(
  input: InspectWorkCapabilitiesInput,
  options: InspectWorkCapabilitiesOptions = {},
): Promise<WorkCapabilitiesResponse> {
  const localHost = options.localHostname ?? os.hostname();
  const platform = options.platform ?? process.platform;
  const env = options.environment ?? process.env;
  const sessionSlots = resolveWorkSessionSlots(input);
  const hasCaseIqHistory = input.runs.some(
    (run) => run.providerId === "caseiq" || run.engine === "CASEIQ",
  );
  const hasCaseIqSlot = Boolean(sessionSlots?.some((slot) => slot.engine === "CASEIQ"));
  const hasCaseIqMcpConfigTab = Boolean(
    hasCaseIqSlot || input.defaultEngine === "CASEIQ" || hasCaseIqHistory,
  );

  const latestRun = input.runs[0] ?? null;
  const activeEngine = sessionSlots
    ? null
    : latestRun?.engine ?? input.defaultEngine;
  const activeScopes: WorkCapabilitiesResponse["activeScopes"] = (() => {
    if (sessionSlots) {
      const cliSlots = sessionSlots.filter((slot) => slot.engine !== "CASEIQ");
      const caseIqSlots = sessionSlots.filter((slot) => slot.engine === "CASEIQ");
      const scopes: WorkCapabilitiesResponse["activeScopes"] = [];
      if (cliSlots.length > 0) {
        scopes.push({
          scope: "COPILOT",
          label: cliSlots.length === 1 ? cliSlots[0].label : `Copilot CLI (${cliSlots.length})`,
          sessionId: cliSlots[0].sessionId,
        });
      }
      if (caseIqSlots.length > 0) {
        scopes.push({
          scope: "CASEIQ",
          label: caseIqSlots.length === 1 ? caseIqSlots[0].label : `CaseIQ (${caseIqSlots.length})`,
          sessionId: caseIqSlots[0].sessionId,
        });
      }
      return scopes;
    }
    if (activeEngine === "CASEIQ") {
      return [
        {
          scope: "CASEIQ",
          label: "CaseIQ",
          sessionId:
            input.runs.find(
              (run) =>
                (run.engine === "CASEIQ" || run.providerId === "caseiq") &&
                Boolean(run.copilotSessionId),
            )?.copilotSessionId ?? null,
        },
      ];
    }
    return [
      {
        scope: "COPILOT",
        label: activeEngine === "SDK" ? "Copilot SDK" : "Copilot CLI",
        sessionId: latestRun?.copilotSessionId ?? null,
      },
    ];
  })();

  if (input.workHostname && input.workHostname !== localHost) {
    return {
      workId: input.workId,
      availableOnHost: false,
      unavailableReason: `This Work belongs to host "${input.workHostname}". Available local Skills and MCP servers can only be inspected on its owning host.`,
      paired: Boolean(sessionSlots),
      activeScopes,
      hasCaseIqMcpConfigTab,
      skills: [],
      mcpServers: [],
      warnings: [],
    };
  }

  let workRoot: string;
  try {
    workRoot = resolveWorkDirectory(input.directoryPath);
  } catch (error) {
    return {
      workId: input.workId,
      availableOnHost: false,
      unavailableReason:
        error instanceof Error ? error.message : "Work directory could not be resolved.",
      paired: Boolean(sessionSlots),
      activeScopes,
      hasCaseIqMcpConfigTab,
      skills: [],
      mcpServers: [],
      warnings: [],
    };
  }

  const warnings: string[] = [];
  const rawSkills: DiscoveredRawSkill[] = [];
  const rawMcpEntries: ParsedMcpServerEntry[] = [];
  const copilotHome = resolveCopilotHome(env);

  const includeCopilot = activeScopes.some((item) => item.scope === "COPILOT");
  const includeCaseIq = activeScopes.some((item) => item.scope === "CASEIQ");

  const copilotWorkspaceDirs = [workRoot];
  if (sessionSlots) {
    for (const slot of sessionSlots) {
      if (slot.engine !== "CLI") continue;
      const cliLaneDir = workSessionSlotWorkspacePath(workRoot, slot);
      if (cliLaneDir !== workRoot && !copilotWorkspaceDirs.includes(cliLaneDir)) {
        copilotWorkspaceDirs.push(cliLaneDir);
      }
    }
  }

  const copilotSettings = await collectCopilotSettings(copilotHome, copilotWorkspaceDirs);

  if (includeCopilot) {
    for (const dir of copilotWorkspaceDirs) {
      for (const loc of PROJECT_SKILL_LOCATIONS) {
        rawSkills.push(
          ...(await scanSkillCollection({
            rootDir: path.join(/* turbopackIgnore: true */ dir, loc.relativeDir),
            source: "project",
            sourceLabel: loc.label,
            scope: "COPILOT",
            locationPrefix: loc.relativeDir,
            disabledSkills: copilotSettings.disabledSkills,
          })),
        );
      }
    }

    rawSkills.push(
      ...(await scanSkillCollection({
        rootDir: path.join(/* turbopackIgnore: true */ copilotHome, "skills"),
        source: "user",
        sourceLabel: "Personal (~/.copilot/skills)",
        scope: "COPILOT",
        locationPrefix: "~/.copilot/skills",
        disabledSkills: copilotSettings.disabledSkills,
      })),
    );

    rawSkills.push(
      ...(await scanInstalledPluginSkills(
        path.join(/* turbopackIgnore: true */ copilotHome, "installed-plugins"),
        copilotSettings.disabledSkills,
      )),
    );

    for (const configuredDir of copilotSettings.skillDirectories) {
      const resolvedDir = path.resolve(/* turbopackIgnore: true */ configuredDir);
      let exists = false;
      try {
        exists = (await lstat(/* turbopackIgnore: true */ resolvedDir)).isDirectory();
      } catch {
        exists = false;
      }
      if (!exists) {
        warnings.push(`Configured skillDirectory was not found: ${friendlySkillCollectionLabel(resolvedDir)}`);
        continue;
      }
      const collectionLabel = friendlySkillCollectionLabel(resolvedDir);
      rawSkills.push(
        ...(await scanSkillCollection({
          rootDir: resolvedDir,
          source: "skill-directory",
          sourceLabel: `Skill dir (${collectionLabel})`,
          scope: "COPILOT",
          locationPrefix: collectionLabel,
          disabledSkills: copilotSettings.disabledSkills,
        })),
      );
    }

    const copilotMcpMap = new Map<string, ParsedMcpServerEntry>();
    const copilotMcpSources = [
      {
        filePath: path.join(/* turbopackIgnore: true */ copilotHome, "mcp-config.json"),
        sourceLabel: "Personal (~/.copilot/mcp-config.json)",
      },
      ...copilotWorkspaceDirs.flatMap((dir) => [
        { filePath: path.join(/* turbopackIgnore: true */ dir, ".mcp.json"), sourceLabel: "Workspace (.mcp.json)" },
        { filePath: path.join(/* turbopackIgnore: true */ dir, ".vscode", "mcp.json"), sourceLabel: "Workspace (.vscode/mcp.json)" },
        {
          filePath: path.join(/* turbopackIgnore: true */ dir, ".github", "copilot", "mcp-config.json"),
          sourceLabel: "Workspace (.github/copilot/mcp-config.json)",
        },
      ]),
    ];

    for (const mcpSource of copilotMcpSources) {
      const entries = await readMcpServersFromFile({
        filePath: mcpSource.filePath,
        sourceLabel: mcpSource.sourceLabel,
        scope: "COPILOT",
        disabledServerNames: copilotSettings.disabledMcpServers,
        platform,
        caseIqConfiguration: null,
      });
      for (const [key, entry] of entries) {
        copilotMcpMap.set(key, entry);
      }
    }
    rawMcpEntries.push(...copilotMcpMap.values());
  }

  if (includeCaseIq) {
    const caseIqWorkspaceDirs = [workRoot];
    if (sessionSlots) {
      for (const slot of sessionSlots) {
        if (slot.engine !== "CASEIQ") continue;
        const caseIqLaneDir = workSessionSlotWorkspacePath(workRoot, slot);
        if (caseIqLaneDir !== workRoot && !caseIqWorkspaceDirs.includes(caseIqLaneDir)) {
          caseIqWorkspaceDirs.push(caseIqLaneDir);
        }
      }
    }

    for (const dir of caseIqWorkspaceDirs) {
      for (const loc of PROJECT_SKILL_LOCATIONS) {
        rawSkills.push(
          ...(await scanSkillCollection({
            rootDir: path.join(/* turbopackIgnore: true */ dir, loc.relativeDir),
            source: "project",
            sourceLabel: loc.label,
            scope: "CASEIQ",
            locationPrefix: loc.relativeDir,
            disabledSkills: new Set(),
          })),
        );
      }
    }

    const caseIqSessionIds = Array.from(
      new Set(
        [
          ...(sessionSlots
            ?.filter((slot) => slot.engine === "CASEIQ")
            .map((slot) => slot.sessionId) ?? []),
          ...activeScopes
            .filter((item) => item.scope === "CASEIQ")
            .map((item) => item.sessionId),
        ].filter((id): id is string => Boolean(id)),
      ),
    );
    const caseIqSessionId = caseIqSessionIds[0] ?? null;

    let caseIqRoot: string | null = null;
    if (options.caseIqRoot !== undefined) {
      caseIqRoot = options.caseIqRoot;
    } else {
      try {
        caseIqRoot = (await readCaseIqRegistration()).root;
      } catch (error) {
        warnings.push(
          error instanceof Error
            ? error.message
            : "CaseIQ installation is not configured on this host.",
        );
      }
    }

    const bindingPackSet = new Set<string>();
    const boundHomesBySession = new Map<string, string>();
    const configsBySession = new Map<string, CaseIqMcpConfiguration>();
    let bindingInspectFailed = false;
    for (const sid of caseIqSessionIds) {
      try {
        const binding = readNativeSessionBindingSync(sid);
        if (binding && binding.userId === input.userId && binding.workId === input.workId) {
          for (const pack of binding.packs) bindingPackSet.add(pack);
          const home = nativeSessionBindingHome(binding);
          if (
            home &&
            pathIsWithin(path.join(getCaseIqStateRoot(), "native", sid), home)
          ) {
            boundHomesBySession.set(sid, home);
          }
        }
      } catch {
        bindingInspectFailed = true;
      }
      try {
        const cfg = await readCaseIqMcpConfiguration(input.userId, input.workId, sid);
        if (cfg) configsBySession.set(sid, cfg);
      } catch {
        // Optional per-session MCP configuration.
      }
    }
    if (bindingInspectFailed) {
      warnings.push("CaseIQ session binding metadata could not be inspected.");
    }
    const bindingPacks = [...bindingPackSet];
    const caseIqConfig: CaseIqMcpConfiguration | null =
      (caseIqSessionId ? configsBySession.get(caseIqSessionId) : null) ??
      configsBySession.values().next().value ??
      null;

    const loadedPacks =
      bindingPacks.length === 0
        ? ["platform"]
        : bindingPacks.some((pack) => pack.toLowerCase() === "platform")
          ? [...bindingPacks]
          : [...bindingPacks, "platform"];

    if (caseIqRoot) {
      rawSkills.push(
        ...(await scanSkillCollection({
          rootDir: path.join(/* turbopackIgnore: true */ caseIqRoot, "runtime", "skills"),
          source: "caseiq-runtime",
          sourceLabel: "CaseIQ runtime",
          scope: "CASEIQ",
          locationPrefix: "CaseIQ/runtime/skills",
          disabledSkills: new Set(),
        })),
      );

      const packsRoot = path.join(/* turbopackIgnore: true */ caseIqRoot, "support-packs");
      for (const packId of loadedPacks) {
        if (!PACK_ID_PATTERN.test(packId)) continue;
        const packDir = path.join(/* turbopackIgnore: true */ packsRoot, packId);
        if (!pathIsWithin(packsRoot, packDir)) continue;
        rawSkills.push(
          ...(await scanSkillCollection({
            rootDir: path.join(/* turbopackIgnore: true */ packDir, "skills"),
            source: "caseiq-pack",
            sourceLabel: `CaseIQ pack (${packId})`,
            scope: "CASEIQ",
            locationPrefix: `CaseIQ/support-packs/${packId}/skills`,
            disabledSkills: new Set(),
          })),
        );
      }
    }

    const caseIqSessionEntries: ParsedMcpServerEntry[] = [];
    const configuredCaseIqServers = new Set<string>();
    const hasMultipleCaseIqSessions = boundHomesBySession.size > 1;
    const slotLabelBySessionId = new Map<string, string>();
    for (const slot of sessionSlots ?? []) {
      if (slot.sessionId) slotLabelBySessionId.set(slot.sessionId, slot.label);
    }

    for (const [sid, sessionBoundHome] of boundHomesBySession) {
      const sessionConfig = configsBySession.get(sid) ?? caseIqConfig;
      const sessionLabel = hasMultipleCaseIqSessions
        ? slotLabelBySessionId.get(sid) ?? `CaseIQ session (${sid.slice(0, 8)})`
        : "CaseIQ session";
      const sessionMcpMap = new Map<string, ParsedMcpServerEntry>();
      for (const fileName of ["mcp-config.json", "mcp-config-channel.json"]) {
        const entries = await readMcpServersFromFile({
          filePath: path.join(/* turbopackIgnore: true */ sessionBoundHome, fileName),
          sourceLabel: sessionLabel,
          scope: "CASEIQ",
          disabledServerNames: new Set(),
          platform,
          caseIqConfiguration: sessionConfig,
        });
        // Preserve mcp-config-channel.json overriding mcp-config.json within the same session.
        for (const [key, entry] of entries) {
          sessionMcpMap.set(key, entry);
        }
      }
      for (const [key, entry] of sessionMcpMap) {
        configuredCaseIqServers.add(key);
        caseIqSessionEntries.push(entry);
      }
    }

    const caseIqFallbackMap = new Map<string, ParsedMcpServerEntry>();
    if (configuredCaseIqServers.size === 0 && caseIqRoot) {
      const rootEntries = await readMcpServersFromFile({
        filePath: path.join(/* turbopackIgnore: true */ caseIqRoot, "mcp-config.json"),
        sourceLabel: "CaseIQ (mcp-config.json)",
        scope: "CASEIQ",
        disabledServerNames: new Set(),
        platform,
        caseIqConfiguration: caseIqConfig,
      });
      for (const [key, entry] of rootEntries) {
        configuredCaseIqServers.add(key);
        caseIqFallbackMap.set(key, entry);
      }
    }

    const launcherDisabled = configuredCaseIqServers.has("supportiq")
      ? new Set(["conductor-dataverse"])
      : new Set<string>();

    if (caseIqRoot) {
      const packsRoot = path.join(/* turbopackIgnore: true */ caseIqRoot, "support-packs");
      for (const packId of loadedPacks) {
        if (!PACK_ID_PATTERN.test(packId)) continue;
        const packDir = path.join(/* turbopackIgnore: true */ packsRoot, packId);
        if (!pathIsWithin(packsRoot, packDir)) continue;
        const packMcp = await readMcpServersFromFile({
          filePath: path.join(/* turbopackIgnore: true */ packDir, ".mcp.json"),
          sourceLabel: `CaseIQ pack (${packId})`,
          scope: "CASEIQ",
          disabledServerNames: new Set(),
          launcherDisabledServerNames: launcherDisabled,
          platform,
          caseIqConfiguration: caseIqConfig,
        });
        for (const [key, entry] of packMcp) {
          if (!configuredCaseIqServers.has(key) && !caseIqFallbackMap.has(key)) {
            caseIqFallbackMap.set(key, entry);
          }
        }
      }
    }

    for (const dir of caseIqWorkspaceDirs) {
      const workspaceEntries = await readMcpServersFromFile({
        filePath: path.join(/* turbopackIgnore: true */ dir, ".mcp.json"),
        sourceLabel: "Workspace (.mcp.json)",
        scope: "CASEIQ",
        disabledServerNames: new Set(),
        launcherDisabledServerNames: launcherDisabled,
        platform,
        caseIqConfiguration: caseIqConfig,
      });
      for (const [key, entry] of workspaceEntries) {
        if (!configuredCaseIqServers.has(key) && !caseIqFallbackMap.has(key)) {
          caseIqFallbackMap.set(key, entry);
        }
      }
    }

    for (const [sid, sessionBoundHome] of boundHomesBySession) {
      const sessionConfig = configsBySession.get(sid) ?? caseIqConfig;
      const historyLabel = hasMultipleCaseIqSessions
        ? `${slotLabelBySessionId.get(sid) ?? `CaseIQ (${sid.slice(0, 8)})`} history`
        : "CaseIQ session history";
      try {
        const requested = requestedMcpTools(
          await readCompatibleCopilotSessionEvents(sid, sessionBoundHome),
        );
        for (const server of requested) {
          const lower = server.serverName.toLowerCase();
          if (configuredCaseIqServers.has(lower) || caseIqFallbackMap.has(lower)) continue;
          const automatic = sessionConfig
            ? caseIqMcpAutomaticMode(sessionConfig, server.serverName)
            : false;
          const approvedTools =
            sessionConfig?.servers.find((item) => item.serverName === server.serverName)
              ?.approvedTools ?? [];
          caseIqSessionEntries.push({
            name: server.serverName,
            transport: "http",
            transportLabel: "Recorded in Session",
            targetSummary: `${server.tools.length} tool${server.tools.length === 1 ? "" : "s"} requested in session history`,
            sourceLabel: historyLabel,
            scope: "CASEIQ",
            enabled: true,
            disabledReason: null,
            tools: server.tools.map((tool) => tool.name),
            caseIqApproval: sessionConfig
              ? { mode: automatic ? "automatic" : "individual", approvedToolCount: approvedTools.length }
              : null,
          });
        }
      } catch {
        // Session events are optional for catalog enrichment.
      }
    }

    rawMcpEntries.push(...caseIqSessionEntries, ...caseIqFallbackMap.values());
  }

  return {
    workId: input.workId,
    availableOnHost: true,
    unavailableReason: null,
    paired: Boolean(sessionSlots),
    activeScopes,
    hasCaseIqMcpConfigTab,
    skills: mergeSkills(rawSkills),
    mcpServers: mergeMcpServers(rawMcpEntries),
    warnings,
  };
}
