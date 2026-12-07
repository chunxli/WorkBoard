"use client";

import { useContext, useEffect, useMemo, useState } from "react";
import {
  Check,
  Copy,
  CornerDownLeft,
  LoaderCircle,
  Plug,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  X,
} from "lucide-react";
import { FollowUpComposerContext } from "@/components/FollowUpComposerContext";
import CaseIqRuntimeTag from "@/components/CaseIqRuntimeTag";
import SectionHeading from "@/components/SectionHeading";
import {
  workCapabilitiesResponseSchema,
  type AvailableMcpItem,
  type AvailableSkillItem,
  type WorkCapabilitiesResponse,
  type WorkCapabilityScope,
} from "@/lib/work-capabilities-types";

export type WorkCapabilityTabKind = "skills" | "mcp";
export type CapabilityScopeFilter = "ALL" | WorkCapabilityScope;

interface SharedCapabilitiesEntry {
  data: WorkCapabilitiesResponse | null;
  error: string | null;
  loading: boolean;
  promise: Promise<void> | null;
  listeners: Set<() => void>;
}

const sharedStore = new Map<string, SharedCapabilitiesEntry>();

function getStoreEntry(workId: string): SharedCapabilitiesEntry {
  let entry = sharedStore.get(workId);
  if (!entry) {
    entry = { data: null, error: null, loading: false, promise: null, listeners: new Set() };
    sharedStore.set(workId, entry);
  }
  return entry;
}

function notifyListeners(entry: SharedCapabilitiesEntry) {
  for (const listener of entry.listeners) listener();
}

async function fetchWorkCapabilities(workId: string, force = false): Promise<void> {
  const entry = getStoreEntry(workId);
  if (entry.promise && !force) return entry.promise;
  if (entry.data && !force) return;

  entry.loading = true;
  entry.error = null;
  notifyListeners(entry);

  let request: Promise<void> | null = null;
  request = (async () => {
    try {
      const response = await fetch(`/api/works/${encodeURIComponent(workId)}/capabilities`, {
        cache: "no-store",
      });
      const body: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          body !== null &&
          typeof body === "object" &&
          "error" in body &&
          typeof (body as { error?: unknown }).error === "string"
            ? (body as { error: string }).error
            : "Could not load available Skills and MCP servers.";
        throw new Error(message);
      }
      const parsed = workCapabilitiesResponseSchema.safeParse(body);
      if (!parsed.success) {
        throw new Error("Received an invalid Skills & MCP catalog response.");
      }
      entry.data = parsed.data;
      entry.error = null;
    } catch (reason) {
      entry.error =
        reason instanceof Error ? reason.message : "Could not load available Skills and MCP servers.";
    } finally {
      if (entry.promise === request) {
        entry.promise = null;
        entry.loading = false;
      }
      notifyListeners(entry);
    }
  })();

  entry.promise = request;
  return request;
}

export function resetWorkCapabilitiesCacheForTests() {
  sharedStore.clear();
}

export function filterAvailableSkills(
  skills: readonly AvailableSkillItem[],
  scopeFilter: CapabilityScopeFilter,
  query: string,
): AvailableSkillItem[] {
  const needle = query.trim().toLowerCase();
  return skills.filter((skill) => {
    if (scopeFilter !== "ALL" && !skill.scopes.includes(scopeFilter)) return false;
    if (!needle) return true;
    return (
      skill.name.toLowerCase().includes(needle) ||
      skill.description.toLowerCase().includes(needle) ||
      skill.sourceLabel.toLowerCase().includes(needle) ||
      skill.locationLabel.toLowerCase().includes(needle)
    );
  });
}

export function groupSkillsBySource(
  skills: readonly AvailableSkillItem[],
): { sourceLabel: string; items: AvailableSkillItem[] }[] {
  const groups = new Map<string, AvailableSkillItem[]>();
  for (const skill of skills) {
    const existing = groups.get(skill.sourceLabel);
    if (existing) existing.push(skill);
    else groups.set(skill.sourceLabel, [skill]);
  }
  return [...groups.entries()].map(([sourceLabel, items]) => ({ sourceLabel, items }));
}

