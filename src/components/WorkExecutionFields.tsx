"use client";

import { useState } from "react";
import { CopilotModelOptions, CopilotModelStatus, useCopilotModelCatalog } from "@/components/CopilotModelOptions";
import {
  adaptContextTierForModel,
  adaptReasoningEffortForModel,
  findCatalogModelOption,
  REASONING_EFFORT_LEVELS,
} from "@/lib/copilot-model-catalog";
import {
  BUILT_IN_EXECUTION_DEFAULTS,
  type ExecutionContextTier,
  type ExecutionReasoningEffort,
  type WorkExecutionSettingsValue,
  workDefaultsPayload,
  workExecutionSettingsValue,
} from "@/lib/execution-defaults";

export type WorkContextTier = ExecutionContextTier;
export type WorkReasoningEffort = ExecutionReasoningEffort;
export type { WorkExecutionSettingsValue } from "@/lib/execution-defaults";

export const DEFAULT_WORK_EXECUTION_SETTINGS = workExecutionSettingsValue(
  BUILT_IN_EXECUTION_DEFAULTS
);

export function workExecutionSettingsPayload(value: WorkExecutionSettingsValue) {
  return workDefaultsPayload({
    ...BUILT_IN_EXECUTION_DEFAULTS,
    ...value,
    workTimeoutSeconds: value.timeoutSeconds,
  });
}

