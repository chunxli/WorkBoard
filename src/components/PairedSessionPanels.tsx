"use client";

import { Fragment, useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AlertCircle, ArrowDown, ArrowUpRight, Check, Columns2, Download, FolderOpen, GripVertical, ListPlus, LoaderCircle, MessageSquareText, RotateCcw, ScrollText, TerminalSquare, X } from "lucide-react";
import CaseIqRuntimeTag from "@/components/CaseIqRuntimeTag";
import PaneResizeHandle from "@/components/PaneResizeHandle";
import {
  applyPairedSessionSplit, clampMultiSessionLaneWidth, keyboardMultiSessionLaneWidth, keyboardPairedSessionSplit,
  measuredPairedSessionSplit, movedMultiSessionLaneWidth, movedPairedSessionSplit, MULTI_SESSION_LANE_WIDTHS_KEY,
  multiSessionLaneWidthLimits, PAIRED_SESSION_SPLIT_KEY, pairedSessionSplitLimits, readMultiSessionLaneWidths,
  readPairedSessionSplit,
} from "@/lib/work-pane-layout";
import { pairedLaneInfo, pairedWorkLanes, type PairedWorkLane, type PairedWorkReceipt } from "@/lib/work-session-pair";

export interface SessionSlotDescriptor {
  slotKey: string;
  label: string;
  engine: PairedWorkLane;
  model?: string | null;
  reasoningEffort?: string | null;
}

export const DEFAULT_PAIRED_SLOTS: readonly SessionSlotDescriptor[] = [
  { slotKey: "CLI", label: pairedLaneInfo.CLI.label, engine: "CLI" },
  { slotKey: "CASEIQ", label: pairedLaneInfo.CASEIQ.label, engine: "CASEIQ" },
];

export type PairedSessionView = "both" | string;
export type PairedLaneControl = { parentRunId: string | null; blockedReason: string | null; queued: boolean };

export const pairedViewLanes = (view: PairedSessionView): readonly PairedWorkLane[] =>
  view === "both" ? pairedWorkLanes : [view === "CASEIQ" ? "CASEIQ" : "CLI"];

export function pairedViewSlots(
  view: PairedSessionView,
  slots: readonly SessionSlotDescriptor[] = DEFAULT_PAIRED_SLOTS,
): readonly SessionSlotDescriptor[] {
  if (view === "both") return slots;
  const matched = slots.find((slot) => slot.slotKey === view);
  return matched ? [matched] : slots;
}

export function readPairedSessionView(
  value: string | null,
  slots: readonly SessionSlotDescriptor[] = DEFAULT_PAIRED_SLOTS,
): PairedSessionView {
  if (!value || value.toLowerCase() === "both" || value.toLowerCase() === "all") return "both";
  const lower = value.toLowerCase();
  const matched = slots.find((slot) => slot.slotKey.toLowerCase() === lower);
  if (matched) return matched.slotKey;
  if (lower === "cli" && slots.some((slot) => slot.slotKey === "CLI")) return "CLI";
  if (lower === "caseiq" && slots.some((slot) => slot.slotKey === "CASEIQ")) return "CASEIQ";
  return "both";
}

export function useRememberedPairedSessionView(workId: string | null) {
  const key = workId ? `workboard:session-view:${workId}` : null;
  const [stored, setStored] = useState<{ key: string; view: PairedSessionView | null } | null>(null);
  const remembered = stored?.key === key ? stored : null;

  useEffect(() => {
    if (!key) return;
    const timer = setTimeout(() => {
      let view: string | null = null;
      try { view = window.localStorage.getItem(key); }
      catch (error) { console.warn("[Work Board] Could not restore the Session tab.", error); }
      setStored((current) => current?.key === key ? current : { key, view });
    }, 0);
    return () => clearTimeout(timer);
  }, [key]);

  function rememberView(view: PairedSessionView) {
    if (!key) return;
    setStored({ key, view });
    try { window.localStorage.setItem(key, view); }
    catch (error) { console.warn("[Work Board] Could not remember the Session tab.", error); }
  }

  return { rememberedView: remembered?.view ?? null, restored: key === null || remembered !== null, rememberView };
}

