"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronDown, LoaderCircle, MessageSquareText, Play } from "lucide-react";
import PromptTemplatePicker from "@/components/PromptTemplatePicker";
import { isCaseIqConfigurationErrorMessage } from "@/lib/caseiq-options";

interface ConflictState {
  content: string;
  hash: string;
}

export default function PromptEditor({
  workId,
  promptFileName,
  initialContent,
  initialHash,
  defaultEngine,
  hasActiveConflict,
  archived,
  embedded = false,
  paired = false,
  canStartPair = false,
}: {
  workId: string;
  promptFileName: string;
  initialContent: string;
  initialHash: string;
  defaultEngine: "CLI" | "SDK" | "CASEIQ";
  hasActiveConflict: boolean;
  archived: boolean;
  embedded?: boolean;
  paired?: boolean;
  canStartPair?: boolean;
}) {
  const [content, setContent] = useState(initialContent);
  const [savedContent, setSavedContent] = useState(initialContent);
  const [state, setState] = useState<"saved" | "saving" | "error" | "conflict">("saved");
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [engineOverride, setEngineOverride] = useState<"CLI" | "SDK" | "CASEIQ" | null>(null);
  const [conflictMode, setConflictMode] = useState<"DIRECT" | "COPY_ON_CONFLICT">("DIRECT");
  const [starting, setStarting] = useState(false);
  const latestHashRef = useRef(initialHash);
  const latestContentRef = useRef(initialContent);
  const savedContentRef = useRef(initialContent);
  const latestRequestedContentRef = useRef<string | null>(null);
  const saveQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
  const engine = engineOverride ?? defaultEngine;

  const save = useCallback((nextContent: string, expectedHashOverride?: string): Promise<boolean> => {
    if (expectedHashOverride === undefined && latestRequestedContentRef.current === nextContent) {
      return saveQueueRef.current;
    }
    latestRequestedContentRef.current = nextContent;
    setState("saving");
    setMessage(null);
    const operation = saveQueueRef.current.catch(() => false).then(async () => {
      try {
        const response = await fetch(`/api/works/${workId}/prompt`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            content: nextContent,
            expectedHash: expectedHashOverride ?? latestHashRef.current,
          }),
        });
        const body = await response.json().catch(() => ({}));
        if (response.status === 409 && body.code === "prompt_conflict") {
          setConflict({ content: body.currentContent, hash: body.currentHash });
          setState("conflict");
          return false;
        }
        if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : "Save failed");
        latestHashRef.current = body.hash;
        setSavedContent(nextContent);
        savedContentRef.current = nextContent;
        setConflict(null);
        if (nextContent === latestContentRef.current) setState("saved");
        return true;
      } catch (reason) {
        if (latestRequestedContentRef.current === nextContent) {
          latestRequestedContentRef.current = null;
          setState("error");
          setMessage(reason instanceof Error ? reason.message : String(reason));
        }
        return false;
      }
    });
    saveQueueRef.current = operation;
    return operation;
  }, [workId]);

  async function startRun(startBoth = false) {
    setStarting(true);
    setMessage(null);
    try {
      if (content !== savedContent || state !== "saved") {
        const saved = await save(content);
        if (!saved) return;
      }
      const response = await fetch(`/api/works/${workId}/${startBoth ? "paired-sessions" : "run"}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(startBoth ? { action: "start" } : { engine, conflictMode }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof body.error === "string" ? body.error : "Failed to start Work");
      }
      window.location.href = `/work/${workId}`;
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setStarting(false);
    }
  }

  useEffect(() => {
    if (content === savedContent || content === latestRequestedContentRef.current || conflict) return;
    const timer = setTimeout(() => void save(content), 600);
    return () => clearTimeout(timer);
  }, [content, conflict, save, savedContent]);

  useEffect(() => {
    let mounted = true;
    const refreshPrompt = (event: Event) => {
      if ((event as CustomEvent<{ workId: string }>).detail?.workId !== workId) return;
      void (async () => {
        await saveQueueRef.current.catch(() => false);
        const response = await fetch(`/api/works/${workId}/prompt`, { cache: "no-store" });
        if (!response.ok) return;
        const updated = await response.json() as { content: string; hash: string };
        if (!mounted || typeof updated.content !== "string" || updated.hash === latestHashRef.current) return;
        if (latestContentRef.current !== savedContentRef.current) {
          setConflict(updated);
          setState("conflict");
          setMessage("Prompt was updated with a Follow Up. Your unsaved draft has been kept.");
          return;
        }
        latestHashRef.current = updated.hash;
        latestContentRef.current = updated.content;
        savedContentRef.current = updated.content;
        latestRequestedContentRef.current = null;
        setContent(updated.content);
        setSavedContent(updated.content);
        setConflict(null);
        setMessage(null);
        setState("saved");
      })().catch(() => {});
    };
    window.addEventListener("workboard:prompt-updated", refreshPrompt);
    return () => { mounted = false; window.removeEventListener("workboard:prompt-updated", refreshPrompt); };
  }, [workId]);

  const stateLabel =
    state === "saving" ? "Saving" : state === "saved" ? "Saved" : state === "conflict" ? "Conflict" : "Save failed";

  const Container = embedded ? "section" : "details";
  const Heading = embedded ? "div" : "summary";
  return (
    <Container className="ui-panel group overflow-hidden">
      <Heading className="flex list-none items-center justify-between gap-3 px-4 py-3.5 sm:px-5 [&::-webkit-details-marker]:hidden">
        <div className="flex items-center gap-3">
          <span className="grid size-8 place-items-center rounded-md bg-neutral-800 text-neutral-300">
            <MessageSquareText size={16} aria-hidden="true" />
          </span>
          <div>
          <h2 className="text-sm font-bold">Prompt</h2>
          <p className="font-mono text-xs text-neutral-500">{promptFileName}</p>
          </div>
        </div>
        <span className="flex items-center gap-3">
        <span
          aria-live="polite"
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-semibold uppercase ${
            state === "error" || state === "conflict"
              ? "border-amber-900 bg-amber-950/50 text-amber-300"
              : state === "saving"
                ? "border-blue-900 bg-blue-950/50 text-blue-300"
                : "border-emerald-900 bg-emerald-950/50 text-emerald-300"
          }`}
        >
          {state === "saving" ? (
            <LoaderCircle size={11} className="animate-spin" aria-hidden="true" />
          ) : state === "saved" ? (
            <Check size={11} aria-hidden="true" />
          ) : (
            <AlertTriangle size={11} aria-hidden="true" />
          )}
          {stateLabel}
        </span>
        {!embedded && <ChevronDown size={15} className="shrink-0 text-neutral-500 transition-transform group-open:rotate-180" aria-hidden="true" />}
        </span>
      </Heading>
      <div className="space-y-3 border-t border-neutral-800 p-4 sm:p-5">
      <PromptTemplatePicker
        value={content}
        onChange={(nextContent) => {
          latestContentRef.current = nextContent;
          setContent(nextContent);
        }}
      />
      <textarea
        value={content}
        onChange={(event) => {
          latestContentRef.current = event.target.value;
          setContent(event.target.value);
        }}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            void save(content);
          }
        }}
        rows={18}
        spellCheck={false}
        className="min-h-96 w-full resize-y rounded-md border border-neutral-700 bg-neutral-950/90 p-4 font-mono text-sm leading-6 text-neutral-200 shadow-inner shadow-black/25 focus:border-emerald-700"
      />
      {message && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-red-400">
          <span>{message}</span>
          {isCaseIqConfigurationErrorMessage(message) && (
            <Link
              href="/settings#caseiq-installation"
              className="rounded border border-emerald-700/70 bg-emerald-950/60 px-2 py-0.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-900/60"
            >
              Configure CaseIQ in Settings →
            </Link>
          )}
        </p>
      )}
      {conflict && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-800 bg-amber-950/30 p-3 text-sm">
          <span>PROMPT was changed outside Work Board.</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setContent(conflict.content);
                latestContentRef.current = conflict.content;
                setSavedContent(conflict.content);
                savedContentRef.current = conflict.content;
                latestHashRef.current = conflict.hash;
                latestRequestedContentRef.current = conflict.content;
                setConflict(null);
                setState("saved");
              }}
              className="rounded-md border border-amber-700 px-3 py-1.5 hover:bg-amber-900/50"
            >
              Reload disk version
            </button>
            <button
              type="button"
              onClick={() => void save(content, conflict.hash)}
              className="rounded-md bg-amber-400 px-3 py-1.5 font-bold text-[var(--on-accent)] hover:bg-amber-300"
            >
              Overwrite
            </button>
          </div>
        </div>
      )}
      {paired && <p className="text-xs text-neutral-400">Use Conversation to continue either Session. Editing this file does not change sent Prompts.</p>}
      {!archived && !paired && (
        <div className="flex flex-col justify-between gap-3 border-t border-neutral-800 pt-4 sm:flex-row sm:items-end">
          <div className="flex flex-wrap gap-3">
            <label className="text-xs text-neutral-500">
              Runtime
              <select
                aria-label="Runtime for this run"
                value={engine}
                onChange={(event) => setEngineOverride(event.target.value as "CLI" | "SDK" | "CASEIQ")}
                disabled={starting}
                className="ui-input mt-1.5 block px-3 py-2 text-sm"
              >
                <option value="CLI">Copilot CLI</option>
                <option value="SDK">Copilot SDK</option>
                <option value="CASEIQ">CaseIQ</option>
              </select>
            </label>
            {hasActiveConflict && (
              <label className="text-xs text-amber-400">
                Directory already active
                <select
                  value={conflictMode}
                  onChange={(event) =>
                    setConflictMode(event.target.value as "DIRECT" | "COPY_ON_CONFLICT")
                  }
                  className="mt-1.5 block min-h-10 rounded-md border border-amber-800 bg-neutral-950 px-3 py-2 text-sm text-white"
                >
                  <option value="DIRECT">Run here anyway</option>
                  <option value="COPY_ON_CONFLICT">Copy to numbered folder</option>
                </select>
              </label>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
          {canStartPair && <button type="button" onClick={() => void startRun(true)}
            disabled={starting || state === "conflict"} className="ui-secondary-button">Run Both Sessions</button>}
          <button
            type="button"
            onClick={() => void startRun()}
            disabled={starting || state === "conflict"}
            className="ui-primary-button px-5"
          >
            <Play size={15} fill="currentColor" aria-hidden="true" />
            {starting ? "Starting..." : "Run Work"}
          </button>
          </div>
        </div>
      )}
      </div>
    </Container>
  );
}