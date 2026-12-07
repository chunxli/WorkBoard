"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUpCircle,
  CheckCircle2,
  GitBranch,
  GitCommitHorizontal,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import type { AppUpdateState, AppVersionSnapshot } from "@/lib/app-update";

const ACTIVE_UPDATE_STATES = new Set<AppUpdateState>([
  "checking",
  "pulling",
  "installing",
  "building",
  "restarting",
]);

const MAX_RECONNECT_WAIT_MS = 6 * 60 * 1000;

export default function AppUpdateSettings() {
  const [snapshot, setSnapshot] = useState<AppVersionSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeUpdateRef = useRef<{ id: string | null; fromSha: string | null; startedAt: number } | null>(null);

  const applySnapshot = useCallback((data: AppVersionSnapshot) => {
    setSnapshot(data);
    setError(null);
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

  const loadStatus = useCallback(async (refresh = false) => {
    setChecking(true);
    try {
      const res = await fetch(`/api/app-update${refresh ? "?refresh=1" : ""}`, { cache: "no-store" });
      if (!res.ok) {
        setError("Could not read app version status.");
        return;
      }
      const data = (await res.json()) as AppVersionSnapshot;
      applySnapshot(data);
    } catch {
      setError("Could not contact the local Work Board server.");
    } finally {
      setLoading(false);
      setChecking(false);
    }
  }, [applySnapshot]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/app-update", { cache: "no-store" });
        if (cancelled) return;
        if (!res.ok) {
          setError("Could not read app version status.");
          return;
        }
        const data = (await res.json()) as AppVersionSnapshot;
        if (!cancelled) applySnapshot(data);
      } catch {
        if (!cancelled) setError("Could not contact the local Work Board server.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applySnapshot]);

  useEffect(() => {
    if (!updating) return;
    let cancelled = false;
    const poll = async () => {
      if (cancelled) return;
      const ctx = activeUpdateRef.current;
      if (ctx && Date.now() - ctx.startedAt > MAX_RECONNECT_WAIT_MS) {
        setUpdating(false);
        setReconnecting(false);
        setError("Timed out waiting for Work Board to finish restarting. Check data/app-update.log.");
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
          setError(progress.error ?? "Update failed. Check data/app-update.log.");
          activeUpdateRef.current = null;
        }
      } catch {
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

  async function handleUpdate() {
    setError(null);
    setUpdating(true);
    setReconnecting(false);
    const fromSha = snapshot?.runningCommit?.sha ?? null;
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
      setError(data?.error ?? "Unable to start app update.");
    } catch {
      setReconnecting(true);
    }
  }

  const busy = updating || reloading;

  if (loading && !snapshot) {
    return (
      <div className="ui-panel flex items-center gap-2 p-4 text-sm text-neutral-400">
        <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
        Checking current app commit and origin/main…
      </div>
    );
  }

  return (
    <div className="ui-panel space-y-4 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-sm border border-neutral-700 bg-neutral-900 px-2 py-0.5 font-mono text-xs font-bold text-neutral-100">
              <GitCommitHorizontal size={13} aria-hidden="true" />
              {snapshot?.runningCommit?.shortSha ?? "unknown"}
            </span>
            {snapshot?.branch && (
              <span className="inline-flex items-center gap-1 rounded-sm border border-neutral-800 bg-neutral-950 px-2 py-0.5 font-mono text-[11px] text-neutral-400">
                <GitBranch size={11} aria-hidden="true" />
                {snapshot.branch}
              </span>
            )}
            {snapshot?.updateAvailable ? (
              <span className="rounded-sm border border-emerald-700/70 bg-emerald-950/60 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                {snapshot.behindCount > 0
                  ? `${snapshot.behindCount} commit${snapshot.behindCount === 1 ? "" : "s"} behind origin/main`
                  : "Restart required for disk commit"}
              </span>
            ) : snapshot?.latestCommit ? (
              <span className="inline-flex items-center gap-1 rounded-sm border border-emerald-800/50 bg-emerald-950/30 px-2 py-0.5 text-[11px] font-semibold text-emerald-400">
                <CheckCircle2 size={12} aria-hidden="true" />
                Up to date with origin/main
              </span>
            ) : null}
          </div>
          {snapshot?.runningCommit && (
            <p className="text-xs text-neutral-400">
              {snapshot.runningCommit.subject}{" "}
              <span className="text-neutral-500">
                ({new Date(snapshot.runningCommit.committedAt).toLocaleString()})
              </span>
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadStatus(true)}
            disabled={checking || busy}
            className="inline-flex items-center gap-1.5 rounded-md border border-neutral-700 bg-neutral-900 px-3 py-1.5 text-xs font-semibold text-neutral-200 hover:border-neutral-600 hover:text-white disabled:opacity-50"
          >
            <RefreshCw size={13} className={checking ? "animate-spin" : ""} aria-hidden="true" />
            Check for updates
          </button>
          {snapshot?.updateAvailable && (
            <button
              type="button"
              onClick={() => void handleUpdate()}
              disabled={busy || !snapshot.canOneClickUpdate}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-[var(--on-accent)] hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <ArrowUpCircle size={14} aria-hidden="true" />
              )}
              {snapshot.latestCommit
                ? `Update to ${snapshot.latestCommit.shortSha}`
                : "Update to latest main"}
            </button>
          )}
        </div>
      </div>

      {snapshot?.latestCommit && snapshot.updateAvailable && (
        <div className="rounded-md border border-neutral-800 bg-neutral-950/60 p-3 text-xs">
          <p className="font-semibold text-neutral-300">
            Latest <span className="font-mono text-emerald-300">origin/main</span>:{" "}
            <span className="font-mono text-emerald-300">{snapshot.latestCommit.shortSha}</span>
          </p>
          <p className="mt-1 text-neutral-400">
            {snapshot.latestCommit.subject}{" "}
            <span className="text-neutral-500">
              ({new Date(snapshot.latestCommit.committedAt).toLocaleString()})
            </span>
          </p>
        </div>
      )}

      {busy && (
        <div className="flex items-start gap-2.5 rounded-md border border-emerald-800/60 bg-emerald-950/40 p-3 text-xs text-emerald-200">
          <LoaderCircle size={15} className="mt-0.5 shrink-0 animate-spin" aria-hidden="true" />
          <div>
            <p className="font-semibold">
              {reloading
                ? "Updated successfully — reloading Work Board…"
                : reconnecting
                  ? "Rebuilding and restarting Work Board in the background…"
                  : snapshot?.updateProgress?.message ?? "Updating Work Board…"}
            </p>
            <p className="mt-1 text-[11px] text-emerald-300/80">
              Fast-forwarding main, installing updated dependencies when needed, running Prisma migrations, rebuilding, and restarting the managed background service.
            </p>
          </div>
        </div>
      )}

      {(error || snapshot?.checkError) && (
        <div className="flex items-start gap-2 rounded-md border border-red-800/60 bg-red-950/40 p-3 text-xs text-red-200">
          <AlertCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{error ?? snapshot?.checkError}</span>
        </div>
      )}

      {!busy && snapshot?.updateAvailable && !snapshot.canOneClickUpdate && snapshot.cannotUpdateReason && (
        <div className="rounded-md border border-amber-800/50 bg-amber-950/30 p-3 text-xs text-amber-200">
          {snapshot.cannotUpdateReason}
        </div>
      )}

      <dl className="grid gap-3 border-t border-neutral-800 pt-3 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-neutral-500">Background service</dt>
          <dd className="mt-0.5 font-medium text-neutral-200">
            {snapshot?.managedBackgroundRunning ? "Managed (one-click ready)" : "Unmanaged / dev"}
          </dd>
        </div>
        <div>
          <dt className="text-neutral-500">Working tree</dt>
          <dd className="mt-0.5 font-medium text-neutral-200">
            {snapshot?.dirtyTracked ? "Uncommitted tracked changes" : "Clean"}
          </dd>
        </div>
        <div>
          <dt className="text-neutral-500">Last checked</dt>
          <dd className="mt-0.5 font-medium text-neutral-200">
            {snapshot?.checkedAt ? new Date(snapshot.checkedAt).toLocaleTimeString() : "Not checked yet"}
          </dd>
        </div>
      </dl>

      {snapshot?.updateProgress && !busy && snapshot.updateProgress.finishedAt && (
        <p className="text-[11px] text-neutral-500">
          Last update ({new Date(snapshot.updateProgress.finishedAt).toLocaleString()}):{" "}
          <span className={snapshot.updateProgress.status === "failed" ? "text-red-300" : "text-emerald-400"}>
            {snapshot.updateProgress.status === "failed"
              ? snapshot.updateProgress.error ?? "Failed"
              : snapshot.updateProgress.message ?? "Succeeded"}
          </span>
        </p>
      )}
    </div>
  );
}
