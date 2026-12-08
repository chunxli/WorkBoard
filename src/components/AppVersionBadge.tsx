"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  GitCommitHorizontal,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import type { AppCommitInfo, AppUpdateState, AppVersionSnapshot } from "@/lib/app-update";

const ACTIVE_UPDATE_STATES = new Set<AppUpdateState>([
  "checking",
  "pulling",
  "installing",
  "building",
  "restarting",
]);

const MAX_RECONNECT_WAIT_MS = 6 * 60 * 1000;

function formatPhaseLabel(status: AppUpdateState | null | undefined, reconnecting: boolean): string {
  if (reconnecting) return "Restarting…";
  switch (status) {
    case "checking":
      return "Checking…";
    case "pulling":
      return "Pulling…";
    case "installing":
      return "Installing…";
    case "building":
      return "Building…";
    case "restarting":
      return "Restarting…";
    case "succeeded":
      return "Reloading…";
    default:
      return "Updating…";
  }
}

export default function AppVersionBadge({
  initialCommit,
}: {
  initialCommit: AppCommitInfo | null;
}) {
  const [snapshot, setSnapshot] = useState<AppVersionSnapshot | null>(null);
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const activeUpdateRef = useRef<{ id: string | null; fromSha: string | null; startedAt: number } | null>(null);

  const applySnapshot = useCallback((data: AppVersionSnapshot) => {
    setSnapshot(data);
    if (data.updateProgress && ACTIVE_UPDATE_STATES.has(data.updateProgress.status)) {
      if (!activeUpdateRef.current) {
        activeUpdateRef.current = {
          id: data.updateProgress.id,
          fromSha: data.updateProgress.fromCommit ?? data.runningCommit?.sha ?? null,
          startedAt: Date.now(),
        };
      }
      setUpdating(true);
    }
  }, []);

  const fetchStatus = useCallback(async (refresh = false) => {
    setChecking(true);
    try {
      const res = await fetch(`/api/app-update${refresh ? "?refresh=1" : ""}`, {
        cache: "no-store",
      });
      if (!res.ok) return null;
      const data = (await res.json()) as AppVersionSnapshot;
      applySnapshot(data);
      return data;
    } catch {
      return null;
    } finally {
      setChecking(false);
    }
  }, [applySnapshot]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/app-update", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as AppVersionSnapshot;
        if (!cancelled) applySnapshot(data);
      } catch {
        // Ignore transient initial check failures.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applySnapshot]);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!updating) return;
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      const ctx = activeUpdateRef.current;
      if (ctx && Date.now() - ctx.startedAt > MAX_RECONNECT_WAIT_MS) {
        setUpdating(false);
        setReconnecting(false);
        setActionError("Timed out waiting for Work Board to restart. Check data/app-update.log.");
        activeUpdateRef.current = null;
        return;
      }
      try {
        const res = await fetch("/api/app-update", { cache: "no-store" });
        if (!res.ok) {
          setReconnecting(true);
          return;
        }
        const data = (await res.json()) as AppVersionSnapshot;
        if (cancelled) return;
        setReconnecting(false);
        setSnapshot(data);
        const progress = data.updateProgress;
        const commitChanged = Boolean(
          ctx?.fromSha && data.runningCommit?.sha && data.runningCommit.sha !== ctx.fromSha,
        );
        const sameProgress = Boolean(ctx?.id && progress?.id === ctx.id);
        if (commitChanged || (sameProgress && progress?.status === "succeeded")) {
          setReloading(true);
          setUpdating(false);
          activeUpdateRef.current = null;
          setTimeout(() => {
            window.location.reload();
          }, 700);
          return;
        }
        if (sameProgress && progress?.status === "failed") {
          setUpdating(false);
          setActionError(progress.error ?? "Update failed. Inspect data/app-update.log.");
          activeUpdateRef.current = null;
        }
      } catch {
        // Expected while the old Next.js process stops and the new release builds/starts.
        if (!cancelled) setReconnecting(true);
      }
    };

    const interval = setInterval(() => {
      void poll();
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [updating]);

  async function handleStartUpdate() {
    setActionError(null);
    setUpdating(true);
    setReconnecting(false);
    const fromSha = snapshot?.runningCommit?.sha ?? initialCommit?.sha ?? null;
    activeUpdateRef.current = { id: null, fromSha, startedAt: Date.now() };
    try {
      const res = await fetch("/api/app-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; alreadyUpToDate?: boolean; progress?: AppVersionSnapshot["updateProgress"]; status?: AppVersionSnapshot; error?: string }
        | null;
      if (data?.status) setSnapshot(data.status);
      if (res.status === 202 && data?.progress) {
        activeUpdateRef.current = {
          id: data.progress.id,
          fromSha: data.progress.fromCommit ?? fromSha,
          startedAt: Date.now(),
        };
        return;
      }
      if (res.ok && data?.alreadyUpToDate) {
        setUpdating(false);
        activeUpdateRef.current = null;
        return;
      }
      setUpdating(false);
      activeUpdateRef.current = null;
      setActionError(data?.error ?? "Unable to start update.");
    } catch {
      // If the server already began restarting before the response completed, keep polling.
      setReconnecting(true);
    }
  }

  const runningCommit = snapshot?.runningCommit ?? initialCommit;
  const shortSha = runningCommit?.shortSha ?? "unknown";
  const updateAvailable = Boolean(snapshot?.updateAvailable);
  const behindCount = snapshot?.behindCount ?? 0;
  const activePhase = snapshot?.updateProgress?.status ?? null;
  const busy = updating || reloading;

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={
          busy
            ? `Work Board ${formatPhaseLabel(activePhase, reconnecting)}`
            : updateAvailable
              ? `Work Board commit ${shortSha} — update available`
              : `Work Board commit ${shortSha}`
        }
        title={
          runningCommit
            ? `Running commit ${runningCommit.shortSha}: ${runningCommit.subject}`
            : "App version & updates"
        }
        className={`inline-flex h-9 items-center gap-1.5 rounded-md border px-2.5 font-mono text-xs font-semibold transition-colors ${
          busy
            ? "border-emerald-600/70 bg-emerald-950/60 text-emerald-300"
            : updateAvailable
              ? "border-emerald-600/70 bg-emerald-950/50 text-emerald-300 hover:bg-emerald-900/60"
              : "border-neutral-700 bg-neutral-900 text-neutral-300 hover:border-neutral-600 hover:text-white"
        }`}
      >
        {busy ? (
          <LoaderCircle size={13} className="animate-spin text-emerald-400" aria-hidden="true" />
        ) : (
          <GitCommitHorizontal size={14} className="text-neutral-400" aria-hidden="true" />
        )}
        <span>{shortSha}</span>
        {busy ? (
          <span className="font-sans text-[11px] font-medium">
            {reloading ? "Reloading…" : formatPhaseLabel(activePhase, reconnecting)}
          </span>
        ) : updateAvailable ? (
          <span className="inline-flex items-center gap-1 rounded-sm bg-emerald-500/20 px-1.5 py-0.5 font-sans text-[10px] font-bold text-emerald-300">
            <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
            {behindCount > 0 ? `Update (${behindCount})` : "Restart"}
          </span>
        ) : null}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="App version and updates"
          className="absolute right-0 top-11 z-50 w-80 whitespace-normal rounded-lg border border-[var(--line)] bg-[var(--surface)] p-4 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-neutral-800 pb-2.5">
            <div>
              <p className="text-xs font-bold text-neutral-100">App Version</p>
              <p className="text-[11px] text-neutral-400">
                Branch <span className="font-mono text-neutral-200">{snapshot?.branch ?? "main"}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => void fetchStatus(true)}
              disabled={checking || busy}
              className="inline-flex items-center gap-1 rounded-md border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] font-semibold text-neutral-300 hover:border-neutral-600 hover:text-white disabled:opacity-50"
            >
              <RefreshCw size={11} className={checking ? "animate-spin" : ""} aria-hidden="true" />
              Check
            </button>
          </div>

          <div className="mt-3 space-y-2.5 text-xs">
            <div className="rounded-md border border-[var(--line)] bg-[var(--surface-raised)] p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-neutral-400">Current</span>
                <span className="font-mono font-bold text-neutral-100">{shortSha}</span>
              </div>
              {runningCommit?.subject && (
                <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-neutral-400">
                  {runningCommit.subject}
                </p>
              )}
            </div>

            {snapshot?.latestCommit && (
              <div className="rounded-md border border-[var(--line)] bg-[var(--surface-raised)] p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-neutral-400">Latest origin/main</span>
                  <span className="font-mono font-bold text-emerald-300">
                    {snapshot.latestCommit.shortSha}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-neutral-400">
                  {snapshot.latestCommit.subject}
                </p>
                <div className="mt-1.5 flex items-center gap-1.5 text-[11px]">
                  {updateAvailable ? (
                    <span className="font-semibold text-emerald-300">
                      {behindCount > 0
                        ? `${behindCount} newer commit${behindCount === 1 ? "" : "s"} available`
                        : "Newer commit on disk — restart needed"}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <CheckCircle2 size={12} aria-hidden="true" />
                      Up to date
                      {snapshot.aheadCount > 0 ? ` (ahead by ${snapshot.aheadCount})` : ""}
                    </span>
                  )}
                </div>
              </div>
            )}

            {snapshot?.checkError && (
              <p className="flex items-start gap-1.5 rounded-md border border-amber-800/60 bg-amber-950/40 p-2 text-[11px] text-amber-200">
                <AlertCircle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{snapshot.checkError}</span>
              </p>
            )}

            {busy && (
              <div className="flex items-start gap-2 rounded-md border border-emerald-800/60 bg-emerald-950/40 p-2.5 text-[11px] text-emerald-200">
                <LoaderCircle size={14} className="mt-0.5 shrink-0 animate-spin" aria-hidden="true" />
                <div>
                  <p className="font-semibold">
                    {reloading
                      ? "Update complete — reloading…"
                      : reconnecting
                        ? "Rebuilding & restarting Work Board…"
                        : snapshot?.updateProgress?.message ?? "Updating Work Board…"}
                  </p>
                  <p className="mt-0.5 text-[10px] text-emerald-300/80">
                    This page will automatically reload once the updated release is ready.
                  </p>
                </div>
              </div>
            )}

            {actionError && (
              <p className="flex items-start gap-1.5 rounded-md border border-red-800/70 bg-red-950/40 p-2 text-[11px] text-red-200">
                <AlertCircle size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{actionError}</span>
              </p>
            )}

            {!busy && updateAvailable && !snapshot?.canOneClickUpdate && snapshot?.cannotUpdateReason && (
              <p className="rounded-md border border-neutral-800 bg-neutral-950/50 p-2 text-[11px] text-neutral-400">
                {snapshot.cannotUpdateReason}
              </p>
            )}
          </div>

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-neutral-800 pt-3">
            <Link
              href="/settings#app-updates"
              onClick={() => setOpen(false)}
              className="text-[11px] font-semibold text-neutral-400 hover:text-neutral-200"
            >
              Update settings
            </Link>
            {updateAvailable && (
              <button
                type="button"
                onClick={() => void handleStartUpdate()}
                disabled={busy || !snapshot?.canOneClickUpdate}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-[var(--on-accent)] hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ArrowUpCircle size={14} aria-hidden="true" />
                {snapshot?.latestCommit
                  ? `Update to ${snapshot.latestCommit.shortSha}`
                  : "Update now"}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