export default function WorkExecutionFields({
  value,
  onChange,
  keepCliFieldsEnabled = false,
  hideRuntimeAndModel = false,
  allowedEngines,
  sharedModelCatalog,
}: {
  value: WorkExecutionSettingsValue;
  onChange: (value: WorkExecutionSettingsValue) => void;
  keepCliFieldsEnabled?: boolean;
  hideRuntimeAndModel?: boolean;
  allowedEngines?: readonly WorkExecutionSettingsValue["defaultEngine"][];
  sharedModelCatalog?: ReturnType<typeof useCopilotModelCatalog>;
}) {
  const localCatalog = useCopilotModelCatalog(!sharedModelCatalog);
  const modelCatalog = sharedModelCatalog ?? localCatalog;
  const [adjustmentNotice, setAdjustmentNotice] = useState<string | null>(null);
  const engines = allowedEngines ?? (["CLI", "SDK", "CASEIQ"] as const);
  const caseIq = value.defaultEngine === "CASEIQ";
  const cli = value.defaultEngine !== "SDK" || keepCliFieldsEnabled;
  const selectedModelOption = findCatalogModelOption(modelCatalog.catalog, value.model);
  const effortCheck = adaptReasoningEffortForModel(modelCatalog.catalog, value.model, value.reasoningEffort);
  const contextCheck = adaptContextTierForModel(modelCatalog.catalog, value.model, value.contextTier);
  const supportedEfforts = selectedModelOption?.supportedReasoningEfforts;
  const reasoningDisabledByModel =
    selectedModelOption?.supportsReasoningEffort === false ||
    (supportedEfforts !== undefined && supportedEfforts.length === 0);
  const longContextUnsupported = selectedModelOption?.supportsLongContext === false;

  function update<Key extends keyof WorkExecutionSettingsValue>(
    key: Key,
    nextValue: WorkExecutionSettingsValue[Key]
  ) {
    setAdjustmentNotice(null);
    onChange({ ...value, [key]: nextValue });
  }

  function handleModelChange(model: string) {
    const adaptedEffort = adaptReasoningEffortForModel(modelCatalog.catalog, model, value.reasoningEffort);
    const adaptedContext = adaptContextTierForModel(modelCatalog.catalog, model, value.contextTier);
    const notes = [adaptedEffort.reason, adaptedContext.reason].filter(Boolean);
    setAdjustmentNotice(notes.length > 0 ? notes.join(" ") : null);
    onChange({
      ...value,
      model,
      fallbackModel: !model || value.fallbackModel === model ? "" : value.fallbackModel,
      reasoningEffort: adaptedEffort.effort,
      contextTier: adaptedContext.contextTier,
    });
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {!hideRuntimeAndModel && (
        <>
          <label className="text-xs text-neutral-400">
            Runtime
            <select
              aria-label="Work runtime"
              value={value.defaultEngine}
              onChange={(event) => update("defaultEngine", event.target.value as WorkExecutionSettingsValue["defaultEngine"])}
              className="ui-input mt-1.5 w-full px-3 py-2 text-sm"
            >
              {engines.includes("CLI") && <option value="CLI">Copilot CLI</option>}
              {engines.includes("SDK") && <option value="SDK">Copilot SDK</option>}
              {engines.includes("CASEIQ") && <option value="CASEIQ">CaseIQ</option>}
            </select>
          </label>

          <label className="text-xs text-neutral-400">
            Model
            <select
              value={value.model}
              onChange={(event) => handleModelChange(event.target.value)}
              className="ui-input mt-1.5 w-full px-3 py-2 text-sm"
            >
              <option value="">{caseIq ? "Auto (CaseIQ default)" : "Auto"}</option>
              <CopilotModelOptions catalog={modelCatalog.catalog} value={value.model} />
            </select>
          </label>
        </>
      )}

      <label className={`text-xs ${cli ? "text-neutral-400" : "text-neutral-600"}`}>
        Fallback model{value.defaultEngine === "SDK" ? " (CLI only)" : ""}
        <select
          value={value.fallbackModel}
          onChange={(event) => update("fallbackModel", event.target.value)}
          disabled={!cli || !value.model}
          className="ui-input mt-1.5 w-full px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value="">None</option>
          <CopilotModelOptions catalog={modelCatalog.catalog} value={value.fallbackModel} exclude={value.model} />
        </select>
      </label>

      <label className={`text-xs ${cli ? "text-neutral-400" : "text-neutral-600"}`}>
        Agent{value.defaultEngine === "SDK" ? " (CLI only)" : ""}
        <input
          value={value.agent}
          onChange={(event) => update("agent", event.target.value)}
          disabled={!cli}
          maxLength={200}
          placeholder={caseIq ? "CaseIQ default agent" : "Default agent"}
          className="ui-input mt-1.5 w-full px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
        />
      </label>

      <label className="text-xs text-neutral-400">
        Context
        <select
          value={value.contextTier}
          onChange={(event) => update("contextTier", event.target.value as ExecutionContextTier)}
          className="ui-input mt-1.5 w-full px-3 py-2 text-sm"
        >
          <option value="">Default</option>
          <option value="default">default</option>
          <option value="long_context" disabled={longContextUnsupported}>
            long_context{longContextUnsupported ? ` (unsupported by ${value.model})` : ""}
          </option>
        </select>
      </label>

      <label className="text-xs text-neutral-400">
        Think effort{supportedEfforts?.length ? ` (max: ${supportedEfforts.at(-1)})` : ""}
        <select
          value={value.reasoningEffort}
          onChange={(event) => update("reasoningEffort", event.target.value as ExecutionReasoningEffort)}
          className="ui-input mt-1.5 w-full px-3 py-2 text-sm"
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

      <label className={`text-xs ${cli ? "text-neutral-400" : "text-neutral-600"}`}>
        Permissions{caseIq ? " (CaseIQ managed)" : value.defaultEngine === "SDK" ? " (CLI only)" : ""}
        <select
          value={caseIq ? "default" : value.permissionMode}
          onChange={(event) => update("permissionMode", event.target.value as "default" | "full")}
          disabled={!cli || caseIq}
          className="ui-input mt-1.5 w-full px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-50"
        >
          <option value="default">{caseIq ? "Original CaseIQ policy + explicit tool approvals" : "Standard tools"}</option>
          <option value="full">Full access</option>
        </select>
      </label>

      <label className="text-xs text-neutral-400">
        Output
        <select
          value={caseIq ? "json" : value.outputFormat}
          onChange={(event) => update("outputFormat", event.target.value as "text" | "json")}
          disabled={caseIq}
          className="ui-input mt-1.5 w-full px-3 py-2 text-sm"
        >
          <option value="text">Readable text</option>
          <option value="json">JSON events</option>
        </select>
      </label>

      {caseIq && <p className="text-xs text-neutral-400 sm:col-span-2 lg:col-span-4">
        CaseIQ runs your Prompt here through its original launcher, with streaming output and Follow Up.
        No Terminal opens. CaseIQ keeps its own plugins and permissions.
        Your CLI/SDK output and permission preferences are kept when switching Runtime.
        {" "}<a href="/docs/caseiq" className="text-emerald-400 hover:underline">CaseIQ setup guide</a>
      </p>}
      <label className="text-xs text-neutral-400">
        Timeout
        <div className="mt-1.5 grid grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)] gap-2">
          <select
            aria-label="Work timeout mode"
            value={value.timeoutSeconds === null ? "none" : "custom"}
            onChange={(event) => update(
              "timeoutSeconds",
              event.target.value === "none" ? null : 1800
            )}
            className="ui-input w-full px-2 py-2 text-sm"
          >
            <option value="none">None</option>
            <option value="custom">Custom</option>
          </select>
          <input
            aria-label="Work timeout seconds"
            type="number"
            min={30}
            max={86400}
            value={value.timeoutSeconds ?? ""}
            onChange={(event) => {
              if (event.target.valueAsNumber >= 30) {
                update("timeoutSeconds", event.target.valueAsNumber);
              }
            }}
            disabled={value.timeoutSeconds === null}
            placeholder="Seconds"
            className="ui-input min-w-0 px-2 py-2 font-mono text-sm disabled:cursor-not-allowed disabled:opacity-45"
          />
        </div>
      </label>
      {(effortCheck.adjusted || contextCheck.adjusted) && (
        <div role="status" className="col-span-full flex flex-wrap items-center gap-2 rounded-md border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-300">
          <span>
            {[effortCheck.reason, contextCheck.reason].filter(Boolean).join(" ")}
          </span>
          <button
            type="button"
            onClick={() => {
              setAdjustmentNotice(null);
              onChange({
                ...value,
                reasoningEffort: effortCheck.effort,
                contextTier: contextCheck.contextTier,
              });
            }}
            className="rounded border border-amber-700/70 bg-amber-900/40 px-2 py-0.5 font-semibold text-amber-200 hover:bg-amber-900/70"
          >
            Apply compatible settings
          </button>
        </div>
      )}
      {adjustmentNotice && !effortCheck.adjusted && !contextCheck.adjusted && (
        <p role="status" className="col-span-full text-xs text-emerald-400">
          {adjustmentNotice}
        </p>
      )}
      <CopilotModelStatus {...modelCatalog} selected={[value.model, value.fallbackModel]} />
    </div>
  );
}