"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, RefreshCw, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { CopilotModelOptions, useCopilotModelCatalog } from "@/components/CopilotModelOptions";
import {
  adaptContextTierForModel,
  adaptReasoningEffortForModel,
  findCatalogModelOption,
  modelOptionsForSelection,
  REASONING_EFFORT_LEVELS,
  type CopilotReasoningEffort,
} from "@/lib/copilot-model-catalog";
import {
  formatSessionSettingsLabel,
  hasSessionExecutionOverrides,
  type SessionExecutionSettings,
} from "@/lib/session-execution-settings";

export type SharedModelCatalogState = ReturnType<typeof useCopilotModelCatalog>;

export function computeSessionControlsFloatingStyle(
  triggerRect: { top: number; bottom: number; left: number; right: number },
  viewportWidth: number,
  viewportHeight: number,
  preferDirection: "up" | "down",
): CSSProperties {
  const margin = 12;
  const width = Math.min(360, Math.max(260, viewportWidth - margin * 2));
  const preferredLeft = preferDirection === "up"
    ? triggerRect.right - width
    : triggerRect.left;
  const left = Math.min(Math.max(margin, preferredLeft), Math.max(margin, viewportWidth - width - margin));
  const spaceAbove = triggerRect.top - margin - 6;
  const spaceBelow = viewportHeight - triggerRect.bottom - margin - 6;
  const openUpward = preferDirection === "up"
    ? spaceAbove >= 260 || spaceAbove >= spaceBelow
    : spaceBelow < 260 && spaceAbove > spaceBelow;

  if (openUpward) {
    return {
      position: "fixed",
      left: `${Math.round(left)}px`,
      bottom: `${Math.max(margin, Math.round(viewportHeight - triggerRect.top + 6))}px`,
      width: `${Math.round(width)}px`,
      maxHeight: `${Math.round(Math.min(460, Math.max(200, spaceAbove)))}px`,
      zIndex: 60,
    };
  }

  return {
    position: "fixed",
    left: `${Math.round(left)}px`,
    top: `${Math.max(margin, Math.round(triggerRect.bottom + 6))}px`,
    width: `${Math.round(width)}px`,
    maxHeight: `${Math.round(Math.min(460, Math.max(200, spaceBelow)))}px`,
    zIndex: 60,
  };
}

