"use client";

import Link from "next/link";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowDown, Bot, Check, ChevronDown, Download, ListPlus, LoaderCircle, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Radio, Send, TerminalSquare, User, Wrench } from "lucide-react";
import {
  applyWorkPaneCollapsed, defaultWorkPaneCollapsed, readWorkPaneCollapsed, WORK_PANE_COLLAPSED_KEY,
  type WorkPane, type WorkPaneCollapsed,
} from "@/lib/work-pane-layout";
import MarkdownResult from "@/components/MarkdownResult";
import CopyableCodeBlock from "@/components/CopyableCodeBlock";
import { FollowUpComposerContext } from "@/components/FollowUpComposerContext";
import { WorkFileNavigationContext, useWorkFileLocations } from "@/components/WorkFileNavigationContext";
import { insertPromptName, restorePromptSelection, type PromptSelection } from "@/lib/prompt-insertion";
import LiveRunLog from "@/components/LiveRunLog";
import SessionUsagePanel from "@/components/SessionUsagePanel";
import WorkWorkspace from "@/components/WorkWorkspace";
import ManagedRuntimePanel from "@/components/ManagedRuntimePanel";
import CaseIqStartupStatus from "@/components/CaseIqStartupStatus";
import {
  CaseIqAuthenticationPanel,
  CaseIqSignInCallout,
  isCaseIqAuthBannerNeeded,
  isCaseIqSignInCalloutVisible,
  useCaseIqAuthentication,
} from "@/components/CaseIqAuthenticationPanel";
import {
  CaseIqToolPermissionsPanel,
  isCaseIqToolPermissionsBannerNeeded,
  useCaseIqToolPermissions,
} from "@/components/CaseIqToolPermissionsPanel";
import { isCaseIqAuthenticationCommand } from "@/lib/caseiq-options";
import { AttachmentDraft, MessageAttachments, useMessageAttachments } from "@/components/WorkMessageAttachments";
import ComposerSavedPrompts from "@/components/ComposerSavedPrompts";
import { useCopilotModelCatalog } from "@/components/CopilotModelOptions";
import SessionExecutionControls from "@/components/SessionExecutionControls";
import {
  diffSessionExecutionOverrides,
  normalizeSessionExecutionSettings,
  type SessionExecutionOverrides,
  type SessionExecutionSettings,
} from "@/lib/session-execution-settings";
import { resolveSavedPromptDraft, type SavedPromptApplyMode } from "@/lib/prompt-templates";
import type { WorkAttachment } from "@/lib/work-attachment-types";
import { conversationTimeline, conversationTimelineRows, conversationToolActivityAt, isAuxiliaryEvent, isConversationMessage, withPendingFollowUp, type ConversationActivitySummary, type ConversationTimelineItem } from "@/lib/conversation-activity";
import type { ConversationEvent, SessionConversationData } from "@/lib/session-conversation";
import { ConversationPinsContext, ConversationPinsPanel, ConversationPinsProvider } from "@/components/ConversationPins";
import ConversationMarkdown, { ConversationLink } from "@/components/ConversationMarkdown";
import { transformConversationImageSrc, transformConversationLinkHref } from "@/lib/conversation-links";
import AssistantReplyCopyActions from "@/components/AssistantReplyCopyActions";
import type { ConversationPin } from "@/lib/conversation-pin-types";
import PairedSessionPanels, {
  PairedFollowUpReceipt, PairedFollowUpTargets, PairedLaneToolbar, PairedSessionTabs, pairedViewSlots, readPairedSessionView, useRememberedPairedSessionView,
  type PairedLaneControl, type PairedResultFilesAction, type PairedSessionView,
  type PairedTerminalResumeAction, type SessionSlotDescriptor,
} from "@/components/PairedSessionPanels";
import { pairedLaneInfo, readPairedFollowUpReceipt, type PairedWorkFollowUp, type PairedWorkLane, type PairedWorkReceipt } from "@/lib/work-session-pair";

export type MultiSessionLaneDisplay = {
  slotKey: string;
  label: string;
  engine: PairedWorkLane;
  model?: string | null;
  fallbackModel?: string | null;
  contextTier?: string | null;
  reasoningEffort?: string | null;
  agent?: string | null;
  sessionId: string;
  runId: string | null;
  isLive: boolean;
  awaitingRunStart: boolean;
  historySync?: boolean;
  initialLog: string;
  outputFormat: "text" | "json";
  terminalResume?: { canOpenLocal: boolean; state: "ready" | "active" | "unavailable" };
  notices?: ReactNode;
  runActions?: ReactNode;
  runError?: ReactNode;
};

type LaneDisplay = Omit<MultiSessionLaneDisplay, "slotKey" | "label" | "engine">;
type PairedAttempt = Omit<PairedWorkFollowUp, "attachmentIds"> & { attachmentIds?: string[]; draftFileIds: string };

function eventTime(value: string | null, timeOnly = false): string {
  if (!value || Number.isNaN(Date.parse(value))) return "";
  const date = new Date(value);
  return timeOnly ? date.toLocaleTimeString() : date.toLocaleString();
}