export function filterAvailableMcpServers(
  servers: readonly AvailableMcpItem[],
  scopeFilter: CapabilityScopeFilter,
  query: string,
): AvailableMcpItem[] {
  const needle = query.trim().toLowerCase();
  return servers.filter((server) => {
    if (scopeFilter !== "ALL" && !server.scopes.includes(scopeFilter)) return false;
    if (!needle) return true;
    return (
      server.name.toLowerCase().includes(needle) ||
      server.transportLabel.toLowerCase().includes(needle) ||
      server.targetSummary.toLowerCase().includes(needle) ||
      server.sourceLabel.toLowerCase().includes(needle)
    );
  });
}

function ScopeBadges({
  scopes,
  activeScopes,
}: {
  scopes: readonly WorkCapabilityScope[];
  activeScopes: WorkCapabilitiesResponse["activeScopes"];
}) {
  if (activeScopes.length <= 1) return null;
  return (
    <>
      {scopes.map((scope) => {
        const label =
          activeScopes.find((item) => item.scope === scope)?.label ??
          (scope === "CASEIQ" ? "CaseIQ" : "Copilot CLI");
        return scope === "CASEIQ" ? (
          <CaseIqRuntimeTag key={scope} title={`Available in ${label}`} />
        ) : (
          <span
            key={scope}
            title={`Available in ${label}`}
            className="inline-flex min-h-5 shrink-0 items-center rounded-full border border-blue-800/70 bg-blue-950/60 px-2 py-0.5 text-[10px] font-semibold text-blue-300"
          >
            {label}
          </span>
        );
      })}
    </>
  );
}

