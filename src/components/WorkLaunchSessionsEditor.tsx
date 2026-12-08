"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { AlertTriangle, ChevronDown, Copy, Layers, Plus, Settings, SlidersHorizontal, TerminalSquare, X } from "lucide-react";
import CaseIqInstallationSettings from "@/components/CaseIqInstallationSettings";
import { CopilotModelOptions, useCopilotModelCatalog } from "@/components/CopilotModelOptions";
import WorkExecutionFields, { type WorkExecutionSettingsValue } from "@/components/WorkExecutionFields";
import {
  caseIqHostInstallationSchema,
  type CaseIqHostInstallationStatus,
} from "@/lib/caseiq-options";
import {
  adaptContextTierForModel,
  adaptReasoningEffortForModel,
} from "@/lib/copilot-model-catalog";
import {
  MAX_WORK_SESSIONS,
  pairedLaneInfo,
  type PairedWorkLane,
  type WorkSessionStartSpec,
} from "@/lib/work-session-pair";

export interface LaunchSessionDraft {
  id: string;
  label: string;
  settings: WorkExecutionSettingsValue;
}

export function launchSessionToStartSpec(draft: LaunchSessionDraft): WorkSessionStartSpec {
  const engine: PairedWorkLane = draft.settings.defaultEngine === "CASEIQ" ? "CASEIQ" : "CLI";
  const isCaseIq = engine === "CASEIQ";
  return {
    engine,
    ...(draft.label.trim() ? { label: draft.label.trim() } : {}),
    agent: draft.settings.agent.trim() || null,
    model: draft.settings.model.trim() || null,
    fallbackModel:
      draft.settings.model.trim() && draft.settings.fallbackModel.trim() !== draft.settings.model.trim()
        ? draft.settings.fallbackModel.trim() || null
        : null,
    contextTier: draft.settings.contextTier || null,
    reasoningEffort: draft.settings.reasoningEffort || null,
    permissionMode: isCaseIq ? "default" : draft.settings.permissionMode,
    outputFormat: isCaseIq ? "json" : draft.settings.outputFormat,
    timeoutSeconds: draft.settings.timeoutSeconds,
  };
}

export function summarizeLaunchSessions(sessions: readonly LaunchSessionDraft[]): string {
  const cliCount = sessions.filter((s) => s.settings.defaultEngine !== "CASEIQ").length;
  const caseIqCount = sessions.filter((s) => s.settings.defaultEngine === "CASEIQ").length;
  const parts: string[] = [];
  if (cliCount > 0) parts.push(`${cliCount} Copilot CLI`);
  if (caseIqCount > 0) parts.push(`${caseIqCount} CaseIQ`);
  return parts.join(" + ");
}

function autoSessionPlaceholder(sessions: readonly LaunchSessionDraft[], index: number): string {
  const engine: PairedWorkLane = sessions[index].settings.defaultEngine === "CASEIQ" ? "CASEIQ" : "CLI";
  const totalForEngine = sessions.filter(
    (s) => (s.settings.defaultEngine === "CASEIQ" ? "CASEIQ" : "CLI") === engine,
  ).length;
  if (totalForEngine <= 1) return pairedLaneInfo[engine].label;
  let seq = 0;
  for (let i = 0; i <= index; i++) {
    if ((sessions[i].settings.defaultEngine === "CASEIQ" ? "CASEIQ" : "CLI") === engine) seq++;
  }
  return `${pairedLaneInfo[engine].label} ${seq}`;
}

function advancedBadges(settings: WorkExecutionSettingsValue): string[] {
  const badges: string[] = [];
  if (settings.reasoningEffort) badges.push(`effort: ${settings.reasoningEffort}`);
  if (settings.contextTier === "long_context") badges.push("long context");
  if (settings.agent.trim()) badges.push(`agent: ${settings.agent.trim()}`);
  if (settings.fallbackModel.trim()) badges.push(`fallback: ${settings.fallbackModel.trim()}`);
  if (settings.defaultEngine === "CLI" && settings.permissionMode === "full") badges.push("full access");
  if (settings.defaultEngine === "CLI" && settings.outputFormat === "json") badges.push("json");
  if (settings.timeoutSeconds !== null) badges.push(`${settings.timeoutSeconds}s`);
  return badges;
}