function isLegacyPairDescriptors(slots: readonly SessionSlotDescriptor[]): boolean {
  return (
    slots.length === 2 &&
    slots[0].slotKey === "CLI" &&
    slots[0].engine === "CLI" &&
    slots[1].slotKey === "CASEIQ" &&
    slots[1].engine === "CASEIQ"
  );
}

export function PairedFollowUpTargets({
  view,
  slots = DEFAULT_PAIRED_SLOTS,
  selectedKeys,
  onToggleTarget,
  controls,
  blockedReason,
  locked,
  hintId,
}: {
  view: PairedSessionView;
  slots?: readonly SessionSlotDescriptor[];
  selectedKeys?: ReadonlySet<string>;
  onToggleTarget?: (slotKey: string) => void;
  controls: Partial<Record<string, PairedLaneControl>>;
  blockedReason: string | null;
  locked: boolean;
  hintId: string;
}) {
  const visibleSlots = pairedViewSlots(view, slots);
  const activeTargets =
    view === "both" && selectedKeys
      ? visibleSlots.filter((slot) => selectedKeys.has(slot.slotKey))
      : visibleSlots;
  const canToggle = Boolean(onToggleTarget && view === "both" && visibleSlots.length >= 2 && !locked);
  const reasons = locked || blockedReason ? [] : activeTargets.flatMap((slot) => {
    const reason = controls[slot.slotKey]?.blockedReason;
    return reason ? [{ slot, reason }] : [];
  });
  return <div className="work-paired-destinations" role="status">
    <ul className="work-paired-target-list" aria-label="Follow Up destinations">
      {visibleSlots.map((slot) => {
        const isSelected = !selectedKeys || view !== "both" || selectedKeys.has(slot.slotKey);
        const control = controls[slot.slotKey];
        const state = !isSelected
          ? "excluded"
          : locked
            ? "locked"
            : blockedReason || control?.blockedReason
              ? "blocked"
              : !control?.parentRunId
                ? "checking"
                : control.queued
                  ? "queued"
                  : "ready";
        const label = {
          excluded: "Skipped",
          locked: "Locked",
          blocked: "Unavailable",
          checking: "Checking...",
          queued: "Will queue",
          ready: "Ready",
        }[state];
        return <li
          key={slot.slotKey}
          className={canToggle ? "work-paired-target work-paired-target-interactive" : "work-paired-target"}
          data-state={state}
        >
          {canToggle ? (
            <button
              type="button"
              aria-pressed={isSelected}
              disabled={isSelected && activeTargets.length <= 1}
              onClick={() => onToggleTarget?.(slot.slotKey)}
              className="work-paired-target-toggle"
              title={
                isSelected && activeTargets.length <= 1
                  ? "At least one Session must be selected"
                  : isSelected
                    ? `Exclude ${slot.label} from this Follow Up`
                    : `Include ${slot.label} in this Follow Up`
              }
            >
              <span className="work-paired-target-dot" aria-hidden="true" />
              <strong>{slot.label}</strong>
              <span>{label}</span>
            </button>
          ) : (
            <>
              <span className="work-paired-target-dot" aria-hidden="true" />
              <strong>{slot.label}</strong>
              <span>{label}</span>
            </>
          )}
        </li>;
      })}
    </ul>
    <div id={hintId} className="work-paired-target-reasons">
      {!locked && blockedReason && <p>{blockedReason}</p>}
      {reasons.map(({ slot, reason }) => <p key={slot.slotKey}><strong>{slot.label}:</strong> {reason}</p>)}
      {!locked && view === "both" && activeTargets.length > 1 && reasons.length > 0 && (
        <p>
          {isLegacyPairDescriptors(slots) && activeTargets.length === 2
            ? "Both Sessions must be available to send together."
            : "All selected Sessions must be available to send together (or click a Session above to skip it)."}
        </p>
      )}
    </div>
  </div>;
}

