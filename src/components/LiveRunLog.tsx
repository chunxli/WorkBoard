"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { formatCopilotLogLines } from "@/lib/parse-copilot-json-line";

interface CopilotRunEvent {
  type: "line" | "exit" | "error";
  data?: string;
  code?: number | null;
  timedOut?: boolean;
  cancelled?: boolean;
  message?: string;
}

const MAX_VISIBLE_LOG_LINES = 2000;
const MAX_VISIBLE_LINE_CHARACTERS = 32 * 1024;

function splitVisibleLog(log: string): string[] {
  return log.split("\n").filter(Boolean).slice(-MAX_VISIBLE_LOG_LINES);
}

function mergePersistedWithBufferedLines(
  persisted: readonly string[],
  buffered: readonly string[],
): string[] {
  if (buffered.length === 0) return [...persisted];
  if (persisted.length === 0) return [...buffered];
  const maxOverlap = Math.min(persisted.length, buffered.length);
  let overlap = 0;
  for (let k = maxOverlap; k >= 1; k--) {
    let matches = true;
    for (let i = 0; i < k; i++) {
      if (persisted[persisted.length - k + i] !== buffered[i]) {
        matches = false;
        break;
      }
    }
    if (matches) {
      overlap = k;
      break;
    }
  }
  return [...persisted, ...buffered.slice(overlap)];
}

export default function LiveRunLog({
  runId,
  initialLog,
  isLive,
  historySync = false,
  outputFormat = "text",
  refreshOnStatusChange = true,
}: {
  runId: string;
  initialLog: string;
  isLive: boolean;
  historySync?: boolean;
  outputFormat?: "text" | "json";
  refreshOnStatusChange?: boolean;
}) {
  const [lines, setLines] = useState<string[]>(() => splitVisibleLog(initialLog));
  const [finished, setFinished] = useState(!isLive);
  const containerRef = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const visibleLines = useMemo(
    () => isLive || historySync ? lines : splitVisibleLog(initialLog),
    [isLive, historySync, lines, initialLog],
  );

  useEffect(() => {
    if (!isLive && !historySync) return;

    let source: EventSource | undefined;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let lastStatus = isLive ? "RUNNING" : "UNKNOWN";

    let sseHealthy = false;
    let catchUpInFlight = false;
    let catchUpPending = false;
    let bufferedSseLines: string[] = [];
    const syncLiveLog = async () => {
      if (stopped) return;
      if (catchUpInFlight) {
        catchUpPending = true;
        return;
      }
      catchUpInFlight = true;
      bufferedSseLines = [];
      try {
        const res = await fetch(`/api/runs/${runId}?view=live`);
        if (!res.ok) return;
        const data: { log?: string; status?: string } = await res.json();
        if (stopped) return;
        if (typeof data.log === "string") {
          const persisted = splitVisibleLog(data.log);
          const merged = mergePersistedWithBufferedLines(persisted, bufferedSseLines);
          setLines(merged.slice(-MAX_VISIBLE_LOG_LINES));
        }
        if (data.status && data.status !== lastStatus) {
          lastStatus = data.status;
          setFinished(data.status !== "PENDING" && data.status !== "RUNNING");
          if (refreshOnStatusChange) router.refresh();
        }
        if (data.status && data.status !== "PENDING" && data.status !== "RUNNING" && !(historySync && data.status === "UNKNOWN")) {
          stopped = true;
          sseHealthy = false;
          setFinished(true);
          source?.close();
          clearInterval(pollTimer);
          if (refreshOnStatusChange) router.refresh();
        }
      } catch {
        // Ignore transient fetch failures; the next tick will retry.
      } finally {
        bufferedSseLines = [];
        catchUpInFlight = false;
        if (catchUpPending && !stopped) {
          catchUpPending = false;
          void syncLiveLog();
        }
      }
    };

    function connect() {
      source = new EventSource(`/api/runs/${runId}/stream`);
      source.onopen = () => {
        // Sync immediately on open/reconnect, but keep polling active until the server confirms
        // attachment to a live emitter (PENDING runs may take up to 750ms to attach).
        void syncLiveLog();
      };
      source.addEventListener("attached", () => {
        if (stopped) return;
        sseHealthy = true;
        void syncLiveLog();
      });

      source.onmessage = (e) => {
        if (stopped) return;
        sseHealthy = true;
        const event: CopilotRunEvent = JSON.parse(e.data);
        if (event.type === "line" && event.data) {
          if (catchUpInFlight) bufferedSseLines.push(event.data);
          setLines((prev) => [...prev, event.data!].slice(-MAX_VISIBLE_LOG_LINES));
        } else if (event.type === "exit" || event.type === "error") {
          stopped = true;
          sseHealthy = false;
          setFinished(true);
          source?.close();
          if (refreshOnStatusChange) router.refresh();
        }
      };

      // A dropped connection (network blip, laptop sleep, etc.) isn't the same as the run
      // finishing — reconnect instead of leaving the UI stuck on "Live" forever.
      source.onerror = () => {
        sseHealthy = false;
        source?.close();
        if (!stopped) reconnectTimer = setTimeout(connect, 2000);
      };
    }

    if (!historySync) connect();

    // Safety net alongside SSE: periodically re-fetch the persisted log and status when
    // historySync is active or SSE is disconnected/reconnecting. While SSE is open and healthy,
    // skip redundant full-tail HTTP polls every 4s.
    const pollTimer = setInterval(() => {
      if (stopped || (!historySync && sseHealthy)) return;
      void syncLiveLog();
    }, 4000);

    return () => {
      stopped = true;
      clearTimeout(reconnectTimer);
      clearInterval(pollTimer);
      source?.close();
    };
  }, [runId, isLive, historySync, refreshOnStatusChange, router]);


  useEffect(() => {
    containerRef.current?.scrollTo({ top: containerRef.current.scrollHeight });
  }, [visibleLines]);

  const displayLines = formatCopilotLogLines(visibleLines, outputFormat).map((line) =>
    line.length > MAX_VISIBLE_LINE_CHARACTERS
      ? `${line.slice(0, MAX_VISIBLE_LINE_CHARACTERS)}\n[Entry truncated. Download stdout.log for the complete output.]`
      : line
  );

  return (
    <div>
      {isLive && !finished && (
        <p className="mb-2 inline-flex items-center gap-2 font-mono text-[10px] font-semibold uppercase text-emerald-300">
          <span className="relative flex size-1.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
          </span>
          Live output
        </p>
      )}
      <div
        ref={containerRef}
        className="max-h-[500px] overflow-y-auto rounded-lg border border-neutral-800 bg-[var(--terminal-background)] p-4 font-mono text-xs leading-5 text-neutral-300 shadow-inner shadow-black/10"
      >
        {displayLines.length === 0 && <p className="text-neutral-500">Waiting for output...</p>}
        {displayLines.map((line, i) => (
          <div key={i} className="whitespace-pre-wrap break-all">
            {line}
          </div>
        ))}
      </div>
    </div>
  );
}