export default function WorkLaunchSessionsEditor({
  sessions,
  defaultSettings,
  canMultiSession,
  disabled,
  onChange,
  onCaseIqConfigured,
}: {
  sessions: LaunchSessionDraft[];
  defaultSettings: WorkExecutionSettingsValue;
  canMultiSession: boolean;
  disabled: boolean;
  onChange: (next: LaunchSessionDraft[]) => void;
  onCaseIqConfigured?: () => void;
}) {
  const modelCatalog = useCopilotModelCatalog();
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [sessionNotices, setSessionNotices] = useState<Record<string, string>>({});
  const [caseIqInstall, setCaseIqInstall] = useState<CaseIqHostInstallationStatus | null>(null);
  const [showInlineCaseIqSetup, setShowInlineCaseIqSetup] = useState(false);
  const hasCaseIqSession = sessions.some((item) => item.settings.defaultEngine === "CASEIQ");
  const isMulti = sessions.length >= 2;
  const atLimit = sessions.length >= MAX_WORK_SESSIONS;

  useEffect(() => {
    if (!hasCaseIqSession) return;
    let cancelled = false;
    const loadCaseIqInstallation = async () => {
      try {
        const res = await fetch("/api/caseiq/installation", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const body: unknown = await res.json().catch(() => null);
        const parsed = caseIqHostInstallationSchema.safeParse(body);
        if (!cancelled && parsed.success) {
          setCaseIqInstall(parsed.data);
          if (parsed.data.launchable && parsed.data.webExecutionSupported) {
            setShowInlineCaseIqSetup(false);
          }
        }
      } catch {
        // Ignore transient probe failures; server-side validation still enforces readiness on submit.
      }
    };
    void loadCaseIqInstallation();
    const onFocus = () => {
      void loadCaseIqInstallation();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [hasCaseIqSession]);

  function adaptSettingsForSelectedModel(
    current: WorkExecutionSettingsValue,
    nextModel: string,
  ): { settings: WorkExecutionSettingsValue; notice: string | null } {
    const adaptedEffort = adaptReasoningEffortForModel(modelCatalog.catalog, nextModel, current.reasoningEffort);
    const adaptedContext = adaptContextTierForModel(modelCatalog.catalog, nextModel, current.contextTier);
    const notes = [adaptedEffort.reason, adaptedContext.reason].filter(Boolean);
    return {
      settings: {
        ...current,
        model: nextModel,
        fallbackModel:
          !nextModel || current.fallbackModel === nextModel ? "" : current.fallbackModel,
        reasoningEffort: adaptedEffort.effort,
        contextTier: adaptedContext.contextTier,
      },
      notice: notes.length > 0 ? notes.join(" ") : null,
    };
  }

  function toggleExpanded(id: string) {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function addSession(engine: PairedWorkLane, template?: LaunchSessionDraft) {
    if (atLimit || disabled) return;
    const baseSettings = template
      ? { ...template.settings, defaultEngine: engine }
      : { ...defaultSettings, defaultEngine: engine };
    const { settings: adaptedBase, notice } = adaptSettingsForSelectedModel(baseSettings, baseSettings.model);
    const normalizedExisting = sessions.map((item) =>
      item.settings.defaultEngine === "SDK"
        ? { ...item, settings: { ...item.settings, defaultEngine: "CLI" as const } }
        : item,
    );
    const id = `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    if (notice) {
      setSessionNotices((current) => ({ ...current, [id]: notice }));
    }
    onChange([
      ...normalizedExisting,
      {
        id,
        label: "",
        settings:
          engine === "CASEIQ"
            ? { ...adaptedBase, defaultEngine: "CASEIQ", permissionMode: "default", outputFormat: "json" }
            : { ...adaptedBase, defaultEngine: "CLI" },
      },
    ]);
  }

  function removeSession(id: string) {
    if (sessions.length <= 1 || disabled) return;
    onChange(sessions.filter((item) => item.id !== id));
    setExpandedIds((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
  }

  function updateSession(id: string, patch: Partial<LaunchSessionDraft>) {
    onChange(sessions.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function updateSessionSettings(id: string, nextSettings: WorkExecutionSettingsValue) {
    setSessionNotices((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    onChange(
      sessions.map((item) => (item.id === id ? { ...item, settings: nextSettings } : item)),
    );
  }

  function updateSessionModel(id: string, currentSettings: WorkExecutionSettingsValue, nextModel: string) {
    const { settings: adapted, notice } = adaptSettingsForSelectedModel(currentSettings, nextModel);
    setSessionNotices((current) => {
      if (!notice) {
        if (!(id in current)) return current;
        const next = { ...current };
        delete next[id];
        return next;
      }
      return { ...current, [id]: notice };
    });
    onChange(sessions.map((item) => (item.id === id ? { ...item, settings: adapted } : item)));
  }

  return (
    <div className="border-t border-neutral-800">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-xs font-bold uppercase text-neutral-400">
            <Layers size={14} aria-hidden="true" />
            Sessions
          </span>
          <span
            className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
              isMulti
                ? "border-emerald-700/60 bg-emerald-950/50 text-emerald-300"
                : "border-neutral-700 bg-neutral-900 text-neutral-400"
            }`}
          >
            {sessions.length} / {MAX_WORK_SESSIONS}
          </span>
          {isMulti && (
            <span className="text-xs text-neutral-500">
              Parallel runs in isolated output folders · {summarizeLaunchSessions(sessions)}
            </span>
          )}
        </div>

        {canMultiSession && (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Add concurrent session">
            <button
              type="button"
              onClick={() => addSession("CLI")}
              disabled={atLimit || disabled}
              title={
                atLimit
                  ? `Maximum ${MAX_WORK_SESSIONS} sessions per Work`
                  : "Add a Copilot CLI session with independent model and Advanced settings"
              }
              className="ui-secondary-button min-h-8 gap-1.5 px-2.5 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus size={13} aria-hidden="true" />
              <TerminalSquare size={12} aria-hidden="true" />
              Add Copilot CLI
            </button>
            <button
              type="button"
              onClick={() => addSession("CASEIQ")}
              disabled={atLimit || disabled}
              title={
                atLimit
                  ? `Maximum ${MAX_WORK_SESSIONS} sessions per Work`
                  : "Add a CaseIQ session with independent model and Advanced settings"
              }
              className="ui-secondary-button min-h-8 gap-1.5 px-2.5 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus size={13} aria-hidden="true" />
              Add CaseIQ
            </button>
          </div>
        )}
      </div>

      <div className="space-y-2 border-t border-neutral-800/70 bg-neutral-950/20 px-4 py-3 sm:px-5">
        {sessions.map((session, index) => {
          const expanded = expandedIds.has(session.id);
          const isCaseIq = session.settings.defaultEngine === "CASEIQ";
          const overrides = advancedBadges(session.settings);
          const placeholder = autoSessionPlaceholder(sessions, index);

          return (
            <div
              key={session.id}
              data-launch-session-index={index}
              className="rounded-md border border-neutral-800 bg-neutral-950/60"
            >
              <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                {isMulti && (
                  <span className="grid size-6 shrink-0 place-items-center rounded bg-neutral-900 font-mono text-[11px] font-semibold text-neutral-400">
                    #{index + 1}
                  </span>
                )}

                <label className="flex shrink-0 items-center gap-1.5 text-xs text-neutral-400">
                  <span className="sr-only">
                    {isMulti ? `Session ${index + 1} runtime` : "Work runtime"}
                  </span>
                  <select
                    aria-label={isMulti ? `Session ${index + 1} runtime` : "Work runtime"}
                    value={session.settings.defaultEngine}
                    onChange={(event) => {
                      const nextEngine = event.target.value as WorkExecutionSettingsValue["defaultEngine"];
                      updateSessionSettings(session.id, {
                        ...session.settings,
                        defaultEngine: nextEngine,
                      });
                    }}
                    className="ui-input min-h-8 w-32 px-2.5 py-1 text-xs font-medium"
                  >
                    <option value="CLI">Copilot CLI</option>
                    {!isMulti && <option value="SDK">Copilot SDK</option>}
                    <option value="CASEIQ">CaseIQ</option>
                  </select>
                </label>

                <label className="flex w-48 shrink-0 items-center gap-1.5 text-xs text-neutral-400 sm:w-52">
                  <span className="sr-only">
                    {isMulti ? `Session ${index + 1} model` : "Work model"}
                  </span>
                  <select
                    aria-label={isMulti ? `Session ${index + 1} model` : "Work model"}
                    value={session.settings.model}
                    onChange={(event) => updateSessionModel(session.id, session.settings, event.target.value)}
                    className="ui-input min-h-8 w-full px-2.5 py-1 text-xs"
                  >
                    <option value="">{isCaseIq ? "Auto (CaseIQ default)" : "Auto model"}</option>
                    <CopilotModelOptions catalog={modelCatalog.catalog} value={session.settings.model} />
                  </select>
                </label>

                {overrides.length > 0 && (
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                    {overrides.map((badge) => (
                      <span
                        key={badge}
                        className="rounded border border-neutral-800 bg-neutral-900 px-1.5 py-0.5 font-mono text-[10px] text-neutral-400"
                      >
                        {badge}
                      </span>
                    ))}
                  </div>
                )}

                <div className="ml-auto flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => toggleExpanded(session.id)}
                    className={`flex min-h-8 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      expanded
                        ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-300"
                        : "border-neutral-800 bg-neutral-900/70 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200"
                    }`}
                  >
                    <SlidersHorizontal size={12} aria-hidden="true" />
                    <span>{isMulti ? "Advanced" : "Advanced settings"}</span>
                    <ChevronDown
                      size={12}
                      className={`transition-transform ${expanded ? "rotate-180" : ""}`}
                      aria-hidden="true"
                    />
                  </button>

                  {canMultiSession && (
                    <button
                      type="button"
                      disabled={atLimit || disabled}
                      onClick={() =>
                        addSession(
                          session.settings.defaultEngine === "CASEIQ" ? "CASEIQ" : "CLI",
                          session,
                        )
                      }
                      title={
                        atLimit
                          ? `Maximum ${MAX_WORK_SESSIONS} sessions reached`
                          : "Duplicate this session configuration"
                      }
                      aria-label={`Duplicate session ${index + 1}`}
                      className="grid size-8 place-items-center rounded-md border border-neutral-800 bg-neutral-900/70 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <Copy size={12} aria-hidden="true" />
                    </button>
                  )}

                  {isMulti && (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => removeSession(session.id)}
                      title={`Remove session #${index + 1}`}
                      aria-label={`Remove session ${index + 1}`}
                      className="grid size-8 place-items-center rounded-md border border-neutral-800 bg-neutral-900/70 text-neutral-400 hover:border-red-900/60 hover:bg-red-950/30 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>

              {(() => {
                const liveEffortMismatch = adaptReasoningEffortForModel(
                  modelCatalog.catalog,
                  session.settings.model,
                  session.settings.reasoningEffort,
                );
                const liveContextMismatch = adaptContextTierForModel(
                  modelCatalog.catalog,
                  session.settings.model,
                  session.settings.contextTier,
                );
                const hasLiveMismatch = liveEffortMismatch.adjusted || liveContextMismatch.adjusted;
                const liveMessage = [liveEffortMismatch.reason, liveContextMismatch.reason]
                  .filter(Boolean)
                  .join(" ");
                const infoNote = sessionNotices[session.id];
                if (hasLiveMismatch) {
                  return (
                    <div
                      role="status"
                      className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-900/40 bg-amber-950/20 px-3 py-1.5 text-[11px] text-amber-300"
                    >
                      <span>{liveMessage}</span>
                      <button
                        type="button"
                        onClick={() =>
                          updateSessionModel(session.id, session.settings, session.settings.model)
                        }
                        className="rounded border border-amber-700/70 bg-amber-900/40 px-2 py-0.5 font-semibold text-amber-200 hover:bg-amber-900/70"
                      >
                        Auto-adjust
                      </button>
                    </div>
                  );
                }
                if (infoNote) {
                  return (
                    <p
                      role="status"
                      className="border-t border-emerald-900/30 bg-emerald-950/15 px-3 py-1.5 text-[11px] text-emerald-400"
                    >
                      {infoNote}
                    </p>
                  );
                }
                return null;
              })()}

              {expanded && (
                <div className="space-y-3 border-t border-neutral-800/80 bg-neutral-950/40 px-3 py-3">
                  {isMulti && (
                    <label className="block max-w-xs text-xs text-neutral-400">
                      Session label (optional)
                      <input
                        value={session.label}
                        onChange={(event) => updateSession(session.id, { label: event.target.value })}
                        placeholder={placeholder}
                        maxLength={60}
                        className="ui-input mt-1.5 w-full px-3 py-1.5 text-sm"
                      />
                    </label>
                  )}
                  <WorkExecutionFields
                    value={session.settings}
                    onChange={(nextSettings) => updateSessionSettings(session.id, nextSettings)}
                    hideRuntimeAndModel
                    allowedEngines={isMulti ? ["CLI", "CASEIQ"] : ["CLI", "SDK", "CASEIQ"]}
                    sharedModelCatalog={modelCatalog}
                  />
                </div>
              )}
            </div>
          );
        })}

        {hasCaseIqSession && caseIqInstall && (!caseIqInstall.configured || !caseIqInstall.launchable || !caseIqInstall.webExecutionSupported) && (
          <div
            role="status"
            aria-label="CaseIQ setup guidance"
            className="space-y-3 rounded-md border border-amber-700/60 bg-amber-950/30 p-3 text-xs text-amber-200"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex min-w-0 items-start gap-2">
                <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-400" aria-hidden="true" />
                <div className="min-w-0 space-y-1">
                  <p className="font-semibold text-amber-200">
                    {!caseIqInstall.configured
                      ? "CaseIQ is not configured on this computer yet."
                      : !caseIqInstall.launchable
                        ? "CaseIQ installation needs attention before running."
                        : "PowerShell 7 (pwsh.exe) is required for CaseIQ web runs."}
                  </p>
                  <p className="leading-5 text-amber-300">
                    {!caseIqInstall.configured
                      ? "Point Work Board to your local CaseIQ Git repository folder (containing caseiq.ps1). It takes effect immediately without restarting."
                      : caseIqInstall.reason ?? caseIqInstall.webExecutionReason}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {caseIqInstall.editableInUi && (
                  <button
                    type="button"
                    onClick={() => setShowInlineCaseIqSetup((current) => !current)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-[var(--on-accent)] hover:bg-emerald-400"
                  >
                    <Settings size={13} aria-hidden="true" />
                    {showInlineCaseIqSetup ? "Hide quick setup" : "Configure CaseIQ now"}
                  </button>
                )}
                <Link
                  href="/settings#caseiq-installation"
                  className="ui-secondary-button min-h-8 px-2.5 py-1 text-xs font-semibold"
                >
                  Open in Settings
                </Link>
                <Link
                  href="/docs/caseiq#安装注册与部署"
                  className="text-xs font-semibold text-amber-300 underline hover:text-amber-200"
                >
                  Setup guide
                </Link>
              </div>
            </div>

            {showInlineCaseIqSetup && caseIqInstall.editableInUi && (
              <div className="border-t border-amber-800/50 pt-3">
                <CaseIqInstallationSettings
                  variant="inline"
                  initialStatus={caseIqInstall}
                  onSaved={(nextStatus) => {
                    setCaseIqInstall(nextStatus);
                    if (nextStatus.launchable && nextStatus.webExecutionSupported) {
                      setShowInlineCaseIqSetup(false);
                      onCaseIqConfigured?.();
                    }
                  }}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