export function PairedFollowUpReceipt({ receipt, onDismiss }: {
  receipt: PairedWorkReceipt | null;
  onDismiss(): void;
}) {
  const outcomes = receipt?.runs.map(({ lane, label, queued }) =>
    `${label ?? pairedLaneInfo[lane].label}: ${queued ? "added to queue" : "accepted"}`);
  return <>
    <span role="status" className="sr-only">{outcomes && `Follow Up confirmed. ${outcomes.join(". ")}.`}</span>
    {receipt && <section aria-label="Last confirmed Follow Up" className="work-paired-receipt">
      <p className="work-paired-receipt-title"><Check size={14} aria-hidden="true" /> Last confirmed Follow Up</p>
      <ul className="work-paired-receipt-links">
        {receipt.runs.map(({ lane, slotKey, label: runLabel, runId, queued }) => {
          const label = runLabel ?? pairedLaneInfo[lane].label;
          const status = queued ? "Added to queue" : "Accepted";
          return <li key={slotKey ?? lane}>
            <a href={`/runs/${runId}`} target="_blank" rel="noopener noreferrer" data-queued={queued || undefined}
              aria-label={`Open ${label} Run in a new tab: ${status}`}
              title={`${status} at submission. Open Run for current status.`}>
              {queued ? <ListPlus size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
              <strong>{label}</strong> <span>{status}</span>
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          </li>;
        })}
      </ul>
      <button type="button" className="work-toolbar-action work-paired-receipt-dismiss"
        title="Dismiss Follow Up receipt" aria-label="Dismiss Follow Up receipt" onClick={onDismiss}>
        <X size={14} aria-hidden="true" />
      </button>
    </section>}
  </>;
}

export type PairedResultFilesAction = { panelId: string; open(opener: HTMLButtonElement): void };
export type PairedTerminalResumeAction = {
  runId: string | null;
  state: "ready" | "active" | "unavailable";
  canOpenLocal: boolean;
  disabledReason?: string | null;
};

export function PairedLaneToolbar({
  lane,
  label: customLabel,
  modelLabel,
  reasoningEffort,
  settingsControl,
  sessionId,
  headingId,
  runActions,
  raw,
  hasRun,
  downloadHref,
  showLatest,
  newMessages,
  toggleRaw,
  resultFiles,
  terminalResume,
  onTerminalResumed,
  onTerminalError,
}: {
  lane: PairedWorkLane;
  label?: string;
  modelLabel?: string | null;
  reasoningEffort?: string | null;
  settingsControl?: ReactNode;
  sessionId: string;
  headingId: string;
  runActions?: ReactNode;
  raw: boolean;
  hasRun: boolean;
  downloadHref?: string;
  showLatest?: () => void;
  newMessages?: boolean;
  toggleRaw(): void;
  resultFiles?: PairedResultFilesAction;
  terminalResume?: PairedTerminalResumeAction;
  onTerminalResumed?: () => void;
  onTerminalError?: (message: string | null) => void;
}) {
  const [resumingTerminal, setResumingTerminal] = useState(false);
  const label = customLabel ?? pairedLaneInfo[lane].label;
  const resultFilesLabel = `Open ${label} result files`;
  const canResume = Boolean(
    terminalResume &&
    terminalResume.canOpenLocal &&
    terminalResume.runId &&
    terminalResume.state !== "unavailable" &&
    !terminalResume.disabledReason
  );
  const terminalLabel = resumingTerminal
    ? `Opening ${label} in Windows Terminal...`
    : terminalResume?.disabledReason
      ? terminalResume.disabledReason
      : terminalResume?.state === "active"
        ? `Check and resume ${label} in Windows Terminal`
        : canResume
          ? `Resume ${label} in Windows Terminal`
          : `${label} has no resumable Terminal session`;

  async function launchResume() {
    if (!canResume || !terminalResume?.runId || resumingTerminal) return;
    setResumingTerminal(true);
    onTerminalError?.(null);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(terminalResume.runId)}/resume-terminal`, {
        method: "POST",
        signal: controller.signal,
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof body.error === "string" ? body.error : `Failed to resume ${label} in Windows Terminal.`);
      }
      if (typeof body.runId !== "string") {
        throw new Error("Terminal Resume did not start.");
      }
      onTerminalResumed?.();
    } catch (reason) {
      onTerminalError?.(
        reason instanceof DOMException && reason.name === "AbortError"
          ? "The Terminal request timed out. Refresh to check its status."
          : reason instanceof Error
            ? reason.message
            : String(reason)
      );
    } finally {
      clearTimeout(timeout);
      setResumingTerminal(false);
    }
  }

  return <header className="work-conversation-toolbar work-paired-lane-toolbar">
    <div className="work-paired-lane-identity">
      <h2 id={headingId}>
        {lane === "CASEIQ" ? (
          customLabel && customLabel !== pairedLaneInfo.CASEIQ.label ? (
            <><CaseIqRuntimeTag /><span>{customLabel.replace(/^CaseIQ\s*/i, "#")}</span></>
          ) : (
            <CaseIqRuntimeTag />
          )
        ) : (
          <><TerminalSquare size={15} aria-hidden="true" />{label}</>
        )}
      </h2>
      {settingsControl ?? (modelLabel && (
        <span className="work-paired-model-chip" title={`Model: ${modelLabel}${reasoningEffort ? ` · effort: ${reasoningEffort}` : ""}`}>
          {modelLabel}{reasoningEffort ? ` · ${reasoningEffort}` : ""}
        </span>
      ))}
      <span className="work-paired-session-id" title={`Session ${sessionId}`}>{sessionId.slice(0, 8)}</span>
    </div>
    {runActions}
    {(hasRun || resultFiles) && <div className="work-paired-lane-actions" role="group" aria-label={`${label} view actions`}>
      {resultFiles && <button type="button" className="work-toolbar-action work-toolbar-control size-8"
        title={resultFilesLabel} aria-label={resultFilesLabel} aria-controls={resultFiles.panelId}
        onClick={(event) => resultFiles.open(event.currentTarget)}>
        <FolderOpen size={15} aria-hidden="true" />
      </button>}
      {hasRun && <button type="button" className="work-toolbar-action work-toolbar-control size-8"
        disabled={!canResume || resumingTerminal}
        aria-label={terminalLabel} title={terminalLabel}
        onClick={() => void launchResume()}>
        {resumingTerminal
          ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
          : <TerminalSquare size={14} aria-hidden="true" />}
      </button>}
      {hasRun && <button type="button" className="work-toolbar-action work-toolbar-control size-8"
        aria-label="Raw output" aria-pressed={raw} title={raw ? "Back to conversation" : "Show raw output"} onClick={toggleRaw}>
        {raw ? <MessageSquareText size={14} aria-hidden="true" /> : <ScrollText size={14} aria-hidden="true" />}
      </button>}
      {showLatest && !raw && <button type="button" className="work-toolbar-action work-toolbar-control size-8"
        data-new-messages={newMessages || undefined}
        title={newMessages ? "New messages - jump to latest" : "Latest messages"}
        aria-label={newMessages ? `Jump to new ${label} messages` : "Latest messages"}
        onClick={showLatest}><ArrowDown size={14} aria-hidden="true" /></button>}
      {newMessages && !raw && <span role="status" className="sr-only">New messages in {label}.</span>}
      {downloadHref && <a className="work-toolbar-action work-toolbar-control size-8" href={downloadHref}
        title="Download full session history" aria-label="Download full session history"><Download size={14} aria-hidden="true" /></a>}
    </div>}
  </header>;
}

export function PairedSessionTabs({
  view,
  setView,
  locked,
  slots = DEFAULT_PAIRED_SLOTS,
  idPrefix,
  onSelect,
  inToolbar = false,
}: {
  view: PairedSessionView;
  setView: (view: PairedSessionView) => void;
  locked: boolean;
  slots?: readonly SessionSlotDescriptor[];
  idPrefix: string;
  onSelect?: (view: PairedSessionView) => void;
  inToolbar?: boolean;
}) {
  const isLegacy = isLegacyPairDescriptors(slots);
  const views: PairedSessionView[] = ["both", ...slots.map((slot) => slot.slotKey)];

  function handleSelect(next: PairedSessionView) {
    if (locked && next !== view) return;
    onSelect?.(next);
    if (!locked) setView(next);
  }

  const tablist = (
    <div role="tablist" aria-label="Session focus" className={`work-paired-tabs${inToolbar ? " work-paired-tabs-toolbar" : ""}`}
      onKeyDown={(event) => {
        if (locked || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const index = views.indexOf(view);
        const next = views[event.key === "Home" ? 0 : event.key === "End" ? views.length - 1
          : (index + (event.key === "ArrowLeft" ? -1 : 1) + views.length) % views.length];
        handleSelect(next);
        document.getElementById(`${idPrefix}-${next}`)?.focus();
      }}>
      {views.map((value) => {
        const slot = value === "both" ? null : slots.find((item) => item.slotKey === value);
        return <button key={value} id={`${idPrefix}-${value}`} type="button" role="tab"
          aria-selected={value === view} aria-controls={`${idPrefix}-panel`} tabIndex={value === view ? 0 : -1}
          disabled={locked && value !== view} onClick={() => handleSelect(value)}
          data-engine={slot?.engine}
          className="work-paired-tab">
          {value === "both" && <Columns2 size={inToolbar ? 13 : 15} aria-hidden="true" />}
          {value === "both" ? (isLegacy ? "Both" : `All (${slots.length})`) : (
            <>
              {slot && <span className="work-paired-tab-dot" data-engine={slot.engine} aria-hidden="true" />}
              <span>{slot?.label ?? value}</span>
              {slot?.model && <span className="work-paired-tab-model">{slot.model}</span>}
            </>
          )}
        </button>;
      })}
    </div>
  );

  if (!inToolbar) return tablist;

  return (
    <div className="work-paired-toolbar-nav">
      {tablist}
      {locked && (
        <span role="status" className="work-paired-toolbar-lock" title="Target locked for this draft">
          <AlertCircle size={13} aria-hidden="true" />
          <span className="sr-only xl:not-sr-only">Target locked</span>
        </span>
      )}
    </div>
  );
}

export default function PairedSessionPanels({
  view,
  setView,
  locked,
  slots = DEFAULT_PAIRED_SLOTS,
  idPrefix,
  hideNavigation = false,
  renderLane,
}: {
  view: PairedSessionView;
  setView: (view: PairedSessionView) => void;
  locked: boolean;
  slots?: readonly SessionSlotDescriptor[];
  idPrefix?: string;
  hideNavigation?: boolean;
  renderLane: (slotKey: string, visible: boolean) => ReactNode;
}) {
  const generatedPrefix = useId();
  const prefix = idPrefix ?? generatedPrefix;
  const { min, max, initial } = pairedSessionSplitLimits;
  const [split, setSplit] = useState<number>(initial);
  const editedSplit = useRef(false);
  const [laneWidths, setLaneWidths] = useState<Record<string, number>>({});
  const editedLaneWidths = useRef(false);
  const grid = useRef<HTMLDivElement>(null);
  const laneRefs = useRef<Map<string, HTMLDivElement | null>>(new Map());
  const isTwoLanes = slots.length === 2;
  const focusedSlot = view === "both" ? null : slots.find((slot) => slot.slotKey === view) ?? null;
  const hasCustomLaneWidths = !isTwoLanes && slots.some((slot) => typeof laneWidths[slot.slotKey] === "number");

  useEffect(() => {
    if (grid.current) applyPairedSessionSplit(grid.current.style, null);
  }, [view]);

  useEffect(() => {
    if (!isTwoLanes) return;
    const timer = setTimeout(() => {
      if (editedSplit.current) return;
      try {
        const saved = readPairedSessionSplit(window.localStorage.getItem(PAIRED_SESSION_SPLIT_KEY));
        applyPairedSessionSplit(document.documentElement.style, saved);
        setSplit(saved);
      } catch (error) {
        console.warn("[Work Board] Could not restore the paired Session split.", error);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [isTwoLanes]);

  useEffect(() => {
    if (isTwoLanes) return;
    const timer = setTimeout(() => {
      if (editedLaneWidths.current) return;
      try {
        const saved = readMultiSessionLaneWidths(window.localStorage.getItem(MULTI_SESSION_LANE_WIDTHS_KEY));
        setLaneWidths(saved);
      } catch (error) {
        console.warn("[Work Board] Could not restore multi-session lane widths.", error);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [isTwoLanes]);

  function previewSplit(value: number | null) {
    if (grid.current) applyPairedSessionSplit(grid.current.style, value);
  }

  function commitSplit(value: number) {
    editedSplit.current = true;
    applyPairedSessionSplit(document.documentElement.style, value);
    previewSplit(null);
    setSplit(value);
    try { window.localStorage.setItem(PAIRED_SESSION_SPLIT_KEY, JSON.stringify(value)); }
    catch (error) { console.warn("[Work Board] Could not save the paired Session split.", error); }
  }

  function applyLanePreviewDom(slotKey: string, width: number | null) {
    const el = laneRefs.current.get(slotKey);
    if (!el) return;
    const effective = width ?? laneWidths[slotKey] ?? null;
    if (effective !== null) {
      el.style.setProperty("--work-lane-width", `${effective}px`);
      el.dataset.customWidth = "true";
    } else {
      el.style.removeProperty("--work-lane-width");
      delete el.dataset.customWidth;
    }
  }

  function commitLaneWidth(slotKey: string, value: number | null) {
    editedLaneWidths.current = true;
    setLaneWidths((prev) => {
      const next = { ...prev };
      if (value === null) {
        delete next[slotKey];
      } else {
        next[slotKey] = clampMultiSessionLaneWidth(value);
      }
      try {
        if (Object.keys(next).length === 0) {
          window.localStorage.removeItem(MULTI_SESSION_LANE_WIDTHS_KEY);
        } else {
          window.localStorage.setItem(MULTI_SESSION_LANE_WIDTHS_KEY, JSON.stringify(next));
        }
      } catch (error) {
        console.warn("[Work Board] Could not save multi-session lane widths.", error);
      }
      return next;
    });
    const el = laneRefs.current.get(slotKey);
    if (el) {
      if (value === null) {
        el.style.removeProperty("--work-lane-width");
        delete el.dataset.customWidth;
      } else {
        el.style.setProperty("--work-lane-width", `${clampMultiSessionLaneWidth(value)}px`);
        el.dataset.customWidth = "true";
      }
    }
  }

  function resetAllLaneWidths() {
    editedLaneWidths.current = true;
    setLaneWidths({});
    for (const slot of slots) {
      const el = laneRefs.current.get(slot.slotKey);
      if (el) {
        el.style.removeProperty("--work-lane-width");
        delete el.dataset.customWidth;
      }
    }
    try { window.localStorage.removeItem(MULTI_SESSION_LANE_WIDTHS_KEY); }
    catch (error) { console.warn("[Work Board] Could not clear multi-session lane widths.", error); }
  }

  function switchView(next: PairedSessionView) {
    if (locked || next === view) return;
    previewSplit(null);
    setView(next);
  }

  function jumpToSlot(slotKey: string) {
    const scrollport = grid.current;
    const target = laneRefs.current.get(slotKey);
    if (view !== "both" || !scrollport || !target) return;
    const top = scrollport.scrollTop + target.getBoundingClientRect().top - scrollport.getBoundingClientRect().top;
    const left = scrollport.scrollLeft + target.getBoundingClientRect().left - scrollport.getBoundingClientRect().left;
    target.focus({ preventScroll: true });
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    scrollport.scrollTo({ top, left, behavior });
    scrollport.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
  }

  return <div className="work-paired-sessions">
    {!hideNavigation && <div className="work-paired-navigation">
      <PairedSessionTabs
        view={view}
        setView={switchView}
        locked={locked}
        slots={slots}
        idPrefix={prefix}
      />
      <div className="work-paired-view-meta">
        <p className={`work-paired-view-hint${!locked && view === "both" ? " work-paired-resize-hint" : ""}`}>
          {locked ? <><AlertCircle size={13} aria-hidden="true" /> Target locked for this draft</>
            : view === "both"
              ? isTwoLanes ? "Drag the divider to resize" : `Drag dividers to resize · ${slots.length} Sessions`
              : `Focused on ${focusedSlot?.label ?? view}`}
        </p>
        {!locked && view === "both" && hasCustomLaneWidths && (
          <button
            type="button"
            onClick={resetAllLaneWidths}
            className="work-toolbar-action work-paired-reset-widths"
            title="Reset all Session column widths to default"
          >
            <RotateCcw size={12} aria-hidden="true" />
            Reset widths
          </button>
        )}
      </div>
    </div>}
    {view === "both" && <div className={`work-paired-jumps${!isTwoLanes ? " work-paired-jumps-always" : ""}`} role="group" aria-label="Jump to a conversation without changing Follow Up destinations">
      <span aria-hidden="true">Jump to</span>
      {slots.map((slot) => <button key={slot.slotKey} type="button" className="work-toolbar-action"
        aria-label={`Jump to ${slot.label}`} aria-controls={`${prefix}-lane-${slot.slotKey}`} onClick={() => jumpToSlot(slot.slotKey)}>
        {slot.label}
      </button>)}
      {hideNavigation && !locked && hasCustomLaneWidths && (
        <button
          type="button"
          onClick={resetAllLaneWidths}
          className="work-toolbar-action work-paired-reset-widths ml-auto"
          title="Reset all Session column widths to default"
        >
          <RotateCcw size={12} aria-hidden="true" />
          Reset widths
        </button>
      )}
    </div>}
    <div ref={grid} id={`${prefix}-panel`} role="tabpanel" aria-labelledby={`${prefix}-${view}`}
      className="work-paired-grid" data-paired-view={view} data-multi-lanes={!isTwoLanes ? "true" : undefined}>
      {slots.map((slot, index) => {
        const customWidth = !isTwoLanes ? laneWidths[slot.slotKey] : undefined;
        return <Fragment key={slot.slotKey}>
          <div
            ref={(el) => { laneRefs.current.set(slot.slotKey, el); }}
            id={`${prefix}-lane-${slot.slotKey}`}
            className="work-paired-lane"
            data-lane={slot.engine}
            data-slot-key={slot.slotKey}
            data-custom-width={typeof customWidth === "number" ? "true" : undefined}
            style={typeof customWidth === "number" ? ({ "--work-lane-width": `${customWidth}px` } as CSSProperties) : undefined}
            role="region"
            aria-label={`${slot.label} session`}
            hidden={view !== "both" && view !== slot.slotKey}
            tabIndex={-1}
          >
            {renderLane(slot.slotKey, view === "both" || view === slot.slotKey)}
          </div>
          {view === "both" && isTwoLanes && index === 0 && <PaneResizeHandle className="work-pane-divider work-paired-divider"
            label="Resize paired Sessions" controls={`${prefix}-lane-${slot.slotKey}`} title="Drag to resize. Double-click or press Enter to reset both widths."
            min={min} max={max} value={split} resetValue={initial}
            formatValue={(value) => `${slots[0].label} ${value}%, ${slots[1].label} ${100 - value}%`}
            measure={(handle) => {
              const handleWidth = handle.getBoundingClientRect().width;
              const leading = laneRefs.current.get(slots[0].slotKey)?.getBoundingClientRect().width;
              const available = (grid.current?.getBoundingClientRect().width ?? 0) - handleWidth;
              if (!handleWidth || !leading || available <= 0) return null;
              const current = measuredPairedSessionSplit(leading, available);
              return { value: current, move: (delta) => movedPairedSessionSplit(current, delta, available) };
            }}
            keyboard={keyboardPairedSessionSplit} preview={previewSplit} commit={commitSplit}>
            <GripVertical size={14} aria-hidden="true" />
          </PaneResizeHandle>}
          {view === "both" && !isTwoLanes && <PaneResizeHandle
            className="work-pane-divider work-paired-divider work-multi-lane-divider"
            label={`Resize ${slot.label} width`}
            controls={`${prefix}-lane-${slot.slotKey}`}
            title={`Drag to resize ${slot.label}. Double-click or press Enter to reset width.`}
            min={multiSessionLaneWidthLimits.min}
            max={multiSessionLaneWidthLimits.max}
            value={customWidth ?? multiSessionLaneWidthLimits.initial}
            resetValue={multiSessionLaneWidthLimits.initial}
            formatValue={(value) => `${slot.label} ${value}px`}
            measure={() => {
              const width = laneRefs.current.get(slot.slotKey)?.getBoundingClientRect().width;
              if (!width) return null;
              const current = clampMultiSessionLaneWidth(width);
              return { value: current, move: (delta) => movedMultiSessionLaneWidth(current, delta) };
            }}
            keyboard={keyboardMultiSessionLaneWidth}
            preview={(value) => applyLanePreviewDom(slot.slotKey, value)}
            commit={(value) => commitLaneWidth(slot.slotKey, value)}
            onReset={() => commitLaneWidth(slot.slotKey, null)}
          >
            <GripVertical size={14} aria-hidden="true" />
          </PaneResizeHandle>}
        </Fragment>;
      })}
    </div>
  </div>;
}