export default function SessionExecutionControls({
  variant = "bar",
  engine,
  sessionLabel,
  baseline,
  value,
  onChange,
  onReset,
  disabled = false,
  steerable = false,
  sharedModelCatalog,
  onRequestCatalog,
}: {
  variant?: "bar" | "lane";
  engine: "CLI" | "SDK" | "CASEIQ";
  sessionLabel?: string;
  baseline: SessionExecutionSettings;
  value: SessionExecutionSettings;
  onChange: (next: SessionExecutionSettings) => void;
  onReset: () => void;
  disabled?: boolean;
  steerable?: boolean;
  sharedModelCatalog?: SharedModelCatalogState;
  onRequestCatalog?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [catalogRequested, setCatalogRequested] = useState(false);
  const [adjustmentNotice, setAdjustmentNotice] = useState<string | null>(null);
  const [floatingStyle, setFloatingStyle] = useState<CSSProperties | undefined>(undefined);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const localCatalog = useCopilotModelCatalog(!sharedModelCatalog && catalogRequested);
  const modelCatalog = sharedModelCatalog ?? localCatalog;

  const isSdk = engine === "SDK";
  const isCaseIq = engine === "CASEIQ";
  const modified = hasSessionExecutionOverrides(baseline, value, engine);
  const summaryLabel = formatSessionSettingsLabel(value, engine);
  const modelValue = value.model ?? "";
  const fallbackValue = value.fallbackModel ?? "";
  const effortValue = value.reasoningEffort ?? "";
  const contextValue = value.contextTier ?? "";
  const agentValue = value.agent ?? "";

  const selectedModelOption = findCatalogModelOption(modelCatalog.catalog, modelValue);
  const effortCheck = adaptReasoningEffortForModel(modelCatalog.catalog, modelValue, effortValue);
  const contextCheck = adaptContextTierForModel(modelCatalog.catalog, modelValue, contextValue);
  const supportedEfforts = selectedModelOption?.supportedReasoningEfforts;
  const reasoningDisabledByModel =
    selectedModelOption?.supportsReasoningEffort === false ||
    (supportedEfforts !== undefined && supportedEfforts.length === 0);
  const longContextUnsupported = selectedModelOption?.supportsLongContext === false;
  const unavailableModels = [...new Set([modelValue, fallbackValue].filter(Boolean))].filter(
    (id) =>
      modelOptionsForSelection(modelCatalog.catalog, id).find((item) => item.id === id)
        ?.availability === "unavailable",
  );

  function toggleOpen() {
    if (disabled) return;
    setOpen((current) => {
      const next = !current;
      if (next) {
        setCatalogRequested(true);
        onRequestCatalog?.();
      }
      return next;
    });
  }

  useLayoutEffect(() => {
    if (!open) return;
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      setFloatingStyle(
        computeSessionControlsFloatingStyle(
          rect,
          window.innerWidth,
          window.innerHeight,
          variant === "lane" ? "down" : "up",
        ),
      );
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, variant]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        !target ||
        triggerRef.current?.contains(target) ||
        panelRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function handleModelChange(nextModelRaw: string) {
    const nextModel = nextModelRaw.trim() || null;
    const adaptedEffort = adaptReasoningEffortForModel(modelCatalog.catalog, nextModel, effortValue);
    const adaptedContext = adaptContextTierForModel(modelCatalog.catalog, nextModel, contextValue);
    const notes = [adaptedEffort.reason, adaptedContext.reason].filter(Boolean);
    setAdjustmentNotice(notes.length > 0 ? notes.join(" ") : null);
    onChange({
      ...value,
      model: nextModel,
      fallbackModel: !nextModel || value.fallbackModel === nextModel ? null : value.fallbackModel,
      reasoningEffort: adaptedEffort.effort || null,
      contextTier: adaptedContext.contextTier || null,
    });
  }

  const triggerTitle = sessionLabel
    ? `Switch ${sessionLabel} model, think effort, context, or agent (${summaryLabel})`
    : `Switch session model, think effort, context, or agent (${summaryLabel})`;

  const popover = open ? (
    <div
      ref={panelRef}
      id={panelId}
      role="dialog"
      aria-label={sessionLabel ? `${sessionLabel} model and execution settings` : "Session model and execution settings"}
      style={floatingStyle}
      className="flex flex-col overflow-y-auto rounded-lg border border-neutral-700 bg-[var(--surface)] text-xs text-neutral-200 shadow-2xl"
    >
      <div className="flex items-center justify-between gap-2 border-b border-neutral-800 px-3 py-2">
        <div className="min-w-0">
          <p className="truncate font-semibold text-neutral-100">
            {sessionLabel ? `${sessionLabel} settings` : "Session model & effort"}
          </p>
          <p className="text-[11px] text-neutral-400">
            Applies to the next Follow Up{steerable ? " or queued Run" : " / queued Run"}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            triggerRef.current?.focus({ preventScroll: true });
          }}
          aria-label="Close session settings"
          className="grid size-7 shrink-0 place-items-center rounded-md text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <div className="space-y-3 p-3">
        <label className="block text-[11px] text-neutral-400">
          Model
          <select
            aria-label={sessionLabel ? `${sessionLabel} model` : "Session model"}
            value={modelValue}
            onChange={(event) => handleModelChange(event.target.value)}
            className="ui-input mt-1 w-full px-2.5 py-1.5 text-xs"
          >
            <option value="">{isCaseIq ? "Auto (CaseIQ default)" : "Auto"}</option>
            <CopilotModelOptions catalog={modelCatalog.catalog} value={modelValue} />
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block text-[11px] text-neutral-400">
            Think effort{supportedEfforts?.length ? ` (max: ${supportedEfforts.at(-1)})` : ""}
            <select
              aria-label={sessionLabel ? `${sessionLabel} think effort` : "Session think effort"}
              value={effortValue}
              onChange={(event) => {
                setAdjustmentNotice(null);
                onChange({
                  ...value,
                  reasoningEffort: (event.target.value || null) as CopilotReasoningEffort | null,
                });
              }}
              className="ui-input mt-1 w-full px-2 py-1.5 text-xs"
            >
              <option value="">Default</option>
              {REASONING_EFFORT_LEVELS.map((effort) => {
                const unsupported =
                  reasoningDisabledByModel ||
                  (supportedEfforts !== undefined && !supportedEfforts.includes(effort));
                return (
                  <option key={effort} value={effort} disabled={unsupported}>
                    {effort}{unsupported ? " (unsupported)" : ""}
                  </option>
                );
              })}
            </select>
          </label>

          <label className="block text-[11px] text-neutral-400">
            Context
            <select
              aria-label={sessionLabel ? `${sessionLabel} context tier` : "Session context tier"}
              value={contextValue}
              onChange={(event) => {
                setAdjustmentNotice(null);
                onChange({
                  ...value,
                  contextTier: (event.target.value || null) as SessionExecutionSettings["contextTier"],
                });
              }}
              className="ui-input mt-1 w-full px-2 py-1.5 text-xs"
            >
              <option value="">Default</option>
              <option value="default">default</option>
              <option value="long_context" disabled={longContextUnsupported}>
                long_context{longContextUnsupported ? " (unsupported)" : ""}
              </option>
            </select>
          </label>
        </div>

        {!isSdk && (
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-[11px] text-neutral-400">
              Agent
              <input
                aria-label={sessionLabel ? `${sessionLabel} agent` : "Session agent"}
                value={agentValue}
                onChange={(event) => {
                  setAdjustmentNotice(null);
                  onChange({ ...value, agent: event.target.value.trim() || null });
                }}
                maxLength={200}
                placeholder={isCaseIq ? "CaseIQ default" : "Default agent"}
                className="ui-input mt-1 w-full px-2 py-1.5 text-xs"
              />
            </label>

            <label className="block text-[11px] text-neutral-400">
              Fallback model
              <select
                aria-label={sessionLabel ? `${sessionLabel} fallback model` : "Session fallback model"}
                value={fallbackValue}
                onChange={(event) => {
                  setAdjustmentNotice(null);
                  onChange({ ...value, fallbackModel: event.target.value || null });
                }}
                disabled={!modelValue}
                className="ui-input mt-1 w-full px-2 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50"
              >
                <option value="">None</option>
                <CopilotModelOptions catalog={modelCatalog.catalog} value={fallbackValue} exclude={modelValue} />
              </select>
            </label>
          </div>
        )}

        {(effortCheck.adjusted || contextCheck.adjusted) && (
          <div
            role="status"
            className="space-y-1.5 rounded-md border border-amber-800/60 bg-amber-950/30 px-2.5 py-2 text-[11px] text-amber-300"
          >
            <p>{[effortCheck.reason, contextCheck.reason].filter(Boolean).join(" ")}</p>
            <button
              type="button"
              onClick={() => {
                setAdjustmentNotice(null);
                onChange({
                  ...value,
                  reasoningEffort: effortCheck.effort || null,
                  contextTier: contextCheck.contextTier || null,
                });
              }}
              className="rounded border border-amber-700/70 bg-amber-900/40 px-2 py-0.5 font-semibold text-amber-200 hover:bg-amber-900/70"
            >
              Apply compatible settings
            </button>
          </div>
        )}

        {adjustmentNotice && !effortCheck.adjusted && !contextCheck.adjusted && (
          <p role="status" className="text-[11px] text-emerald-400">
            {adjustmentNotice}
          </p>
        )}

        <div className="flex items-center justify-between gap-2 text-[11px] text-neutral-500">
          <span
            role={modelCatalog.error || unavailableModels.length ? "alert" : "status"}
            className={modelCatalog.error || unavailableModels.length ? "text-amber-400" : undefined}
          >
            {modelCatalog.loading
              ? "Checking models..."
              : modelCatalog.error
                ? modelCatalog.error
                : unavailableModels.length
                  ? `Unavailable: ${unavailableModels.join(", ")}`
                  : steerable
                    ? "Steer uses the running turn's current model."
                    : "Future Follow Ups inherit the new settings."}
          </span>
          <button
            type="button"
            disabled={modelCatalog.loading}
            onClick={() => modelCatalog.refresh()}
            className="inline-flex shrink-0 items-center gap-1 text-neutral-400 hover:text-neutral-200 disabled:opacity-40"
            aria-label="Refresh model catalog"
          >
            <RefreshCw size={11} className={modelCatalog.loading ? "animate-spin" : undefined} aria-hidden="true" />
            Refresh
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 border-t border-neutral-800 bg-neutral-950/40 px-3 py-2">
        {modified ? (
          <button
            type="button"
            onClick={() => {
              setAdjustmentNotice(null);
              onReset();
            }}
            className="inline-flex items-center gap-1 rounded px-2 py-1 text-[11px] font-medium text-neutral-300 hover:bg-neutral-800 hover:text-white"
          >
            <RotateCcw size={12} aria-hidden="true" />
            Reset
          </button>
        ) : (
          <span className="text-[11px] text-neutral-500">Using current session settings</span>
        )}
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            triggerRef.current?.focus({ preventScroll: true });
          }}
          className="rounded-md bg-neutral-800 px-2.5 py-1 text-[11px] font-semibold text-neutral-100 hover:bg-neutral-700"
        >
          Done
        </button>
      </div>
    </div>
  ) : null;

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={triggerTitle}
        title={triggerTitle}
        onClick={toggleOpen}
        className={
          variant === "lane"
            ? `work-paired-model-chip disabled:cursor-not-allowed disabled:opacity-50${
                modified ? " is-modified" : ""
              }`
            : `inline-flex min-h-7 max-w-full cursor-pointer items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                modified
                  ? "border-emerald-600/70 bg-emerald-950/40 text-emerald-200 hover:border-emerald-500"
                  : "border-neutral-700/80 bg-neutral-900/70 text-neutral-300 hover:border-neutral-500 hover:text-neutral-100"
              }`
        }
      >
        {variant === "bar" && (
          <SlidersHorizontal size={12} className="shrink-0 opacity-80" aria-hidden="true" />
        )}
        <span className="truncate font-mono">{summaryLabel}</span>
        {modified && (
          <span
            className="size-1.5 shrink-0 rounded-full bg-emerald-400"
            aria-hidden="true"
            title="Changed for next Follow Up"
          />
        )}
        <ChevronDown
          size={12}
          className={`shrink-0 opacity-70 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden="true"
        />
      </button>
      {variant === "bar" && modified && !disabled && (
        <button
          type="button"
          onClick={() => {
            setAdjustmentNotice(null);
            onReset();
          }}
          title="Reset to current session settings"
          aria-label="Reset session settings"
          className="grid size-6 shrink-0 place-items-center rounded text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
        >
          <RotateCcw size={11} aria-hidden="true" />
        </button>
      )}
      {popover && typeof document !== "undefined" ? createPortal(popover, document.body) : popover}
    </span>
  );
}