function CopyTokenButton({
  value,
  ariaLabel,
}: {
  value: string;
  ariaLabel: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className="ui-subtle-button text-xs"
      title={copied ? "Copied" : ariaLabel}
      aria-label={ariaLabel}
      onClick={() => {
        void navigator.clipboard?.writeText(value).then(
          () => setCopied(true),
          () => {},
        );
      }}
    >
      {copied ? <Check size={12} className="text-emerald-400" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

export function WorkCapabilitiesView({
  kind,
  data,
  loading,
  error,
  scopeFilter,
  query,
  composerDisabled = false,
  onScopeFilterChange,
  onQueryChange,
  onRefresh,
  onInsertToken,
  onOpenCaseIqMcpConfig,
}: {
  kind: WorkCapabilityTabKind;
  data: WorkCapabilitiesResponse | null;
  loading: boolean;
  error: string | null;
  scopeFilter: CapabilityScopeFilter;
  query: string;
  composerDisabled?: boolean;
  onScopeFilterChange(scope: CapabilityScopeFilter): void;
  onQueryChange(query: string): void;
  onRefresh(): void;
  onInsertToken?(token: string): void;
  onOpenCaseIqMcpConfig?(): void;
}) {
  const isSkills = kind === "skills";
  const effectiveScope: CapabilityScopeFilter =
    data && data.activeScopes.length > 1 && (scopeFilter === "ALL" || data.activeScopes.some((item) => item.scope === scopeFilter))
      ? scopeFilter
      : "ALL";

  const filteredSkills = useMemo(
    () => (data && isSkills ? filterAvailableSkills(data.skills, effectiveScope, query) : []),
    [data, effectiveScope, isSkills, query],
  );
  const skillGroups = useMemo(
    () => (isSkills ? groupSkillsBySource(filteredSkills) : []),
    [filteredSkills, isSkills],
  );
  const filteredMcpServers = useMemo(
    () => (data && !isSkills ? filterAvailableMcpServers(data.mcpServers, effectiveScope, query) : []),
    [data, effectiveScope, isSkills, query],
  );

  const totalCount = data ? (isSkills ? data.skills.length : data.mcpServers.length) : 0;
  const enabledCount = data
    ? (isSkills ? data.skills : data.mcpServers).filter((item) => item.enabled).length
    : 0;

  return (
    <section
      aria-label={isSkills ? "Available Skills" : "Available MCP servers"}
      className="min-w-0 space-y-3 [overflow-wrap:anywhere]"
    >
      <SectionHeading
        icon={isSkills ? Sparkles : Plug}
        title={isSkills ? "Available Skills" : "Available MCP servers"}
      >
        <div className="flex flex-wrap items-center gap-2">
          {data && data.availableOnHost && (
            <span className="rounded-full border border-neutral-700 bg-neutral-900 px-2 py-0.5 font-mono text-[11px] text-neutral-300">
              {enabledCount === totalCount
                ? `${totalCount} available`
                : `${enabledCount} enabled / ${totalCount} total`}
            </span>
          )}
          {data && data.activeScopes.length === 1 && (
            <span className="rounded-full border border-neutral-800 bg-neutral-900/60 px-2 py-0.5 text-[11px] text-neutral-400">
              Runtime: {data.activeScopes[0].label}
            </span>
          )}
          {!isSkills && data?.hasCaseIqMcpConfigTab && onOpenCaseIqMcpConfig && (
            <button
              type="button"
              onClick={onOpenCaseIqMcpConfig}
              className="ui-subtle-button text-xs"
            >
              <Settings2 size={13} aria-hidden="true" />
              CaseIQ tool approvals
            </button>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label={isSkills ? "Refresh available Skills" : "Refresh available MCP servers"}
            title="Refresh"
            className="ui-subtle-button"
          >
            <RefreshCw size={14} className={loading ? "animate-spin" : undefined} aria-hidden="true" />
          </button>
        </div>
      </SectionHeading>

      <p className="text-xs text-neutral-400">
        {isSkills
          ? "Skills discovered from this Work's directory, personal Copilot settings, and active runtime packs. Select Use in Follow Up to insert /skill-name into the conversation composer."
          : "MCP servers configured for this Work's active runtime on this host. Endpoint URLs and local commands are sanitized; credentials and environment values are never read or displayed."}
      </p>

      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-red-900/60 bg-red-950/20 px-3 py-2 text-xs text-red-300">
          <span>{error}</span>
          <button type="button" onClick={onRefresh} className="ui-secondary-button text-xs">
            Retry
          </button>
        </div>
      )}

      {loading && !data && (
        <p role="status" className="flex items-center gap-2 py-4 text-xs text-neutral-400">
          <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
          {isSkills ? "Loading available Skills..." : "Loading available MCP servers..."}
        </p>
      )}

      {data && !data.availableOnHost && (
        <p role="status" className="rounded-md border border-neutral-800 bg-neutral-900/40 px-3 py-2.5 text-xs text-neutral-300">
          {data.unavailableReason ?? "Local Skills and MCP servers are unavailable on this host."}
        </p>
      )}

      {data && data.availableOnHost && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-52 flex-1">
              <Search
                size={13}
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-neutral-500"
              />
              <input
                type="search"
                value={query}
                onChange={(event) => onQueryChange(event.target.value)}
                aria-label={isSkills ? "Filter available Skills" : "Filter available MCP servers"}
                placeholder={
                  isSkills
                    ? "Filter Skills by name, description, or source..."
                    : "Filter MCP servers by name, transport, or source..."
                }
                className="ui-input w-full py-1.5 pl-8 pr-8 text-xs"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear filter"
                  onClick={() => onQueryChange("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-400 hover:text-neutral-200"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            {data.activeScopes.length > 1 && (
              <div
                role="group"
                aria-label="Runtime filter"
                className="flex items-center gap-1 rounded-lg border border-neutral-800 bg-neutral-900/60 p-1 text-xs"
              >
                {(
                  [
                    { value: "ALL" as const, label: "All" },
                    ...Array.from(
                      new Map(
                        data.activeScopes.map((item) => [item.scope, { value: item.scope, label: item.label }]),
                      ).values(),
                    ),
                  ]
                ).map((option) => {
                  const count = (isSkills ? data.skills : data.mcpServers).filter(
                    (entry) => option.value === "ALL" || entry.scopes.includes(option.value),
                  ).length;
                  const selected = effectiveScope === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onScopeFilterChange(option.value)}
                      className={`rounded-md px-2 py-1 text-xs font-semibold ${
                        selected
                          ? "bg-emerald-950 text-emerald-200 border border-emerald-700/70"
                          : "border border-transparent text-neutral-400 hover:text-neutral-200"
                      }`}
                    >
                      {option.label}{" "}
                      <span className="font-mono text-[10px] opacity-80">({count})</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {data.warnings.length > 0 && (
            <div role="status" className="space-y-1 rounded-md border border-amber-800/60 bg-amber-950/20 px-3 py-2 text-xs text-amber-300">
              {data.warnings.map((warning) => (
                <p key={warning}>{warning}</p>
              ))}
            </div>
          )}

          {isSkills ? (
            filteredSkills.length === 0 ? (
              <p role="status" className="py-4 text-sm text-neutral-400">
                {totalCount === 0
                  ? "No Skills were found in this Work directory, ~/.copilot/skills, or configured skillDirectories."
                  : "No Skills match the current filter."}
              </p>
            ) : (
              <div className="space-y-3">
                {skillGroups.map((group) => (
                  <details
                    key={group.sourceLabel}
                    open
                    className="rounded-lg border border-neutral-800 bg-neutral-900/35"
                  >
                    <summary className="flex cursor-pointer items-center justify-between gap-2 px-3 py-2 text-xs font-semibold text-neutral-200 hover:bg-neutral-800/40">
                      <span>{group.sourceLabel}</span>
                      <span className="rounded-full border border-neutral-700 bg-neutral-900 px-2 py-0.5 font-mono text-[10px] text-neutral-400">
                        {group.items.length}
                      </span>
                    </summary>
                    <div className="divide-y divide-neutral-800/80 border-t border-neutral-800">
                      {group.items.map((skill) => (
                        <article
                          key={skill.id}
                          className={`space-y-1.5 px-3 py-2.5 ${skill.enabled ? "" : "opacity-65"}`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                              <code className="font-mono text-xs font-bold text-emerald-300">
                                /{skill.name}
                              </code>
                              <ScopeBadges scopes={skill.scopes} activeScopes={data.activeScopes} />
                              {!skill.enabled && (
                                <span
                                  title={skill.disabledReason ?? undefined}
                                  className="rounded-full border border-amber-800/70 bg-amber-950/50 px-2 py-0.5 text-[10px] font-semibold text-amber-300"
                                >
                                  Disabled
                                </span>
                              )}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <CopyTokenButton
                                value={`/${skill.name}`}
                                ariaLabel={`Copy /${skill.name}`}
                              />
                              {onInsertToken && skill.enabled && (
                                <button
                                  type="button"
                                  disabled={composerDisabled}
                                  onClick={() => onInsertToken(`/${skill.name}`)}
                                  className="ui-subtle-button text-xs text-emerald-300"
                                  title="Insert /skill-name into Follow Up composer"
                                >
                                  <CornerDownLeft size={12} aria-hidden="true" />
                                  <span>Use in Follow Up</span>
                                </button>
                              )}
                            </div>
                          </div>
                          <p className="text-xs leading-5 text-neutral-300">{skill.description}</p>
                          <p className="font-mono text-[10px] text-neutral-500">
                            {skill.locationLabel}
                            {skill.disabledReason ? ` · ${skill.disabledReason}` : ""}
                          </p>
                        </article>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            )
          ) : filteredMcpServers.length === 0 ? (
            <p role="status" className="py-4 text-sm text-neutral-400">
              {totalCount === 0
                ? "No MCP servers are configured for this Work or Personal Copilot profile."
                : "No MCP servers match the current filter."}
            </p>
          ) : (
            <div className="divide-y divide-neutral-800 rounded-lg border border-neutral-800 bg-neutral-900/35">
              {filteredMcpServers.map((server) => {
                const restrictedTools =
                  server.tools.length > 0 && !(server.tools.length === 1 && server.tools[0] === "*");
                return (
                  <article
                    key={server.id}
                    className={`space-y-1.5 px-3.5 py-3 ${server.enabled ? "" : "opacity-65"}`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="font-mono text-sm font-bold text-neutral-100">
                          {server.name}
                        </span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            server.transport === "wam-bridge"
                              ? "border-emerald-700/70 bg-emerald-950/60 text-emerald-300"
                              : "border-neutral-700 bg-neutral-900 text-neutral-300"
                          }`}
                        >
                          {server.transportLabel}
                        </span>
                        <ScopeBadges scopes={server.scopes} activeScopes={data.activeScopes} />
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            server.enabled
                              ? "border-emerald-800/60 bg-emerald-950/35 text-emerald-300"
                              : "border-amber-800/70 bg-amber-950/50 text-amber-300"
                          }`}
                        >
                          {server.enabled ? "Enabled" : "Disabled"}
                        </span>
                        {server.caseIqApproval && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-neutral-700 bg-neutral-900 px-2 py-0.5 text-[10px] text-neutral-300">
                            <ShieldCheck size={11} className="text-emerald-400" aria-hidden="true" />
                            {server.caseIqApproval.mode === "automatic"
                              ? "CaseIQ auto-approve"
                              : `CaseIQ approvals (${server.caseIqApproval.approvedToolCount})`}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <CopyTokenButton
                          value={server.name}
                          ariaLabel={`Copy ${server.name}`}
                        />
                        {onInsertToken && server.enabled && (
                          <button
                            type="button"
                            disabled={composerDisabled}
                            onClick={() => onInsertToken(server.name)}
                            className="ui-subtle-button text-xs text-emerald-300"
                            title="Insert MCP server name into Follow Up composer"
                          >
                            <CornerDownLeft size={12} aria-hidden="true" />
                            <span>Use in Follow Up</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="font-mono text-xs text-neutral-300">{server.targetSummary}</p>
                    <p className="text-[11px] text-neutral-500">
                      Source: {server.sourceLabel}
                      {restrictedTools
                        ? ` · Allowed tools (${server.tools.length}): ${server.tools.slice(0, 8).join(", ")}${
                            server.tools.length > 8 ? "..." : ""
                          }`
                        : " · Tools: all (*)"}
                      {server.disabledReason ? ` · ${server.disabledReason}` : ""}
                    </p>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}

export default function WorkCapabilitiesPanel({
  workId,
  kind,
  panelId,
}: {
  workId: string;
  kind: WorkCapabilityTabKind;
  panelId: string;
}) {
  const composer = useContext(FollowUpComposerContext);
  const isActive = composer?.activePanel === undefined ? true : composer.activePanel === panelId;
  const [, setTick] = useState(0);
  const [scopeFilter, setScopeFilter] = useState<CapabilityScopeFilter>("ALL");
  const [query, setQuery] = useState("");

  useEffect(() => {
    const entry = getStoreEntry(workId);
    const listener = () => setTick((value) => value + 1);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }, [workId]);

  useEffect(() => {
    if (!isActive) return;
    void fetchWorkCapabilities(workId, false);
  }, [isActive, workId]);

  const entry = getStoreEntry(workId);

  return (
    <WorkCapabilitiesView
      kind={kind}
      data={entry.data}
      loading={entry.loading}
      error={entry.error}
      scopeFilter={scopeFilter}
      query={query}
      composerDisabled={composer?.disabled ?? false}
      onScopeFilterChange={setScopeFilter}
      onQueryChange={setQuery}
      onRefresh={() => {
        void fetchWorkCapabilities(workId, true);
      }}
      onInsertToken={composer ? (token) => composer.insertPath(token) : undefined}
      onOpenCaseIqMcpConfig={
        composer?.openPanel ? () => composer.openPanel?.("mcp") : undefined
      }
    />
  );
}