export function ConversationMessage({ event, relatedEvents = [event], workId, sessionId, lane, slotKey, pendingRun }: {
  event: ConversationEvent; relatedEvents?: ConversationEvent[]; workId?: string;
  sessionId?: string | null; lane?: PairedWorkLane; slotKey?: string;
  pendingRun?: { id: string; status: string };
}) {
  const [expanded, setExpanded] = useState(false);
  const articleRef = useRef<HTMLElement>(null);
  const pinContext = useContext(ConversationPinsContext);
  const pinnedOpen = relatedEvents.some((record) => record.id === pinContext?.activePin?.eventId);
  const auxiliary = isAuxiliaryEvent(event);
  if (auxiliary) {
    const latest = relatedEvents[relatedEvents.length - 1];
    return (
      <details open={pinnedOpen || undefined} className="work-conversation-activity group min-w-0 border-l border-neutral-800 pl-2 text-xs" onToggle={(change) => setExpanded(change.currentTarget.open)}>
        <summary className={`flex min-h-7 cursor-pointer list-none items-center gap-1.5 rounded-sm py-0.5 [&::-webkit-details-marker]:hidden ${latest.status === "failed" ? "text-red-400" : "text-neutral-400"}`}>
          {event.role === "tool" ? <Wrench size={13} className="shrink-0" aria-hidden="true" /> : <TerminalSquare size={13} className="shrink-0" aria-hidden="true" />}
          <span className="min-w-0 truncate" title={event.title}>{event.title}</span>
          {latest.status === "running" && <span className="text-[10px]">Started</span>}
          {latest.status === "failed" && <span className="text-[10px] font-semibold">Failed</span>}
          {latest.status === "success" && <Check size={12} className="shrink-0 text-emerald-400" aria-hidden="true" />}
          <time className="ml-auto shrink-0 text-[10px]" dateTime={latest.timestamp ?? undefined} title={eventTime(latest.timestamp)} aria-label={eventTime(latest.timestamp)}>{eventTime(latest.timestamp, true)}</time>
          <ChevronDown size={12} className="shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        </summary>
        {(expanded || pinnedOpen) && <div className="space-y-2 pb-2 pt-1">{relatedEvents.map((record) => <div key={record.id} className="space-y-1">
          {record.text && (record.role === "assistant" ? <ConversationMarkdown event={record} compact workId={workId} sessionId={sessionId} lane={lane} slotKey={slotKey} />
            : <CopyableCodeBlock className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-neutral-950/50 p-3 font-mono text-[11px] leading-5 text-neutral-300"><code>{record.text}</code></CopyableCodeBlock>)}
          <p className="break-all font-mono text-[10px] text-neutral-400">{record.type}{record.toolCallId ? ` / ${record.toolCallId}` : ""}{record.agentId ? ` / ${record.agentId}` : ""} · {eventTime(record.timestamp)}</p>
        </div>)}</div>}
      </details>
    );
  }
  if (!event.text.trim() && !event.attachments?.length) return null;
  return (
    <article ref={articleRef} className={`min-w-0 space-y-1 py-1.5 ${event.role === "user" ? "ml-auto w-fit max-w-[95%] rounded-md bg-neutral-800/45 px-3" : "pr-2"}`} aria-label={`${event.title} message`}>
      <div className="flex items-center gap-2 text-xs text-neutral-500">
        {event.role === "user" ? <User size={14} aria-hidden="true" /> : <Bot size={14} className="text-emerald-400" aria-hidden="true" />}
        <span className="font-semibold text-neutral-300">{event.title}</span>
        <time className="ml-auto text-[10px] text-neutral-600" dateTime={event.timestamp ?? undefined}>{eventTime(event.timestamp)}</time>
        {pendingRun && <Link href={`/runs/${pendingRun.id}`} className="font-mono text-[10px]">{pendingRun.status} / {pendingRun.id.slice(0, 8)}</Link>}
      </div>
      {event.role === "assistant" ? (
        <ConversationMarkdown event={event} workId={workId} sessionId={sessionId} lane={lane} slotKey={slotKey} />
      ) : (
        <MarkdownResult
          content={event.text}
          copyCodeBlocks
          urlTransform={(value, key) =>
            key === "src"
              ? transformConversationImageSrc(value, { workId, sessionId, lane, slotKey })
              : transformConversationLinkHref(value, { workId, sessionId, lane, slotKey })
          }
          components={{
            a: ({ href, children }) => <ConversationLink href={href}>{children}</ConversationLink>,
          }}
        />
      )}
      {workId && event.attachments?.length ? <MessageAttachments workId={workId} files={event.attachments} /> : null}
      {event.role === "assistant" && event.text.trim() ? (
        <AssistantReplyCopyActions markdown={event.text} containerRef={articleRef} />
      ) : null}
    </article>
  );
}

function ConversationActivityGroup({ activity, workId, sessionId, lane, slotKey }: {
  activity: ConversationActivitySummary;
  workId?: string;
  sessionId?: string | null;
  lane?: PairedWorkLane;
  slotKey?: string;
}) {
  const { records, toolCount, eventCount, failures, status, timestamp } = activity;
  const active = status === "Running";
  const [manual, setManual] = useState<{ active: boolean; open: boolean } | null>(null);
  const pinContext = useContext(ConversationPinsContext);
  const pinnedEventId = pinContext?.activePin?.eventId;
  const pinnedOpen = Boolean(pinnedEventId) && records.some((record) => record.events.some((event) => event.id === pinnedEventId));
  const open = pinnedOpen || (manual?.active === active ? manual.open : active);
  return (
    <details className="work-activity-group min-w-0 text-xs" open={open} onToggle={(change) => {
      if (change.currentTarget.open !== open) setManual({ active, open: change.currentTarget.open });
    }}>
      <summary className="flex min-h-7 cursor-pointer list-none items-center gap-1.5 rounded-md px-2 py-0.5 text-neutral-400 hover:bg-neutral-800/50 [&::-webkit-details-marker]:hidden">
        {active ? <LoaderCircle size={13} className="shrink-0 animate-spin" aria-hidden="true" /> : <Wrench size={13} className="shrink-0" aria-hidden="true" />}
        <span className="font-medium">{toolCount ? "Tools & run details" : "Run details"}</span>
        <span className="min-w-0 truncate">
          {toolCount ? `${toolCount} tool${toolCount === 1 ? "" : "s"} · ` : ""}{eventCount} events ·{" "}
          {status === "Failed"
            ? <span className="text-red-400">{status}{failures ? ` · ${failures} failed` : ""}</span>
            : <>{status}{failures ? <span className="text-red-400">{` · ${failures} failed`}</span> : null}</>}
        </span>
        <time className="ml-auto shrink-0 text-[10px]" dateTime={timestamp ?? undefined} title={eventTime(timestamp)} aria-label={eventTime(timestamp)}>{eventTime(timestamp, true)}</time>
        <ChevronDown size={12} className={`shrink-0 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
      </summary>
      <div className="work-activity-records py-1 pl-2">
        {records.map((record) => <ConversationMessage key={record.id} event={record.events[0]} relatedEvents={record.events} workId={workId} sessionId={sessionId} lane={lane} slotKey={slotKey} />)}
      </div>
    </details>
  );
}

export function conversationControlCapabilities(
  data: Pick<SessionConversationData, "anchorRunId" | "steeringRunId" | "canSteer" | "canFollowUp" | "canQueue"> | null,
  runtimeEngine: "CLI" | "SDK" | "CASEIQ" | null,
  runId: string | null,
  isLive: boolean,
) {
  const current = data !== null && data.anchorRunId === runId;
  return {
    canSteer: Boolean(current && runtimeEngine === "SDK" && isLive && data?.steeringRunId === runId && data.canSteer),
    canFollowUp: Boolean(current && data?.canFollowUp),
    canQueue: Boolean(current && isLive && data?.canQueue),
  };
}

export const COMPOSER_MIN_HEIGHT_PX = 56;
export const COMPOSER_MAX_HEIGHT_FALLBACK_PX = 240;

export function autoResizeComposerTextarea(
  element: Pick<
    HTMLTextAreaElement,
    "style" | "scrollHeight" | "scrollTop" | "clientHeight" | "clientWidth" | "value" | "selectionStart" | "selectionEnd"
  > | null,
  options: {
    getComputedStyle?: (
      el: HTMLElement,
    ) => Pick<CSSStyleDeclaration, "borderTopWidth" | "borderBottomWidth" | "minHeight" | "maxHeight">;
    scrollToEndIfCaretAtEnd?: boolean;
    isFocused?: boolean;
  } = {},
): void {
  if (!element || element.clientWidth === 0) return;

  const previousScrollTop = element.scrollTop;
  const previousOverflow = element.style.overflowY === "auto";
  const wasNearBottom = previousScrollTop + element.clientHeight >= element.scrollHeight - 24;

  const resolveStyle =
    options.getComputedStyle ??
    (typeof window !== "undefined" ? (el: HTMLElement) => window.getComputedStyle(el) : null);
  const computed = resolveStyle ? resolveStyle(element as unknown as HTMLElement) : null;
  const borderY =
    (Number.parseFloat(computed?.borderTopWidth ?? "0") || 0) +
    (Number.parseFloat(computed?.borderBottomWidth ?? "0") || 0);
  const minHeight = Number.parseFloat(computed?.minHeight ?? "") || COMPOSER_MIN_HEIGHT_PX;
  const cssMaxHeight = Number.parseFloat(computed?.maxHeight ?? "");
  const maxHeight =
    Number.isFinite(cssMaxHeight) && cssMaxHeight > minHeight
      ? cssMaxHeight
      : COMPOSER_MAX_HEIGHT_FALLBACK_PX;

  element.style.height = "auto";
  const contentHeight = element.scrollHeight + borderY;
  const nextHeight = Math.min(Math.max(contentHeight, minHeight), maxHeight);
  const overflows = contentHeight > maxHeight + 1;

  element.style.height = `${nextHeight}px`;
  element.style.overflowY = overflows ? "auto" : "hidden";

  if (!overflows) {
    element.scrollTop = 0;
    return;
  }

  const isFocused =
    options.isFocused ??
    (typeof document !== "undefined" && document.activeElement === (element as unknown as Element));
  const caretAtEnd =
    element.selectionStart === element.value.length &&
    element.selectionEnd === element.value.length;

  if (options.scrollToEndIfCaretAtEnd && isFocused && caretAtEnd && (!previousOverflow || wasNearBottom)) {
    element.scrollTop = element.scrollHeight;
  } else {
    element.scrollTop = previousScrollTop;
  }
}

export function handleConversationComposerKeyDown(
  event: {
    key: string;
    shiftKey: boolean;
    repeat: boolean;
    nativeEvent: Pick<KeyboardEvent, "isComposing" | "keyCode">;
    preventDefault(): void;
  },
  submit: () => void,
) {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
  event.preventDefault();
  if (!event.repeat) submit();
}

export function handleConversationHistoryWheel(
  event: {
    deltaY: number;
    ctrlKey: boolean;
    currentTarget: EventTarget & Pick<HTMLDivElement, "scrollTop">;
    nativeEvent: Pick<WheelEvent, "composedPath">;
  },
  loadEarlier: () => void,
) {
  if (event.ctrlKey || event.deltaY >= 0 || event.currentTarget.scrollTop > 0) return;
  for (const target of event.nativeEvent.composedPath()) {
    if (target === event.currentTarget) break;
    if (target instanceof HTMLElement && target.scrollTop > 0 && target.scrollHeight > target.clientHeight) return;
  }
  loadEarlier();
}

export interface ConversationScrollMetrics {
  top: number;
  height: number;
  clientHeight: number;
}

function currentScrollMetrics(
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">,
): ConversationScrollMetrics {
  const maxTop = Math.max(0, element.scrollHeight - element.clientHeight);
  return {
    top: element.clientHeight > 0 ? Math.min(element.scrollTop, maxTop) : element.scrollTop,
    height: element.scrollHeight,
    clientHeight: element.clientHeight,
  };
}

export function updateConversationNearBottom(options: {
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;
  previousMetrics: ConversationScrollMetrics | null;
  nearBottom: boolean;
  pendingFollowScroll: boolean;
  pinned: boolean;
  threshold: number;
}): { nearBottom: boolean; metrics: ConversationScrollMetrics } {
  const { element, previousMetrics, nearBottom, pendingFollowScroll, pinned, threshold } = options;
  const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
  const previousTop = previousMetrics?.top ?? element.scrollTop;
  const scrolledUp = element.scrollTop < previousTop - 1;
  const nextNearBottom = pinned
    ? false
    : pendingFollowScroll
      ? true
      : distanceFromBottom < threshold
        ? true
        : scrolledUp || !nearBottom
          ? false
          : true;
  return {
    nearBottom: nextNearBottom,
    metrics: currentScrollMetrics(element),
  };
}

export function syncConversationScrollPosition(options: {
  element: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;
  earlierScroll: { top: number; height: number } | null;
  nearBottom: boolean;
  pendingFollowScroll: boolean;
  pinned: boolean;
}): {
  earlierScroll: null;
  nearBottom: boolean;
  pendingFollowScroll: boolean;
  metrics: ConversationScrollMetrics;
} {
  const { element, earlierScroll, nearBottom, pendingFollowScroll, pinned } = options;
  let nextNearBottom = nearBottom;
  let nextPendingFollowScroll = pendingFollowScroll;
  if (earlierScroll) {
    element.scrollTop = earlierScroll.top + element.scrollHeight - earlierScroll.height;
  } else if ((pendingFollowScroll || nearBottom) && !pinned) {
    if (element.clientHeight > 0) nextPendingFollowScroll = false;
    nextNearBottom = true;
    element.scrollTop = element.scrollHeight;
  }
  return {
    earlierScroll: null,
    nearBottom: nextNearBottom,
    pendingFollowScroll: nextPendingFollowScroll,
    metrics: currentScrollMetrics(element),
  };
}

export async function readEarlierConversationPages<Page extends Pick<SessionConversationData, "events" | "previousCursor">>(
  before: string,
  readPage: (before: string) => Promise<Page>,
  onPage: (page: Page) => void,
  options: { knownIds?: Iterable<string>; signal: AbortSignal },
): Promise<void> {
  const known = new Set(options.knownIds);
  const visited = new Set<string>();
  let cursor: string | null = before;
  while (cursor) {
    options.signal.throwIfAborted();
    if (visited.has(cursor)) throw new Error("Earlier history did not advance. Refresh the conversation.");
    visited.add(cursor);
    const page = await readPage(cursor);
    options.signal.throwIfAborted();
    const foundMessage = page.events.some((event) => !known.has(event.id) && isConversationMessage(event));
    page.events.forEach((event) => known.add(event.id));
    onPage(page);
    if (page.previousCursor && visited.has(page.previousCursor)) {
      throw new Error("Earlier history did not advance. Refresh the conversation.");
    }
    if (foundMessage) return;
    cursor = page.previousCursor;
  }
}

export function ConversationTimelineEntries({ timeline, workId, sessionId, lane, slotKey, isLive, pendingRun, startup }: {
  timeline: ConversationTimelineItem[]; workId: string;
  sessionId?: string | null; lane?: PairedWorkLane; slotKey?: string;
  isLive: boolean;
  pendingRun?: { id: string; status: string }; startup?: ReactNode;
}) {
  return <>
    {conversationTimelineRows(timeline, isLive).map((item) => item.kind === "activity"
      ? <ConversationActivityGroup key={item.id} activity={item} workId={workId} sessionId={sessionId} lane={lane} slotKey={slotKey} />
      : <ConversationMessage key={item.event.id} event={item.event} workId={workId} sessionId={sessionId} lane={lane} slotKey={slotKey}
        pendingRun={item.event.type === "work.follow_up" && item.event.id === `follow-up:${pendingRun?.id}`
          ? pendingRun : undefined} />)}
    {startup}
  </>;
}

export default function SessionConversation({ workId, runId, runtimeEngine, defaultEngine, initialSessionSettings, initialLog, initialData, isLive, awaitingRunStart = false, historySync, outputFormat, runActions, workHeader, workActions, notices, runError, panels = [], fileBrowser,
  paired, lane, visible = true, onLaneControl, onLaneSettingsBaseline, onOpenConfiguration, resultFiles }: {
  workId: string;
  runId: string | null;
  runtimeEngine: "CLI" | "SDK" | "CASEIQ" | null;
  defaultEngine?: "CLI" | "SDK" | "CASEIQ";
  initialSessionSettings?: SessionExecutionSettings;
  initialLog: string;
  initialData?: SessionConversationData | null;
  isLive: boolean;
  awaitingRunStart?: boolean;
  historySync: boolean;
  outputFormat: "text" | "json";
  runActions?: ReactNode;
  workHeader?: ReactNode;
  workActions?: ReactNode;
  notices?: ReactNode;
  runError?: ReactNode;
  panels?: { id: string; label: string; content: ReactNode }[];
  fileBrowser?: ReactNode;
  paired?: {
    lanes?: Record<PairedWorkLane, LaneDisplay>;
    slots?: readonly MultiSessionLaneDisplay[];
    sendBlockedReason: string | null;
  };
  lane?: {
    kind: PairedWorkLane;
    slotKey?: string;
    label?: string;
    model?: string | null;
    reasoningEffort?: string | null;
    settingsControl?: ReactNode;
    sessionId: string;
    terminalResume?: { canOpenLocal: boolean; state: "ready" | "active" | "unavailable" };
  };
  visible?: boolean;
  onLaneControl?(slotKey: string, control: PairedLaneControl): void;
  onLaneSettingsBaseline?(slotKey: string, settings: SessionExecutionSettings): void;
  onOpenConfiguration?(): void;
  resultFiles?: PairedResultFilesAction;
}) {
  const router = useRouter();
  const [data, setData] = useState<SessionConversationData | null>(initialData ?? null);
  const [events, setEvents] = useState<ConversationEvent[]>(() => initialData?.events ?? []);
  const [loading, setLoading] = useState(initialData === undefined);
  const [earlierLoading, setEarlierLoading] = useState(false);
  const [pinWindow, setPinWindow] = useState<SessionConversationData | null>(null);
  const [pinTarget, setPinTarget] = useState<ConversationPin | null>(null);
  const [pinLoading, setPinLoading] = useState(false);
  const pinController = useRef<AbortController | null>(null);
  const earlierController = useRef<AbortController | null>(null);
  const pendingPinJump = useRef<{ pin: ConversationPin; resolve(): void; reject(error: Error): void } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [earlierReadError, setEarlierReadError] = useState<string | null>(null);
  const conversationReadError = readError ?? earlierReadError;
  const [sendError, setSendError] = useState<string | null>(null);
  const [terminalError, setTerminalError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pairedReceipt, setPairedReceipt] = useState<PairedWorkReceipt | null>(null);
  const [newPairedMessages, setNewPairedMessages] = useState(false);
  const [draft, setDraft] = useState("");
  const draftValue = useRef("");
  const draftSelection = useRef<PromptSelection | null>(null);
  const pendingDraftSelection = useRef<PromptSelection | null>(null);
  const [draftInsertionError, setDraftInsertionError] = useState<string | null>(null);
  const [draftComposing, setDraftComposing] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const attachments = useMessageAttachments(workId);
  const [frozenDraft, setFrozenDraft] = useState(false);
  const [submittedView, setSubmittedView] = useState<PairedSessionView>("both");
  const [laneControls, setLaneControls] = useState<Partial<Record<string, PairedLaneControl>>>({});
  const [laneReportedBaselines, setLaneReportedBaselines] = useState<Partial<Record<string, SessionExecutionSettings>>>({});
  const [laneSettingsDrafts, setLaneSettingsDrafts] = useState<Partial<Record<string, SessionExecutionSettings>>>({});
  const [pairedCatalogRequested, setPairedCatalogRequested] = useState(false);
  const pairedModelCatalog = useCopilotModelCatalog(Boolean(paired && pairedCatalogRequested));
  const [sessionSettingsDraft, setSessionSettingsDraft] = useState<SessionExecutionSettings | null>(null);
  const [excludedTargets, setExcludedTargets] = useState<ReadonlySet<string>>(() => new Set());
  const pairedAttempt = useRef<PairedAttempt | null>(null);
  const pairSending = useRef(false);
  const recordLaneControl = useCallback((slotKey: string, control: PairedLaneControl) => {
    setLaneControls((current) => {
      const previous = current[slotKey];
      return previous?.parentRunId === control.parentRunId && previous.blockedReason === control.blockedReason &&
        previous.queued === control.queued ? current : { ...current, [slotKey]: control };
    });
  }, []);
  const recordLaneSettingsBaseline = useCallback((slotKey: string, settings: SessionExecutionSettings) => {
    setLaneReportedBaselines((current) => {
      const previous = current[slotKey];
      if (
        previous &&
        previous.model === settings.model &&
        previous.fallbackModel === settings.fallbackModel &&
        previous.contextTier === settings.contextTier &&
        previous.reasoningEffort === settings.reasoningEffort &&
        previous.agent === settings.agent
      ) {
        return current;
      }
      return { ...current, [slotKey]: settings };
    });
  }, []);
  const pairedSlots = useMemo<MultiSessionLaneDisplay[]>(() => {
    if (!paired) return [];
    if (paired.slots && paired.slots.length > 0) return [...paired.slots];
    if (paired.lanes) {
      return [
        { slotKey: "CLI", label: pairedLaneInfo.CLI.label, engine: "CLI", ...paired.lanes.CLI },
        { slotKey: "CASEIQ", label: pairedLaneInfo.CASEIQ.label, engine: "CASEIQ", ...paired.lanes.CASEIQ },
      ];
    }
    return [];
  }, [paired]);
  const pairedDescriptors = useMemo<SessionSlotDescriptor[]>(
    () =>
      pairedSlots.map(({ slotKey, label, engine, model, reasoningEffort }) => ({
        slotKey,
        label,
        engine,
        model,
        reasoningEffort,
      })),
    [pairedSlots],
  );
  const isLegacyTwoLane = Boolean(
    pairedSlots.length === 2 &&
      pairedSlots[0].slotKey === "CLI" &&
      pairedSlots[0].engine === "CLI" &&
      pairedSlots[1].slotKey === "CASEIQ" &&
      pairedSlots[1].engine === "CASEIQ",
  );
  const effectiveEngine = runtimeEngine ?? defaultEngine ?? "CLI";
  const sessionSettingsBaseline = useMemo(
    () => normalizeSessionExecutionSettings(data?.sessionSettings ?? initialSessionSettings),
    [data?.sessionSettings, initialSessionSettings],
  );
  const effectiveSessionSettings = sessionSettingsDraft ?? sessionSettingsBaseline;
  const pendingExecutionOverrides = useMemo(
    () => diffSessionExecutionOverrides(sessionSettingsBaseline, effectiveSessionSettings, effectiveEngine),
    [sessionSettingsBaseline, effectiveSessionSettings, effectiveEngine],
  );
  const attempt = useRef<{
    requestId: string; text: string; fileIds: string; kind: "steer" | "follow-up" | "queue";
    runId: string; sessionId: string; expectedParentRunId: string | null | undefined;
    executionOverrides?: SessionExecutionOverrides; dispatched: boolean;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [steeringUncertain, setSteeringUncertain] = useState<{
    requestId: string; text: string; runId: string; sessionId: string;
  } | null>(null);
  const [steeringRequestState, setSteeringRequestState] = useState<{
    requestId: string; text: string; runId: string; sessionId: string;
  } | null>(null);
  const steeringRequest = useRef<typeof steeringRequestState>(null);
  const [view, setView] = useState<"conversation" | "raw">("conversation");
  const [navigationHeight, setNavigationHeight] = useState(61);
  const [viewportHeight, setViewportHeight] = useState<number | null>(null);
  const [localPanel, setLocalPanel] = useState("conversation");
  const [wideFiles, setWideFiles] = useState(false);
  const [verticalTabs, setVerticalTabs] = useState(false);
  const [collapsedPanes, setCollapsedPanes] = useState<WorkPaneCollapsed>(defaultWorkPaneCollapsed);
  const editedCollapsedPanes = useRef(false);
  const fileLocations = useWorkFileLocations();
  const filesPanel = useRef<HTMLElement>(null);
  const resultFilesOpener = useRef<HTMLButtonElement | null>(null);
  const pendingWorkspaceFocus = useRef<"files" | "conversation" | null>(null);
  const [workspaceFocusVersion, requestWorkspaceFocus] = useState(0);
  const panelPrefix = useId();
  const hasWorkspace = Boolean(workHeader);
  const searchParams = useSearchParams();
  const requestedPairedView = searchParams.get("sessionView");
  const { rememberedView, restored, rememberView } = useRememberedPairedSessionView(paired ? workId : null);
  const pairedView = sending || frozenDraft
    ? submittedView
    : readPairedSessionView(requestedPairedView ?? rememberedView, pairedDescriptors);
  const setPairedView = (view: PairedSessionView) => {
    if (sending || frozenDraft) return;
    const url = new URL(window.location.href);
    url.searchParams.set("sessionView", view.toLowerCase());
    if (url.href !== window.location.href) window.history.replaceState(null, "", url.href);
    rememberView(view);
  };
  const selectedPanel = hasWorkspace ? searchParams.get("panel") ?? "conversation" : localPanel;
  const setSelectedPanel = useCallback((panel: string, targetSessionId?: string) => {
    if (!hasWorkspace) { setLocalPanel(panel); return; }
    const url = new URL(window.location.href);
    if (panel === "conversation") url.searchParams.delete("panel");
    else url.searchParams.set("panel", panel);
    if (targetSessionId) {
      url.searchParams.set("sessionId", targetSessionId);
      router.replace(`${url.pathname}${url.search}`, { scroll: false });
      return;
    }
    window.history.replaceState(null, "", url.href);
  }, [hasWorkspace, router]);
  const [pending, setPending] = useState<{ runId: string; text: string; afterOffset: number; attachments?: WorkAttachment[] } | null>(null);
  const [scrollRequest, setScrollRequest] = useState(0);
  const container = useRef<HTMLDivElement>(null);
  const startupContainer = useRef<HTMLDivElement>(null);
  const earlierScroll = useRef<{ top: number; height: number } | null>(null);
  const lastScrollMetrics = useRef<ConversationScrollMetrics | null>(null);
  const pendingFollowScroll = useRef(false);
  const queuedByUserRunIds = useRef(new Set<string>());
  const textarea = useRef<HTMLTextAreaElement>(null);
  const submitButton = useRef<HTMLButtonElement>(null);
  const nearBottom = useRef(true);
  const history = useRef(new Map<string, ConversationEvent>());
  const cursor = useRef<string | null>(null);
  const previous = useRef<string | null>(null);
  const session = useRef<string | null>(null);
  const readBusy = useRef(false);
  const promptHash = useRef<string | null>(null);
  const latestRunId = useRef(runId);
  const reload = useRef<() => Promise<void>>(async () => {});
  const { canSteer, canFollowUp, canQueue } = conversationControlCapabilities(data, runtimeEngine, runId, isLive);
  const caseIqAccessEnabled = runtimeEngine === "CASEIQ" && runId !== null && !awaitingRunStart;
  const authentication = useCaseIqAuthentication(workId, runId, caseIqAccessEnabled,
    visible && (lane !== undefined || hasWorkspace && selectedPanel === "conversation"));
  const toolPermissions = useCaseIqToolPermissions(workId, runId, caseIqAccessEnabled);
  const authenticationCommand = runtimeEngine === "CASEIQ" && isCaseIqAuthenticationCommand(draft);
  const canSubmit = !authentication.reserved && (isLive ? canQueue : canFollowUp);
  const laneKind = lane?.kind;
  const laneSlotKey = lane?.slotKey ?? lane?.kind;
  const laneLabel = lane?.label ?? (laneKind ? pairedLaneInfo[laneKind].label : undefined);
  const laneSessionId = lane?.sessionId;
  useEffect(() => {
    if (!laneSlotKey || !onLaneControl) return;
    const queued = Boolean(data?.canQueue && data.queueParentRunId);
    const matches = data && data.sessionId === laneSessionId && data.anchorRunId === runId;
    const parentRunId = data && matches && !conversationReadError && !authentication.reserved
      ? queued ? data.queueParentRunId : data.canFollowUp ? data.continuationParentRunId : null
      : null;
    onLaneControl(laneSlotKey, { parentRunId, queued, blockedReason: parentRunId ? null
      : conversationReadError ?? (authentication.reserved ? "Finish SupportIQ sign-in first."
        : !runId ? "The original Run is unavailable."
          : !matches ? null
            : (isLive ? data.queueBlockedReason : data.blockedReason) ?? "No recorded Session to continue.") });
  }, [laneSlotKey, laneSessionId, onLaneControl, data, runId, conversationReadError, authentication.reserved, isLive]);
  useEffect(() => {
    if (!laneSlotKey || !onLaneSettingsBaseline || !data?.sessionSettings) return;
    if (data.sessionId !== laneSessionId || data.anchorRunId !== runId) return;
    onLaneSettingsBaseline(laneSlotKey, normalizeSessionExecutionSettings(data.sessionSettings));
  }, [laneSlotKey, laneSessionId, runId, onLaneSettingsBaseline, data?.sessionId, data?.anchorRunId, data?.sessionSettings]);
  const visibleSlots = pairedViewSlots(pairedView, pairedDescriptors);
  const selectedTargetKeys = useMemo(() => {
    const allowed = new Set(pairedDescriptors.map((slot) => slot.slotKey));
    const active = new Set<string>();
    for (const slot of pairedDescriptors) {
      if (!excludedTargets.has(slot.slotKey)) active.add(slot.slotKey);
    }
    if (active.size === 0) {
      for (const key of allowed) active.add(key);
    }
    return active;
  }, [pairedDescriptors, excludedTargets]);
  const toggleFollowUpTarget = useCallback((slotKey: string) => {
    if (sending || frozenDraft) return;
    setExcludedTargets((current) => {
      const next = new Set(current);
      if (next.has(slotKey)) {
        next.delete(slotKey);
      } else {
        const remaining = pairedDescriptors.filter((slot) => slot.slotKey !== slotKey && !next.has(slot.slotKey));
        if (remaining.length === 0) return current;
        next.add(slotKey);
      }
      return next;
    });
  }, [pairedDescriptors, sending, frozenDraft]);
  const targetSlots =
    pairedView === "both"
      ? visibleSlots.filter((slot) => selectedTargetKeys.has(slot.slotKey))
      : visibleSlots;
  const pairReady =
    paired &&
    (restored || requestedPairedView !== null) &&
    targetSlots.length > 0 &&
    !paired.sendBlockedReason &&
    targetSlots.every((slot) => laneControls[slot.slotKey]?.parentRunId);
  const pairQueues = targetSlots.some((slot) => laneControls[slot.slotKey]?.queued);
  const pairedAuthenticationDraft = Boolean(paired && isCaseIqAuthenticationCommand(draft));
  const pairTargetLabel =
    targetSlots.length === 1
      ? targetSlots[0].label
      : isLegacyTwoLane && targetSlots.length === 2
        ? "both Sessions"
        : `${targetSlots.length} Sessions`;
  const hasPairedSessions = Boolean(paired);

  const updateDraft = useCallback((value: string) => {
    draftValue.current = value;
    draftSelection.current = null;
    pendingDraftSelection.current = null;
    setDraftInsertionError(null);
    setDraft(value);
  }, []);

  const insertPath = useCallback((path: string) => {
    if (sending || frozenDraft || draftComposing || attempt.current?.dispatched) {
      setDraftInsertionError("This draft is locked. Resolve the current submission before inserting a path.");
      return;
    }
    const value = draftValue.current;
    const selection = draftSelection.current;
    const result = insertPromptName(value, path, selection);
    if (result.ok) {
      updateDraft(result.value);
      draftSelection.current = result.selection;
      pendingDraftSelection.current = result.selection;
    } else {
      setDraftInsertionError(result.error);
      pendingDraftSelection.current = selection ?? { start: value.length, end: value.length };
    }
    setSelectedPanel("conversation");
    setView("conversation");
    setFocusRequest((current) => current + 1);
  }, [sending, frozenDraft, draftComposing, updateDraft, setSelectedPanel, setView]);

  const composerContext = useMemo(() => ({
    workId, disabled: sending || frozenDraft || draftComposing, insertPath,
  }), [workId, sending, frozenDraft, draftComposing, insertPath]);

  function rememberDraftSelection(element: HTMLTextAreaElement) {
    draftSelection.current = { start: element.selectionStart, end: element.selectionEnd };
  }

  useLayoutEffect(() => {
    const selection = pendingDraftSelection.current;
    if (!selection || selectedPanel !== "conversation" || view !== "conversation") return;
    restorePromptSelection(textarea.current, selection);
    draftSelection.current = selection;
    pendingDraftSelection.current = null;
  }, [draft, focusRequest, selectedPanel, view]);

  useLayoutEffect(() => {
    autoResizeComposerTextarea(textarea.current, { scrollToEndIfCaretAtEnd: true });
  }, [draft, selectedPanel, view, pairedView, viewportHeight]);

  useEffect(() => {
    const element = textarea.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let lastWidth = element.clientWidth;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      if (width === 0 || width === lastWidth) return;
      lastWidth = width;
      autoResizeComposerTextarea(element, { scrollToEndIfCaretAtEnd: false });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [lane]);

  useEffect(() => {
    if (!hasWorkspace) return;
    const navigation = document.querySelector("body > nav");
    if (!navigation) return;
    const measure = () => {
      setNavigationHeight(Math.ceil(navigation.getBoundingClientRect().height));
      setViewportHeight(window.visualViewport?.height ?? window.innerHeight);
      setWideFiles(window.matchMedia("(min-width: 1280px)").matches);
      setVerticalTabs(window.matchMedia("(min-width: 1024px)").matches);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(navigation);
    window.addEventListener("resize", measure);
    window.visualViewport?.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
      window.visualViewport?.removeEventListener("resize", measure);
    };
  }, [hasWorkspace]);

  function endpoint(extra?: { cursor?: string; before?: string; download?: string; pin?: string }) {
    const query = new URLSearchParams({ ...(runId ? { runId } : {}), ...extra });
    return `/api/works/${encodeURIComponent(workId)}/conversation?${query}`;
  }

  useEffect(() => {
    if (hasPairedSessions || laneSessionId && !runId) return;
    let stopped = false;
    let activeLoad = false;
    const controller = new AbortController();
    const url = (nextCursor: string | null) => {
      const query = new URLSearchParams({ ...(runId ? { runId } : {}), ...(nextCursor ? { cursor: nextCursor } : {}) });
      return `/api/works/${encodeURIComponent(workId)}/conversation?${query}`;
    };
    async function load(retryReset = true) {
      if (stopped || readBusy.current || document.hidden) return;
      readBusy.current = true;
      activeLoad = true;
      let again = false;
      try {
        const response = await fetch(url(cursor.current), { cache: "no-store", signal: controller.signal });
        const body = await response.json();
        if (stopped) return;
        if (!response.ok) {
          if (retryReset && (body.reset === true || response.status === 400 && cursor.current !== null)) {
            history.current.clear(); cursor.current = null; previous.current = null;
            if (laneSessionId) setNewPairedMessages(false);
            setData(null);
            setPinWindow(null); setPinTarget(null);
            setEarlierReadError(null);
            setNotice("The stored session changed. Its conversation is being reloaded.");
            again = true;
            return;
          }
          throw new Error(typeof body.error === "string" ? body.error : "Unable to load conversation");
        }
        const page = body as SessionConversationData;
        if (laneSessionId && page.sessionId !== laneSessionId) throw new Error("The returned history did not match this Session.");
        if (session.current !== null && session.current !== page.sessionId) {
          history.current.clear(); cursor.current = null; previous.current = null;
          session.current = page.sessionId;
          setData(null);
          setEvents([]);
          setPinWindow(null); setPinTarget(null);
          setEarlierReadError(null);
          setNotice("A different session is now selected. Your draft has been kept.");
          again = true;
          return;
        }
        const firstPage = cursor.current === null;
        session.current = page.sessionId;
        let changed = false;
        let appendedMessage = false;
        for (const event of page.events) {
          if (history.current.has(event.id)) continue;
          history.current.set(event.id, event);
          changed = true;
          if (laneSessionId && !firstPage && isConversationMessage(event)) appendedMessage = true;
        }
        if (appendedMessage && !nearBottom.current) setNewPairedMessages(true);
        if (changed || firstPage) setEvents([...history.current.values()].sort((left, right) => left.offset - right.offset));
        cursor.current = page.nextCursor;
        if (firstPage) previous.current = page.previousCursor;
        setData({ ...page, previousCursor: previous.current, hasEarlier: previous.current !== null });
        setLoading(false);
        setReadError(null);
        if (promptHash.current !== null && promptHash.current !== page.promptHash) {
          window.dispatchEvent(new CustomEvent("workboard:prompt-updated", { detail: { workId } }));
        }
        promptHash.current = page.promptHash;
        const updatedRunId = laneSessionId ? page.displayRunId : page.runs[0]?.id;
        if (updatedRunId && latestRunId.current !== updatedRunId) {
          latestRunId.current = updatedRunId;
          if (updatedRunId !== runId) router.refresh();
        }
        again = page.hasMore;
      } catch (error) {
        if (!stopped && !(error instanceof DOMException && error.name === "AbortError")) {
          setReadError(error instanceof Error ? error.message : "Unable to load conversation");
          setLoading(false);
        }
      } finally {
        if (activeLoad) {
          activeLoad = false;
          readBusy.current = false;
        }
        if (again && !stopped) void load(false);
      }
    }
    reload.current = () => load();
    const refresh = () => { void load(); };
    const refreshPaired = (event: Event) => {
      const detail = (event as CustomEvent<{ workId: string; sessions: string[] }>).detail;
      if (detail?.workId !== workId || !laneSessionId || !detail.sessions.includes(laneSessionId)) return;
      refresh();
    };
    void load();
    const timer = setInterval(refresh, 4000);
    window.addEventListener("focus", refresh);
    if (laneSessionId) window.addEventListener("workboard:paired-follow-up-changed", refreshPaired);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      stopped = true; controller.abort(); clearInterval(timer);
      if (activeLoad) {
        activeLoad = false;
        readBusy.current = false;
      }
      window.removeEventListener("focus", refresh);
      window.removeEventListener("workboard:paired-follow-up-changed", refreshPaired);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [workId, runId, router, hasPairedSessions, laneSessionId]);

  useEffect(() => () => {
    earlierController.current?.abort();
  }, [workId, runId, view, selectedPanel]);

  useEffect(() => () => {
    pinController.current?.abort();
    pendingPinJump.current?.reject(new Error("Pin navigation was cancelled because the selected Run changed."));
    pendingPinJump.current = null;
  }, [workId, runId, setSelectedPanel]);

  useLayoutEffect(() => {
    const jump = pendingPinJump.current;
    const element = container.current;
    if (!jump || !element || view !== "conversation" || selectedPanel !== "conversation") return;
    const target = [...element.querySelectorAll<HTMLElement>("[data-conversation-line]")].find((entry) =>
      entry.dataset.conversationEvent === jump.pin.eventId && Number(entry.dataset.conversationLine) === jump.pin.line);
    pendingPinJump.current = null;
    if (!target) { jump.reject(new Error("This pinned line is not present in the rendered output.")); return; }
    const nested = target.closest("pre");
    if (nested && nested.scrollHeight > nested.clientHeight) {
      nested.scrollTop += target.getBoundingClientRect().top - nested.getBoundingClientRect().top - nested.clientHeight / 2;
    }
    element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - element.clientHeight / 2;
    target.focus({ preventScroll: true });
    jump.resolve();
  }, [pinTarget, pinWindow, view, selectedPanel]);

  const navigateToPin = useCallback(async (pin: ConversationPin) => {
    if (!runId || pin.sessionId !== session.current) throw new Error("This Pin belongs to a different Session.");
    earlierController.current?.abort();
    setEarlierReadError(null);
    const controller = new AbortController();
    pinController.current?.abort();
    pinController.current = controller;
    setPinLoading(true);
    try {
      const query = new URLSearchParams({ runId, pin: pin.id });
      const response = await fetch(`/api/works/${encodeURIComponent(workId)}/conversation?${query}`, { cache: "no-store", signal: controller.signal });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Unable to locate Pin.");
      const page = body as SessionConversationData;
      const target = page.events?.find((event) => event.id === pin.eventId);
      if (controller.signal.aborted || page.sessionId !== session.current || !target) throw new Error("The Pin no longer matches the selected Session.");
      nearBottom.current = false;
      pendingFollowScroll.current = false;
      earlierScroll.current = null;
      setPinWindow(history.current.get(pin.eventId)?.text === target.text ? null : page);
      setSelectedPanel("conversation");
      setView("conversation");
      await new Promise<void>((resolve, reject) => {
        pendingPinJump.current = { pin, resolve, reject };
        setPinTarget({ ...pin });
      });
    } finally {
      if (pinController.current === controller) { pinController.current = null; setPinLoading(false); }
    }
  }, [workId, runId, setSelectedPanel]);

  function clearPinnedHistoryView() {
    earlierController.current?.abort();
    setEarlierReadError(null);
    pinController.current?.abort();
    pendingPinJump.current?.reject(new Error("Pin navigation was cancelled."));
    pendingPinJump.current = null;
    setPinWindow(null);
    setPinTarget(null);
  }

  function requestFollowLatest() {
    clearPinnedHistoryView();
    earlierScroll.current = null;
    nearBottom.current = true;
    pendingFollowScroll.current = true;
    setScrollRequest((current) => current + 1);
  }

  function showLatest() {
    requestFollowLatest();
    setSelectedPanel("conversation"); setView("conversation");
    if (laneSessionId) setNewPairedMessages(false);
    const behavior = laneSessionId ? "instant" : "smooth";
    requestAnimationFrame(() => {
      const element = container.current;
      if (element) element.scrollTo({ top: element.scrollHeight, behavior });
    });
  }

  useEffect(() => {
    if (laneSessionId) return;
    const focusComposer = (event: Event) => {
      if ((event as CustomEvent<{ workId: string }>).detail?.workId !== workId) return;
      setSelectedPanel("conversation");
      setView("conversation");
      requestAnimationFrame(() => {
        textarea.current?.focus({ preventScroll: true });
      });
    };
    window.addEventListener("workboard:follow-up-focus", focusComposer);
    return () => window.removeEventListener("workboard:follow-up-focus", focusComposer);
  }, [workId, setSelectedPanel, laneSessionId]);

  async function loadEarlier() {
    const before = pinWindow ? pinWindow.previousCursor : previous.current;
    if (!before || readBusy.current || earlierScroll.current || pinLoading) return;
    readBusy.current = true;
    const controller = new AbortController();
    earlierController.current = controller;
    const expectedSession = session.current;
    const batch: { page: SessionConversationData | null; events: Map<string, ConversationEvent> } = { page: null, events: new Map() };
    let discard = false;
    setEarlierLoading(true);
    setEarlierReadError(null);
    nearBottom.current = false;
    pendingFollowScroll.current = false;
    try {
      await readEarlierConversationPages(before, async (cursor) => {
        const response = await fetch(endpoint({ before: cursor }), { cache: "no-store", signal: controller.signal });
        const body = await response.json();
        if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Unable to load earlier messages");
        if (body.sessionId !== expectedSession) {
          discard = true;
          throw new Error("The Session changed while loading earlier messages. Refresh the conversation.");
        }
        if (!Array.isArray(body.events) || !(body.previousCursor === null || typeof body.previousCursor === "string" && body.previousCursor.length > 0)) {
          throw new Error("The server returned an invalid earlier-history page.");
        }
        return body as SessionConversationData;
      }, (page) => {
        batch.page = page;
        page.events.forEach((event) => batch.events.set(event.id, event));
      }, { knownIds: pinWindow ? pinWindow.events.map((event) => event.id) : history.current.keys(), signal: controller.signal });
    } catch (error) {
      if (!controller.signal.aborted) setEarlierReadError(error instanceof Error ? error.message : "Unable to load earlier messages");
    } finally {
      const page = batch.page;
      if (!controller.signal.aborted && !discard && page && session.current === expectedSession) {
        if (container.current) earlierScroll.current = { top: container.current.scrollTop, height: container.current.scrollHeight };
        if (pinWindow) {
          const merged = new Map([...pinWindow.events, ...batch.events.values()].map((event) => [event.id, event]));
          setPinWindow({ ...pinWindow, events: [...merged.values()].sort((left, right) => left.offset - right.offset),
            previousCursor: page.previousCursor, hasEarlier: page.previousCursor !== null });
        } else {
          batch.events.forEach((event) => history.current.set(event.id, event));
          previous.current = page.previousCursor;
          setEvents([...history.current.values()].sort((left, right) => left.offset - right.offset));
          setData((current) => current ? { ...current, previousCursor: page.previousCursor, hasEarlier: page.previousCursor !== null } : page);
        }
      }
      if (earlierController.current === controller) earlierController.current = null;
      readBusy.current = false;
      setEarlierLoading(false);
    }
  }

  async function loadLaterPinnedMessages() {
    if (!pinWindow?.hasMore || !pinWindow.nextCursor || readBusy.current || pinLoading) return;
    readBusy.current = true;
    setEarlierLoading(true);
    try {
      const response = await fetch(endpoint({ cursor: pinWindow.nextCursor }), { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Unable to load later messages.");
      const page = body as SessionConversationData;
      const merged = new Map([...pinWindow.events, ...page.events].map((event) => [event.id, event]));
      setPinWindow({ ...pinWindow, events: [...merged.values()].sort((left, right) => left.offset - right.offset),
        nextCursor: page.nextCursor, hasMore: page.hasMore });
      setReadError(null);
    } catch (error) { setReadError(error instanceof Error ? error.message : "Unable to load later messages."); }
    finally { readBusy.current = false; setEarlierLoading(false); }
  }

  async function sendToPair(text: string) {
    if (!paired || pairSending.current || (!text && !attachments.files.length)) return;
    if (isCaseIqAuthenticationCommand(text)) {
      setSendError("Use Sign in to SupportIQ in the CaseIQ pane. This command is not sent to any Session.");
      return;
    }
    if (!frozenDraft && !pairReady) return;
    const selected = targetSlots.flatMap((slot) => {
      const parentRunId = laneControls[slot.slotKey]?.parentRunId;
      if (!parentRunId) return [];
      const laneBaseline = laneReportedBaselines[slot.slotKey] ?? normalizeSessionExecutionSettings(slot);
      const laneDraft = laneSettingsDrafts[slot.slotKey] ?? laneBaseline;
      const executionOverrides = diffSessionExecutionOverrides(laneBaseline, laneDraft, slot.engine);
      return [{
        lane: slot.engine,
        ...(isLegacyTwoLane ? {} : { slotKey: slot.slotKey }),
        expectedParentRunId: parentRunId,
        ...(executionOverrides ? { executionOverrides } : {}),
      }];
    });
    const previous = pairedAttempt.current;
    const retrying = previous?.attachmentIds !== undefined;
    if (!retrying && selected.length !== targetSlots.length) return;
    const draftFileIds = attachments.files.map((file) => file.id).join(",");
    const submission: PairedAttempt = previous && (retrying || previous.prompt === text && previous.draftFileIds === draftFileIds &&
      JSON.stringify(previous.targets) === JSON.stringify(selected))
      ? previous : { action: "follow-up", requestId: window.crypto.randomUUID(), prompt: text, draftFileIds, targets: selected };
    pairSending.current = true;
    pairedAttempt.current = submission;
    setSubmittedView(pairedView);
    setSending(true); setSendError(null); setNotice(null);
    const { action, requestId, prompt, targets: frozenTargets } = submission;
    const destinations = frozenTargets.map((targetItem) => {
      const key = targetItem.slotKey ?? targetItem.lane;
      const matched = pairedSlots.find((slot) => slot.slotKey === key);
      return {
        lane: targetItem.lane,
        ...(isLegacyTwoLane ? {} : { slotKey: key }),
        sessionId: matched?.sessionId ?? "",
      };
    });
    const sessions = destinations.map(({ sessionId }) => sessionId);
    const refreshTargets = () => window.dispatchEvent(new CustomEvent("workboard:paired-follow-up-changed", { detail: { workId, sessions } }));
    try {
      const attachmentIds = submission.attachmentIds ?? (await attachments.upload(requestId)).map(({ id }) => id);
      submission.attachmentIds = attachmentIds;
      setFrozenDraft(true);
      const response = await fetch(`/api/works/${encodeURIComponent(workId)}/paired-sessions`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, requestId, prompt, targets: frozenTargets, attachmentIds }),
      });
      const body = await response.json();
      if (!response.ok) {
        if (response.status < 500 && (!retrying || body.admissionRejected === true)) {
          pairedAttempt.current = null; setFrozenDraft(false);
          refreshTargets();
        }
        throw new Error(typeof body.error === "string" ? body.error : "Paired Follow Up was not confirmed.");
      }
      const receipt = readPairedFollowUpReceipt(body, destinations);
      if (!receipt) throw new Error("The receipt did not confirm every targeted Session.");
      refreshTargets();
      setPairedReceipt(receipt);
      pairedAttempt.current = null;
      const submittedKeys = new Set(frozenTargets.map((item) => item.slotKey ?? item.lane));
      setLaneSettingsDrafts((current) => {
        let changed = false;
        const next: Partial<Record<string, SessionExecutionSettings>> = { ...current };
        for (const key of submittedKeys) {
          if (key in next) {
            delete next[key];
            changed = true;
          }
        }
        return changed ? next : current;
      });
      updateDraft(""); attachments.clear(); setFrozenDraft(false);
      router.refresh();
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : "Paired Follow Up was not confirmed.");
    } finally { pairSending.current = false; setSending(false); }
  }

  async function send(event?: React.FormEvent, action?: "steer", promptOverride?: string) {
    event?.preventDefault();
    const text = (promptOverride ?? draftValue.current).trim();
    if (paired) return sendToPair(text);
    if (runtimeEngine === "CASEIQ" && isCaseIqAuthenticationCommand(text) && !attempt.current?.dispatched) {
      if (attachments.files.length || isLive || sending || frozenDraft || steeringRequestState) {
        setSendError("Sign-in accepts no attachments and must wait for the current Run or message to finish.");
        return;
      }
      try {
        await authentication.start();
        updateDraft("");
        setSendError(null);
        setNotice("The original CaseIQ authentication window was requested. No task Prompt or Follow Up was sent.");
      } catch (reason) { setSendError(reason instanceof Error ? reason.message : "Authentication could not be started."); }
      return;
    }
    if (authentication.reserved) {
      setSendError("Finish the SupportIQ authentication window before sending another message.");
      return;
    }
    const fileIds = attachments.files.map((file) => file.id).join(",");
    const requestedKind = action === "steer" ? "steer" : isLive ? "queue" : "follow-up";
    const kind = attempt.current?.dispatched ? attempt.current.kind : requestedKind;
    const useSteering = kind === "steer";
    const useQueue = kind === "queue";
    const permitted = useSteering ? canSteer : useQueue ? canQueue : canFollowUp;
    const expectedParentRunId = useQueue ? data?.queueParentRunId : data?.continuationParentRunId;
    if ((!text && !attachments.files.length) || sending || (steeringUncertain && steeringUncertain.text !== text) ||
      (steeringRequest.current && steeringRequest.current.text !== text) ||
      (!attempt.current?.dispatched && !permitted) || conversationReadError !== null) return;
    setSending(true); setSendError(null);
    try {
      if (!attempt.current || !attempt.current.dispatched && (
        attempt.current.text !== text || attempt.current.fileIds !== fileIds ||
        attempt.current.kind !== kind ||
        attempt.current.runId !== (data?.steeringRunId ?? "") ||
        attempt.current.sessionId !== (data?.sessionId ?? "") ||
        attempt.current.expectedParentRunId !== expectedParentRunId ||
        JSON.stringify(attempt.current.executionOverrides ?? null) !== JSON.stringify(pendingExecutionOverrides ?? null)
      )) {
        attempt.current = {
          requestId: window.crypto.randomUUID(), text, fileIds, kind,
          runId: data?.steeringRunId ?? "", sessionId: data?.sessionId ?? "",
          expectedParentRunId,
          executionOverrides: pendingExecutionOverrides,
          dispatched: false,
        };
      }
      const sendAttempt = attempt.current;
      const savedAttachments = await attachments.upload(sendAttempt.requestId);
      const attachmentIds = savedAttachments.map((file) => file.id);
      if (useSteering) {
        const request = steeringRequest.current?.text === text
          ? steeringRequest.current
          : {
              requestId: sendAttempt.requestId,
              text,
              runId: sendAttempt.runId,
              sessionId: sendAttempt.sessionId,
            };
        steeringRequest.current = request;
        setSteeringRequestState(request);
        sendAttempt.dispatched = true;
        setFrozenDraft(true);
        const response = await fetch(`/api/works/${encodeURIComponent(workId)}/steer`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            prompt: text,
            requestId: request.requestId,
            runId: request.runId,
            sessionId: request.sessionId,
            attachmentIds,
          }),
        });
        const body = await response.json();
        if (!response.ok) {
          if (body.deliveryState === "UNCERTAIN") {
            setSteeringUncertain(request);
            throw new Error(`${body.error} Retrying this same request will not resend it.`);
          }
          if (body.deliveryState === "REJECTED") {
            steeringRequest.current = null;
            setSteeringRequestState(null);
            setSteeringUncertain(null);
            setFrozenDraft(false);
            attempt.current = null;
          }
          throw new Error(typeof body.error === "string" ? body.error : "Steering was not accepted");
        }
        if (body.transportAccepted !== true) throw new Error("The session did not confirm Steering acceptance.");
        if (body.promptSynced !== true || body.artifactSynced !== true) {
          setSendError(typeof body.notice === "string"
            ? body.notice
            : "Accepted by the session, but local records need repair. Retry this same request; it will not be resent.");
          return;
        }
        steeringRequest.current = null;
        setSteeringRequestState(null);
        setSteeringUncertain(null);
        updateDraft("");
        attachments.clear();
        setFrozenDraft(false); attempt.current = null;
        requestFollowLatest();
        setNotice("Accepted by the active session. Acceptance does not guarantee the model has applied the instruction yet.");
        window.dispatchEvent(new CustomEvent("workboard:prompt-updated", { detail: { workId } }));
        router.refresh();
        await reload.current();
        return;
      }
      sendAttempt.dispatched = true;
      setFrozenDraft(true);
      const response = await fetch(`/api/works/${encodeURIComponent(workId)}/follow-up`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: text, expectedParentRunId: sendAttempt.expectedParentRunId, requestId: sendAttempt.requestId, attachmentIds,
          ...(useQueue ? { queue: true } : {}),
          ...(sendAttempt.executionOverrides ? { executionOverrides: sendAttempt.executionOverrides } : {}) }),
      });
      const body = await response.json();
      if (!response.ok || typeof body.runId !== "string" || useQueue && (body.queued !== true || body.sessionId !== sendAttempt.sessionId)) {
        if (!response.ok && response.status < 500) { sendAttempt.dispatched = false; setFrozenDraft(false); }
        throw new Error(typeof body.error === "string" ? body.error : useQueue ? "Queue admission was not confirmed. Retry this same request." : "Follow Up did not start");
      }
      if (useQueue) {
        queuedByUserRunIds.current.add(body.runId);
        setNotice("Message added to queue.");
      } else {
        requestFollowLatest();
        setPending({ runId: body.runId, text, attachments: savedAttachments, afterOffset: events.at(-1)?.offset ?? -1 });
      }
      setSessionSettingsDraft(null);
      updateDraft("");
      attachments.clear(); setFrozenDraft(false); attempt.current = null;
      if (!useQueue) window.dispatchEvent(new CustomEvent("workboard:prompt-updated", { detail: { workId } }));
      router.refresh();
      await reload.current();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unable to send";
      if (useSteering && steeringRequest.current?.text === text) {
        setSteeringUncertain((current) => current ?? steeringRequest.current);
        setSendError(`Steering status may be unknown. Keep this draft and retry with the same request ID; do not submit a new instruction. ${message}`);
      } else {
        setSendError(message);
      }
    }
    finally { setSending(false); }
  }

  const acceptedRun = pending ? data?.runs.find((run) => run.id === pending.runId) : null;
  const pendingMessage = pending && !acceptedRun ? pending
    : data?.pendingPrompt ?? (pending && acceptedRun?.status !== "SUCCESS" && data?.runs[0]?.id === pending.runId ? pending : null);
  const pendingRun = pendingMessage ? data?.runs.find((run) => run.id === pendingMessage.runId) : null;
  const timeline = conversationTimeline(withPendingFollowUp(pinWindow?.events ?? events, pendingMessage && !pinWindow ? {
    ...pendingMessage,
    timestamp: "timestamp" in pendingMessage ? pendingMessage.timestamp ?? null : pendingRun?.createdAt ?? null,
    afterOffset: "afterOffset" in pendingMessage ? pendingMessage.afterOffset : undefined,
  } : null));
  const caseIqLive = isLive && !historySync && !awaitingRunStart && runtimeEngine === "CASEIQ" && runId !== null;
  const Toolbar = workHeader ? "header" : "div";
  const headingId = lane ? `${panelPrefix}-session-heading` : "session-conversation-heading";
  const tabs = [
    { id: "conversation", label: "Conversation" },
    ...panels,
    ...(fileBrowser && !wideFiles ? [{ id: "files", label: "Files" }] : []),
  ];
  const activePanel = tabs.some((tab) => tab.id === selectedPanel) ? selectedPanel : "conversation";
  const secondaryComposerContext = useMemo(() => ({
    ...composerContext,
    activePanel,
    openPanel: setSelectedPanel,
  }), [composerContext, activePanel, setSelectedPanel]);
  const pendingMessageRunId = pendingMessage?.runId ?? null;
  const pendingPromptKey = pendingMessage
    ? `${pendingMessage.runId}:${pendingRun?.status ?? ""}:${"timestamp" in pendingMessage ? pendingMessage.timestamp ?? "" : ""}:${pendingMessage.attachments?.length ?? 0}`
    : "";

  useLayoutEffect(() => {
    if (pendingMessageRunId && !pinWindow && queuedByUserRunIds.current.delete(pendingMessageRunId)) {
      nearBottom.current = true;
      pendingFollowScroll.current = true;
    }
    const element = container.current;
    if (!element || view !== "conversation" || activePanel !== "conversation" || !element.clientHeight || (laneSessionId && !visible)) return;
    const synced = syncConversationScrollPosition({
      element,
      earlierScroll: earlierScroll.current,
      nearBottom: nearBottom.current,
      pendingFollowScroll: pendingFollowScroll.current,
      pinned: Boolean(pinWindow),
    });
    earlierScroll.current = synced.earlierScroll;
    nearBottom.current = synced.nearBottom;
    pendingFollowScroll.current = synced.pendingFollowScroll;
    lastScrollMetrics.current = synced.metrics;
  }, [events, pending, pendingMessageRunId, pendingPromptKey, pinWindow, laneSessionId, visible, view, activePanel, runId, isLive, awaitingRunStart, scrollRequest]);
  useLayoutEffect(() => {
    const target = pendingWorkspaceFocus.current;
    if (target === "files" && (wideFiles || activePanel === "files")) {
      const panel = filesPanel.current;
      const selectedLocation = panel?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]');
      (selectedLocation ?? panel)?.focus();
    } else if (target === "conversation" && activePanel === "conversation") {
      const opener = resultFilesOpener.current;
      const visibleOpener = opener?.getClientRects().length ? opener : null;
      (visibleOpener ?? document.getElementById(`${panelPrefix}-tab-conversation`))?.focus();
      resultFilesOpener.current = null;
    } else {
      return;
    }
    pendingWorkspaceFocus.current = null;
  }, [activePanel, panelPrefix, wideFiles, workspaceFocusVersion]);

  const setPaneCollapsed = useCallback((side: WorkPane, nextCollapsed?: boolean) => {
    editedCollapsedPanes.current = true;
    setCollapsedPanes((prior) => {
      const target = typeof nextCollapsed === "boolean" ? nextCollapsed : !prior[side];
      if (prior[side] === target) return prior;
      const next = { ...prior, [side]: target };
      applyWorkPaneCollapsed(document.documentElement, next);
      try { window.localStorage.setItem(WORK_PANE_COLLAPSED_KEY, JSON.stringify(next)); }
      catch (error) { console.warn("[Work Board] Could not save collapsed panel state.", error); }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!hasWorkspace) return;
    const timer = setTimeout(() => {
      if (editedCollapsedPanes.current) return;
      try {
        const restored = readWorkPaneCollapsed(window.localStorage.getItem(WORK_PANE_COLLAPSED_KEY));
        applyWorkPaneCollapsed(document.documentElement, restored);
        setCollapsedPanes(restored);
      } catch (error) {
        console.warn("[Work Board] Could not restore collapsed panel state.", error);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [hasWorkspace]);

  function openResultFiles(locationKey: string, opener: HTMLButtonElement) {
    resultFilesOpener.current = wideFiles ? null : opener;
    fileLocations.selectLocation(locationKey);
    if (wideFiles && collapsedPanes.right) setPaneCollapsed("right", false);
    pendingWorkspaceFocus.current = "files";
    requestWorkspaceFocus((current) => current + 1);
    if (!wideFiles) setSelectedPanel("files");
  }

  function returnToConversation() {
    pendingWorkspaceFocus.current = "conversation";
    requestWorkspaceFocus((current) => current + 1);
    setSelectedPanel("conversation");
  }

  const usageInSidebar = hasWorkspace && verticalTabs && !collapsedPanes.left;
  const disclosureGroup = lane ? `${panelPrefix}-session-resources` : undefined;
  const sessionUsage = activePanel === "conversation" && view === "conversation" && data?.sessionId && data.anchorRunId === runId
    ? <SessionUsagePanel usage={readError ? null : data.sessionUsage ?? null} expanded={usageInSidebar} disclosureGroup={disclosureGroup} /> : null;

  useEffect(() => {
    const progress = startupContainer.current;
    const history = container.current;
    if (!history || pinWindow || view !== "conversation" || activePanel !== "conversation" || !visible || typeof ResizeObserver === "undefined") return;
    const follow = () => {
      if (!history.clientHeight) return;
      const synced = syncConversationScrollPosition({
        element: history,
        earlierScroll: null,
        nearBottom: nearBottom.current,
        pendingFollowScroll: pendingFollowScroll.current,
        pinned: false,
      });
      nearBottom.current = synced.nearBottom;
      pendingFollowScroll.current = synced.pendingFollowScroll;
      lastScrollMetrics.current = synced.metrics;
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(history);
    if (caseIqLive && progress) observer.observe(progress);
    return () => observer.disconnect();
  }, [caseIqLive, runId, pinWindow, view, activePanel, laneSessionId, visible]);

  const sidebarId = `${panelPrefix}-work-sidebar`;
  const filesId = `${panelPrefix}-panel-files`;
  const sidebar = hasWorkspace ? <div id={sidebarId} className="work-conversation-sidebar">
    <div className="work-section-tabs" role="tablist" aria-label="Work sections" aria-orientation={verticalTabs ? "vertical" : "horizontal"}
      onKeyDown={(event) => {
        if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const index = tabs.findIndex((tab) => tab.id === activePanel);
        const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
          : (index + (["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1) + tabs.length) % tabs.length;
        setSelectedPanel(tabs[next].id);
        document.getElementById(`${panelPrefix}-tab-${tabs[next].id}`)?.focus();
      }}>
      {tabs.map((tab) => <button key={tab.id} type="button" role="tab" id={`${panelPrefix}-tab-${tab.id}`}
        aria-selected={activePanel === tab.id} aria-controls={`${panelPrefix}-panel-${tab.id}`} tabIndex={activePanel === tab.id ? 0 : -1}
        onClick={() => setSelectedPanel(tab.id)} className={`work-section-tab ${activePanel === tab.id ? "is-active" : ""}`}>
        {tab.label}
      </button>)}
    </div>
    {usageInSidebar && sessionUsage}
  </div> : null;
  const files = fileBrowser ? <aside ref={filesPanel} id={filesId} aria-label="Work files" role={wideFiles ? undefined : "tabpanel"}
    aria-labelledby={wideFiles ? undefined : `${panelPrefix}-tab-files`}
    hidden={!wideFiles && activePanel !== "files"} tabIndex={paired ? -1 : undefined} className="work-files-panel">
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1"><FollowUpComposerContext.Provider value={composerContext}>
        <WorkFileNavigationContext.Provider value={paired
          ? { ...fileLocations, returnToConversation: wideFiles ? undefined : returnToConversation } : null}>
          {fileBrowser}
        </WorkFileNavigationContext.Provider>
      </FollowUpComposerContext.Provider></div>
      {!paired && <ConversationPinsPanel />}
    </div>
  </aside> : null;

  const signInCalloutVisible = runtimeEngine === "CASEIQ" && Boolean(runId) && !awaitingRunStart && isCaseIqSignInCalloutVisible({
    status: authentication.status,
    opening: authentication.opening,
    stoppingRuns: authentication.stoppingRuns,
    uncertain: authentication.uncertain,
    error: authentication.error,
  });
  const isTransientStartupBindingError = (message: string | null) =>
    Boolean(isLive && message && /original CaseIQ binding is unavailable/i.test(message));
  const showCaseIqAuthBanner =
    caseIqAccessEnabled &&
    !signInCalloutVisible &&
    !isTransientStartupBindingError(authentication.error) &&
    isCaseIqAuthBannerNeeded(authentication);
  const showCaseIqToolPermissionsBanner =
    caseIqAccessEnabled &&
    !isTransientStartupBindingError(toolPermissions.error) &&
    isCaseIqToolPermissionsBannerNeeded(toolPermissions);
  const signInCallout = signInCalloutVisible ? <CaseIqSignInCallout authentication={authentication} /> : null;
  const queuedCount = data?.queuedMessageCount ?? 0;
  const queueTitle = `${queuedCount} queued message${queuedCount === 1 ? "" : "s"}`;
  const queueItems = queuedCount > 0 && <>
      <ol className="mt-1 space-y-1" aria-label="Queued messages in execution order">
        {data?.queuedMessages.map((message, index) => <li key={message.runId}>
          <Link href={`/runs/${message.runId}`} className="block min-h-11 rounded-md px-2 py-1 hover:bg-neutral-800">
            <span className="flex items-center gap-2 text-neutral-500"><ListPlus size={12} aria-hidden="true" />#{index + 1}
              <time className="ml-auto text-[10px]" dateTime={message.createdAt}>{eventTime(message.createdAt, true)}</time>
            </span>
            <span className="line-clamp-2 break-words text-neutral-300">{message.text || message.attachments.map((file) => file.name).join(", ")}</span>
          </Link>
        </li>)}
      </ol>
      {data && data.queuedMessageCount > data.queuedMessages.length && <p className="mt-1 text-neutral-500">Showing the first {data.queuedMessages.length} queued messages. All messages remain in Run history.</p>}
  </>;
  const composerNotices = <>
    {signInCallout}
    {queueItems && <div className="mb-2 max-h-32 overflow-y-auto rounded-md border border-neutral-800 p-2 text-xs" aria-label="Queued messages">
      <p role="status" className="font-semibold text-neutral-400">{queueTitle} · Runs execute in order</p>
      {queueItems}
    </div>}
  </>;

  function applySavedPrompt(templateContent: string, mode: SavedPromptApplyMode, sendImmediately: boolean) {
    if (sending || frozenDraft || draftComposing || attempt.current?.dispatched ||
      steeringRequestState !== null || steeringUncertain !== null) {
      setDraftInsertionError("This draft is locked. Resolve the current submission before using a saved prompt.");
      return;
    }
    const resolved = resolveSavedPromptDraft(draftValue.current, templateContent, mode);
    if (!resolved.ok) {
      setDraftInsertionError(resolved.error);
      return;
    }
    setSelectedPanel("conversation");
    setView("conversation");
    updateDraft(resolved.value);
    if (sendImmediately) {
      void send(undefined, undefined, resolved.value);
      return;
    }
    const selection = { start: resolved.value.length, end: resolved.value.length };
    draftSelection.current = selection;
    pendingDraftSelection.current = selection;
    setFocusRequest((current) => current + 1);
  }

  const composerHelpId = `${panelPrefix}-composer-help`;
  const pairedTargetsHintId = `${panelPrefix}-target-hints`;
  const pairedAuthHintId = `${panelPrefix}-auth-hint`;
  const savedPromptsDisabled = sending || frozenDraft || draftComposing ||
    steeringRequestState !== null || steeringUncertain !== null;
  const canQuickSendSavedPrompt = !savedPromptsDisabled && conversationReadError === null &&
    (paired ? Boolean(pairReady) && !pairedAuthenticationDraft : canSubmit && !authenticationCommand);
  const savedPromptSendDisabledReason = conversationReadError !== null
    ? "Resolve the conversation read error before sending."
    : paired
      ? pairedAuthenticationDraft
        ? "Use Sign in to SupportIQ in the CaseIQ pane."
        : !pairReady
          ? paired.sendBlockedReason ?? targetSlots.map((slot) => laneControls[slot.slotKey]?.blockedReason).find(Boolean) ?? "Checking target Session readiness..."
          : null
      : authentication.reserved
        ? "Finish SupportIQ sign-in before sending another message."
        : authenticationCommand
          ? "Clear the sign-in command before sending a saved prompt."
          : isLive
            ? !canQueue ? data?.queueBlockedReason ?? "Queue is not available right now." : null
            : !canFollowUp ? data?.blockedReason ?? (data?.terminalActive ? "Session open in Terminal." : "No recorded Session to continue yet.") : null;
  const draftAttachments = <AttachmentDraft {...attachments} disabled={sending || frozenDraft}
    actions={!lane ? <ComposerSavedPrompts
      draft={draft}
      disabled={savedPromptsDisabled}
      canDirectSend={canQuickSendSavedPrompt}
      sendMode={(paired ? pairQueues : isLive) ? "queue" : "send"}
      targetLabel={paired ? pairTargetLabel : undefined}
      sendDisabledReason={savedPromptSendDisabledReason}
      onInsert={(content, mode) => applySavedPrompt(content, mode, false)}
      onSend={(content, mode) => applySavedPrompt(content, mode, true)}
    /> : undefined} />;
  const sendButton = <button ref={submitButton} type="submit" disabled={sending || (!draft.trim() && !attachments.files.length) ||
    (paired ? !frozenDraft && (!pairReady || pairedAuthenticationDraft) :
    (steeringUncertain !== null && steeringUncertain.text !== draft.trim()) ||
    (steeringRequestState !== null && steeringRequestState.text !== draft.trim()) ||
    (!frozenDraft && !steeringRequestState && (authenticationCommand
      ? !authentication.status?.available || authentication.reserved || isLive
      : !canSubmit)) || conversationReadError !== null)} className="ui-primary-button">
    {sending ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />
      : (paired ? pairQueues : isLive && !steeringRequestState) ? <ListPlus size={14} aria-hidden="true" /> : <Send size={14} aria-hidden="true" />}
    {paired ? sending ? "Submitting..." : `${frozenDraft ? "Retry for" : "Send to"} ${pairTargetLabel}`
      : authenticationCommand ? "Open SupportIQ sign-in" : steeringRequestState ? "Retry / repair Steering" : frozenDraft ? "Retry message" : isLive ? "Add to Queue" : "Send Follow Up"}
  </button>;
  const workspaceHeight = viewportHeight === null ? `calc(100dvh - ${navigationHeight}px - 1rem)` : `${Math.max(120, viewportHeight - navigationHeight - 16)}px`;
  const workspaceStyle: (CSSProperties & { "--work-detail-viewport-height"?: string }) | undefined = !hasWorkspace
    ? undefined : paired ? { "--work-detail-viewport-height": workspaceHeight } : { height: workspaceHeight };
  const laneManagedLive = Boolean(lane && isLive && !historySync);
  const laneAuthReserved = Boolean(lane?.kind === "CASEIQ" && authentication.reserved);
  const laneTerminalResume: PairedTerminalResumeAction | undefined = lane ? {
    runId,
    canOpenLocal: lane.terminalResume?.canOpenLocal ?? true,
    state: !runId || laneManagedLive || laneAuthReserved
      ? "unavailable"
      : data?.terminalActive
        ? "active"
        : lane.terminalResume
          ? lane.terminalResume.state
          : data?.historyAvailable
            ? "ready"
            : "unavailable",
    disabledReason: laneAuthReserved
      ? `Finish SupportIQ sign-in before resuming ${laneLabel ?? pairedLaneInfo[lane.kind].label} in Windows Terminal`
      : laneManagedLive
        ? `Wait for ${laneLabel ?? pairedLaneInfo[lane.kind].label}'s Run to finish before resuming in Windows Terminal`
        : lane.terminalResume && !lane.terminalResume.canOpenLocal
          ? "Local Windows Terminal is only available on the owning host"
          : null,
  } : undefined;

  const pairedTabsPrefix = `${panelPrefix}-paired`;
  const pairedNavInToolbar = Boolean(paired && hasWorkspace);
  const paneToggles = hasWorkspace ? (
    <div className="work-pane-toggles" role="group" aria-label="Panel layout">
      <button
        type="button"
        onClick={() => setPaneCollapsed("left")}
        aria-pressed={!collapsedPanes.left}
        aria-controls={sidebarId}
        aria-label={collapsedPanes.left ? "Expand left panel" : "Collapse left panel"}
        title={collapsedPanes.left ? "Expand left panel" : "Collapse left panel"}
        className={`work-toolbar-control work-pane-toggle-left size-8 place-items-center rounded-md transition ${
          collapsedPanes.left
            ? "text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
            : "work-pane-toggle-active text-neutral-100"
        }`}
      >
        {collapsedPanes.left ? <PanelLeftOpen size={15} aria-hidden="true" /> : <PanelLeftClose size={15} aria-hidden="true" />}
      </button>
      {fileBrowser && (
        <button
          type="button"
          onClick={() => setPaneCollapsed("right")}
          aria-pressed={!collapsedPanes.right}
          aria-controls={filesId}
          aria-label={collapsedPanes.right ? "Expand Work files panel" : "Collapse Work files panel"}
          title={collapsedPanes.right ? "Expand Work files panel" : "Collapse Work files panel"}
          className={`work-toolbar-control work-pane-toggle-right size-8 place-items-center rounded-md transition ${
            collapsedPanes.right
              ? "text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
              : "work-pane-toggle-active text-neutral-100"
          }`}
        >
          {collapsedPanes.right ? <PanelRightOpen size={15} aria-hidden="true" /> : <PanelRightClose size={15} aria-hidden="true" />}
        </button>
      )}
    </div>
  ) : null;

  return (
    <ConversationPinsProvider workId={workId} runId={runId} sessionId={data?.sessionId ?? null}
      activePin={pinTarget} onActivePinChange={setPinTarget} onNavigate={navigateToPin}>
    <div id={lane ? `${panelPrefix}-session` : "session-conversation"}
      className={hasWorkspace ? `work-detail-layout min-w-0${paired ? " work-detail-layout-paired" : ""}` : lane ? "work-paired-session" : "min-w-0 space-y-2"}
      style={workspaceStyle}>
      {lane ? <PairedLaneToolbar lane={lane.kind} label={laneLabel} modelLabel={lane.model} reasoningEffort={lane.reasoningEffort} settingsControl={lane.settingsControl} sessionId={lane.sessionId} headingId={headingId} runActions={runActions}
        raw={view === "raw"} hasRun={runId !== null} showLatest={events.length > 0 || pinWindow ? showLatest : undefined}
        newMessages={newPairedMessages} resultFiles={resultFiles}
        terminalResume={laneTerminalResume}
        onTerminalResumed={() => { router.refresh(); void reload.current(); }}
        onTerminalError={setTerminalError}
        downloadHref={runId && (data?.historyAvailable || conversationReadError) ? endpoint({ download: "1" }) : undefined}
        toggleRaw={() => setView((current) => current === "raw" ? "conversation" : "raw")} />
      : <Toolbar className={`work-conversation-toolbar flex flex-wrap items-center gap-x-2 gap-y-1${workHeader ? " work-detail-header work-detail-unified-toolbar" : ""}`}
        style={workHeader ? { top: `calc(${navigationHeight}px + 0.5rem)` } : undefined}>
        {workHeader}
        <h2 id={headingId} className={workHeader ? "sr-only" : "flex shrink-0 items-center gap-2 text-xs font-bold text-white sm:text-sm"}>
          <Radio size={14} aria-hidden="true" />
          Session conversation
        </h2>
        {pairedNavInToolbar && (
          <PairedSessionTabs
            view={pairedView}
            setView={setPairedView}
            locked={sending || frozenDraft}
            slots={pairedDescriptors}
            idPrefix={pairedTabsPrefix}
            onSelect={() => setSelectedPanel("conversation")}
            inToolbar
          />
        )}
        {!paired && <div className={`flex shrink-0 items-center gap-1${workHeader ? " work-toolbar-view-switch" : ""}`} role="tablist" aria-label="Session view">
          {(["conversation", "raw"] as const).map((tab) => <button key={tab} type="button" role="tab" aria-selected={view === tab}
            onClick={() => { setSelectedPanel("conversation"); setView(tab); }} className={`work-toolbar-control min-h-8 rounded-md px-2 py-1 text-xs font-semibold ${view === tab ? "bg-neutral-800 text-neutral-100" : "text-neutral-300 hover:text-neutral-100"}`}>
            {tab === "conversation" ? "Conversation" : "Raw output"}
          </button>)}
        </div>}
        {runActions}
        {!paired && <div className={`${workHeader ? "" : "ml-auto "}flex shrink-0 items-center gap-1 text-[10px] text-neutral-400`}>
          {data?.sessionId && <span className={workHeader ? "sr-only" : "font-mono"} title={data.sessionId}>Session {data.sessionId.slice(0, 8)}</span>}
          {runId && (data?.historyAvailable || conversationReadError) && <a href={endpoint({ download: "1" })} title="Download full session history" aria-label="Download full session history" className="work-toolbar-control grid size-8 place-items-center rounded-md hover:bg-neutral-800 hover:text-emerald-400"><Download size={14} aria-hidden="true" /></a>}
          {view === "conversation" && <button type="button" title="Latest messages" aria-label="Latest messages" onClick={showLatest}
            className="work-toolbar-control grid size-8 place-items-center rounded-md hover:bg-neutral-800"><ArrowDown size={14} aria-hidden="true" /></button>}
        </div>}
        {pairedNavInToolbar ? (
          <div className="work-toolbar-end flex shrink-0 items-center gap-2">
            {paneToggles}
            {workActions}
          </div>
        ) : (
          <>
            {paneToggles}
            {workActions}
          </>
        )}
      </Toolbar>}
      <WorkWorkspace
        sidebar={sidebar}
        sidebarId={sidebarId}
        files={files}
        filesId={filesId}
        leftCollapsed={collapsedPanes.left}
        rightCollapsed={collapsedPanes.right}
      >
        <section id={`${panelPrefix}-panel-conversation`} role={hasWorkspace ? "tabpanel" : undefined}
          aria-labelledby={hasWorkspace ? `${panelPrefix}-tab-conversation` : headingId}
          hidden={activePanel !== "conversation"} className={hasWorkspace || lane
            ? `work-conversation-panel${paired ? " work-paired-conversation" : ""}` : "space-y-2"}>
          {lane && (notices || terminalError) ? <div className="work-paired-run-notices">
            {notices}
            {terminalError && <p role="alert" className="text-xs text-red-400">{terminalError}</p>}
          </div> : notices}
          {paired ? <PairedSessionPanels view={pairedView} setView={setPairedView} locked={sending || frozenDraft}
            slots={pairedDescriptors}
            idPrefix={pairedNavInToolbar ? pairedTabsPrefix : undefined}
            hideNavigation={pairedNavInToolbar}
            renderLane={(slotKey, shown) => {
              const slot = pairedSlots.find((item) => item.slotKey === slotKey);
              if (!slot) return null;
              const {
                slotKey: key, label, engine, model, fallbackModel: _fallbackModel, contextTier: _contextTier, reasoningEffort, agent: _agent, sessionId,
                historySync: laneHistorySync, terminalResume, ...display
              } = slot;
              void _fallbackModel; void _contextTier; void _agent;
              const laneBaseline = laneReportedBaselines[key] ?? normalizeSessionExecutionSettings(slot);
              const laneValue = laneSettingsDrafts[key] ?? laneBaseline;
              const settingsControl = (
                <SessionExecutionControls
                  variant="lane"
                  engine={engine}
                  sessionLabel={label}
                  baseline={laneBaseline}
                  value={laneValue}
                  onChange={(next) => setLaneSettingsDrafts((current) => ({ ...current, [key]: next }))}
                  onReset={() => setLaneSettingsDrafts((current) => {
                    if (!(key in current)) return current;
                    const next = { ...current };
                    delete next[key];
                    return next;
                  })}
                  disabled={sending || frozenDraft}
                  sharedModelCatalog={pairedModelCatalog}
                  onRequestCatalog={() => setPairedCatalogRequested(true)}
                />
              );
              return <SessionConversation key={sessionId} workId={workId} {...display} runtimeEngine={engine}
                historySync={laneHistorySync ?? false}
                lane={{ kind: engine, slotKey: key, label, model, reasoningEffort, settingsControl, sessionId, terminalResume }}
                visible={shown && activePanel === "conversation"} onLaneControl={recordLaneControl}
                onLaneSettingsBaseline={recordLaneSettingsBaseline}
                resultFiles={fileBrowser && hasWorkspace ? { panelId: filesId, open: (opener) => openResultFiles(key, opener) } : undefined}
                onOpenConfiguration={engine === "CASEIQ" ? () => setSelectedPanel("mcp", sessionId) : undefined} />;
            }} />
          : <>
          {isLive && runId && runtimeEngine === "SDK" && <ManagedRuntimePanel key={runId} workId={workId} runId={runId} />}
          {(showCaseIqAuthBanner || showCaseIqToolPermissionsBanner) && <div className="caseiq-runtime-banners" aria-label="CaseIQ access controls">
            {showCaseIqAuthBanner && <CaseIqAuthenticationPanel authentication={authentication} />}
            {showCaseIqToolPermissionsBanner && <CaseIqToolPermissionsPanel permissions={toolPermissions}
              onOpenConfiguration={onOpenConfiguration ?? (hasWorkspace && panels.some((panel) => panel.id === "mcp")
                ? () => setSelectedPanel("mcp") : undefined)} />}
          </div>}
          {notice && <p role="status" className="text-xs text-neutral-500">{notice}</p>}
          {conversationReadError && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-400">{conversationReadError}<button type="button"
            onClick={() => { if (readError) void reload.current(); else void loadEarlier(); }} className="ui-secondary-button">Retry</button></div>}
          {pinWindow && <p role="status" className="flex shrink-0 items-center gap-2 text-xs text-neutral-500">
            Viewing pinned history. <button type="button" onClick={showLatest} className="underline">Back to latest messages</button>
          </p>}
          {view === "raw" ? <div className="work-raw-output">
            {caseIqLive && runId && <CaseIqStartupStatus key={`startup:${runId}`} runId={runId} />}
            {runId
              ? <LiveRunLog key={runId} runId={runId} initialLog={initialLog} isLive={isLive} historySync={historySync} outputFormat={outputFormat} refreshOnStatusChange={false} />
              : <p className="py-4 text-sm text-neutral-500">No Run output yet.</p>}</div>
          : <div ref={container} className="work-conversation-log max-h-[65dvh] min-h-48 overflow-y-auto overscroll-contain pr-2"
            role="log" aria-label={lane ? `${pairedLaneInfo[lane.kind].label} conversation` : "Session conversation"} tabIndex={lane ? 0 : undefined}
            aria-busy={(!lane || Boolean(runId)) && (loading || earlierLoading || pinLoading)}
            onWheel={(event) => handleConversationHistoryWheel(event, () => void loadEarlier())}
            onScroll={(change) => {
              const element = change.currentTarget;
              if (!element.clientHeight || (laneSessionId && !visible)) return;
              const updated = updateConversationNearBottom({
                element,
                previousMetrics: lastScrollMetrics.current,
                nearBottom: nearBottom.current,
                pendingFollowScroll: pendingFollowScroll.current,
                pinned: Boolean(pinWindow || pinLoading),
                threshold: laneSessionId ? 24 : 100,
              });
              nearBottom.current = updated.nearBottom;
              lastScrollMetrics.current = updated.metrics;
              if (laneSessionId && nearBottom.current) setNewPairedMessages(false);
            }}>
            {lane && !runId ? <p role="status" className="py-3 text-sm text-neutral-400">The original Run is unavailable. No other Session was selected.</p>
              : loading && <div role="status" className="flex h-full min-h-40 items-center justify-center gap-2.5 py-10 text-sm text-neutral-400">
                <LoaderCircle size={18} className="shrink-0 animate-spin text-emerald-500" aria-hidden="true" />
                <span>Loading conversation...</span>
              </div>}
            {!loading && (pinWindow?.hasEarlier ?? data?.hasEarlier) && <p role="status" className="flex min-h-11 items-center justify-center gap-2 text-xs text-neutral-500">
              {earlierLoading
                ? <><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />Loading earlier messages...</>
                : <button type="button" aria-label="Load earlier messages" onClick={() => void loadEarlier()} className="min-h-11 px-2 hover:text-neutral-300">Scroll up to load earlier messages</button>}
            </p>}
            {!loading && !awaitingRunStart && timeline.length === 0 && <p className="py-6 text-sm text-neutral-500">{data?.historyUnavailableReason ?? "Waiting for recorded messages..."}</p>}
            <ConversationTimelineEntries timeline={timeline} workId={workId}
              sessionId={data?.sessionId ?? laneSessionId ?? null} lane={laneKind} slotKey={laneSlotKey}
              isLive={isLive}
              pendingRun={pendingMessage ? { id: pendingMessage.runId, status: pendingRun?.status ?? "PENDING" } : undefined}
              startup={caseIqLive && runId && !pinWindow ? <div key={runId} ref={startupContainer}
                data-startup-run-id={runId} className="py-2 empty:hidden">
                <CaseIqStartupStatus runId={runId} onShowLogs={() => setView("raw")}
                  toolActivityAt={conversationToolActivityAt(events)} />
              </div> : undefined} />
            {!loading && runId && !awaitingRunStart && !pinWindow && timeline.length === 0 && (!lane || initialLog || isLive || runError) &&
              <section aria-label="Run startup and output" className="space-y-2 py-3">
              <h3 className="text-xs font-semibold text-neutral-300">Run startup and output</h3>
              <p className="text-xs text-neutral-500">
                Showing actual Run output while session history is unavailable, not recorded conversation messages.
                Recorded messages replace this view when they become available.
              </p>
              <LiveRunLog key={`startup:${runId}`} runId={runId} initialLog={initialLog} isLive={isLive}
                historySync={historySync} outputFormat={outputFormat} refreshOnStatusChange={false} />
            </section>}
            {pinWindow?.hasMore && <button type="button" disabled={earlierLoading || pinLoading} onClick={() => void loadLaterPinnedMessages()}
              className="min-h-11 w-full py-2 text-xs text-neutral-500">Load later messages</button>}
          </div>}
          {data?.incompleteTail && <p role="status" className="text-xs text-neutral-500">Waiting for the current event to finish writing.</p>}
          {runError}
          {!lane && !usageInSidebar && sessionUsage}
          {lane && <>
            {signInCallout}
            <div className="work-paired-lane-footer" role="group" aria-label={`${laneLabel ?? pairedLaneInfo[lane.kind].label} session details`}>
              {sessionUsage}
              {queueItems && <details className="work-paired-resource" name={disclosureGroup}>
                <summary className="work-paired-resource-toggle" title={queueTitle}>
                  <ListPlus size={13} aria-hidden="true" /> Queue <span className="work-paired-count">{queuedCount}</span>
                </summary>
                <div className="work-paired-queue-preview text-xs">
                  <p className="font-medium text-neutral-400">Messages run in order</p>
                  {queueItems}
                </div>
              </details>}
              <ConversationPinsPanel disclosureGroup={disclosureGroup} />
            </div>
          </>}
          </>}
          {!lane && <form onSubmit={(event) => void send(event)} className={paired ? "work-conversation-composer work-paired-composer" : "work-conversation-composer border-t border-neutral-800 pt-2"}
            onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
            onDrop={(event) => {
              if (!event.dataTransfer.files.length) return;
              event.preventDefault();
              if (!sending && !frozenDraft) attachments.add([...event.dataTransfer.files]);
            }}>
            {paired ? <>
              <div className="work-paired-composer-header">
                <label htmlFor="session-follow-up" className="shrink-0 text-xs font-semibold text-neutral-100">
                  Follow Up<span className="sr-only"> to {pairTargetLabel}</span>
                </label>
                <PairedFollowUpTargets
                  view={pairedView}
                  slots={pairedDescriptors}
                  selectedKeys={selectedTargetKeys}
                  onToggleTarget={toggleFollowUpTarget}
                  controls={laneControls}
                  blockedReason={paired.sendBlockedReason}
                  locked={sending || frozenDraft}
                  hintId={pairedTargetsHintId}
                />
              </div>
              {pairedAuthenticationDraft && <p id={pairedAuthHintId} role="status" className="text-xs text-amber-300">
                Use SupportIQ sign-in in the CaseIQ pane. This command won&apos;t be sent.
              </p>}
            </> : <>
              {composerNotices}
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="session-follow-up" className="text-xs font-semibold text-neutral-300">
                  {steeringRequestState ? "Steering status / repair" : "Follow Up"}
                </label>
                <SessionExecutionControls
                  variant="bar"
                  engine={effectiveEngine}
                  baseline={sessionSettingsBaseline}
                  value={effectiveSessionSettings}
                  onChange={setSessionSettingsDraft}
                  onReset={() => setSessionSettingsDraft(null)}
                  disabled={sending || frozenDraft || steeringRequestState !== null}
                  steerable={canSteer}
                />
              </div>
            </>}
            <textarea id="session-follow-up" ref={textarea} value={draft} onChange={(event) => {
              updateDraft(event.target.value);
              rememberDraftSelection(event.currentTarget);
            }} onSelect={(event) => rememberDraftSelection(event.currentTarget)}
              onFocus={(event) => rememberDraftSelection(event.currentTarget)}
              onCompositionStart={() => setDraftComposing(true)} onCompositionEnd={() => setDraftComposing(false)}
              rows={2} maxLength={100000}
              aria-describedby={paired ? `${composerHelpId} ${pairedTargetsHintId}${pairedAuthenticationDraft ? ` ${pairedAuthHintId}` : ""}` : composerHelpId}
              placeholder={paired ? "Write a follow-up..." : isLive ? "Queue a follow-up for after the current Run..." : "Continue this conversation..."} disabled={sending || frozenDraft}
              onPaste={(event) => {
                const files = [...event.clipboardData.files];
                if (!files.length) return;
                event.preventDefault();
                attachments.add(files);
                const pastedText = event.clipboardData.getData("text/plain");
                if (pastedText) {
                  const { selectionStart, selectionEnd } = event.currentTarget;
                  const value = draftValue.current;
                  const next = value.slice(0, selectionStart) + pastedText + value.slice(selectionEnd);
                  if (next.length > 100000) {
                    setDraftInsertionError("The message would exceed the 100,000-character Prompt limit.");
                    return;
                  }
                  updateDraft(next);
                  const selection = { start: selectionStart + pastedText.length, end: selectionStart + pastedText.length };
                  draftSelection.current = selection;
                  pendingDraftSelection.current = selection;
                  setFocusRequest((current) => current + 1);
                }
              }}
              onKeyDown={(event) => handleConversationComposerKeyDown(event, () => submitButton.current?.click())}
              className="ui-input min-h-14 max-h-[min(32dvh,15rem)] w-full resize-none overflow-y-hidden px-3 py-2 text-sm leading-5" />
            {paired ? <>
              <div className="work-paired-compose-actions">
                {draftAttachments}
                <p id={composerHelpId} className="work-paired-compose-hint">Enter to send · Shift+Enter for a new line</p>
                {sendButton}
              </div>
              <PairedFollowUpReceipt receipt={pairedReceipt} onDismiss={() => {
                textarea.current?.focus({ preventScroll: true });
                setPairedReceipt(null);
              }} />
            </> : <>
            {draftAttachments}
            {draftInsertionError && <p role="alert" className="mt-1 text-xs text-red-400">{draftInsertionError}</p>}
            <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p id={composerHelpId} className="text-[11px] leading-5 text-neutral-500">{isLive && !steeringRequestState ? "Enter to queue" : "Enter to send"} · Shift+Enter for a new line</p>
                <p className="text-xs text-neutral-500" role="status">
                  {steeringUncertain
                    ? "Acceptance is uncertain. Retry only with this exact draft and request ID, or explicitly dismiss it after checking session history."
                    : isLive
                      ? canQueue
                        ? canSteer
                          ? "Queued messages run after earlier Runs finish. Steer now sends immediately; it does not undo work or guarantee that a running tool stops."
                          : "Queued messages run in order after the current Run finishes, including after a failure or cancellation."
                        : data?.queueBlockedReason ?? "Waiting for queue permissions..."
                      : canFollowUp ? "" : data?.blockedReason ?? (data?.terminalActive ? "Session open in Terminal" : "")}
                </p>
              </div>
              {sendButton}
              {canSteer && !frozenDraft && !steeringRequestState && <button type="button" onClick={() => void send(undefined, "steer")}
                disabled={sending || (!draft.trim() && !attachments.files.length) || conversationReadError !== null} className="ui-secondary-button">
                <Send size={14} aria-hidden="true" />Steer now
              </button>}
            </div>
            </>}
            {paired && draftInsertionError && <p role="alert" className="text-xs text-red-400">{draftInsertionError}</p>}
            {sendError && <p role="alert" className="mt-2 text-sm text-red-400">{sendError}</p>}
            {frozenDraft && !steeringUncertain && !steeringRequestState && <p role="status" className="mt-1 text-xs text-neutral-400">
              This draft is frozen until delivery is resolved. Retry uses the same message and attachment IDs.
            </p>}
            {steeringUncertain && <button type="button" className="mt-2 text-xs text-amber-400 underline"
              onClick={() => {
                setSteeringUncertain(null);
                steeringRequest.current = null;
                setSteeringRequestState(null);
                updateDraft("");
                attachments.clear(); setFrozenDraft(false); attempt.current = null;
                setSendError(null);
              }}>
              Dismiss this uncertain draft after checking session history
            </button>}
          </form>}
        </section>
        <FollowUpComposerContext.Provider value={secondaryComposerContext}>
          {panels.map((panel) => <section key={panel.id} id={`${panelPrefix}-panel-${panel.id}`} role="tabpanel"
            aria-labelledby={`${panelPrefix}-tab-${panel.id}`} hidden={activePanel !== panel.id} tabIndex={0} className="work-secondary-panel">
            {panel.content}
          </section>)}
        </FollowUpComposerContext.Provider>
        {!fileBrowser && !lane && <ConversationPinsPanel />}
      </WorkWorkspace>
    </div>
    </ConversationPinsProvider>
  );
}