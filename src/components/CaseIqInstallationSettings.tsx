"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FolderOpen,
  LoaderCircle,
  RefreshCw,
  Save,
  Trash2,
} from "lucide-react";
import FolderBrowserModal from "@/components/FolderBrowserModal";
import {
  caseIqHostInstallationSchema,
  type CaseIqHostInstallationStatus,
} from "@/lib/caseiq-options";

export default function CaseIqInstallationSettings({
  variant = "settings",
  initialStatus,
  onSaved,
}: {
  variant?: "settings" | "inline";
  initialStatus?: CaseIqHostInstallationStatus | null;
  onSaved?: (status: CaseIqHostInstallationStatus) => void;
}) {
  const [status, setStatus] = useState<CaseIqHostInstallationStatus | null>(initialStatus ?? null);
  const [rootInput, setRootInput] = useState(initialStatus?.root ?? "");
  const [loading, setLoading] = useState(!initialStatus);
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const rootDirtyRef = useRef(false);

  const fetchStatus = useCallback(async (syncInput = false) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/caseiq/installation", { cache: "no-store" });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message =
          body !== null && typeof body === "object" && "error" in body && typeof body.error === "string"
            ? body.error
            : "Could not inspect CaseIQ installation status.";
        throw new Error(message);
      }
      const parsed = caseIqHostInstallationSchema.safeParse(body);
      if (!parsed.success) throw new Error("Received an invalid CaseIQ installation response.");
      setStatus(parsed.data);
      if (syncInput || !rootDirtyRef.current) {
        setRootInput(parsed.data.root ?? "");
      }
      return parsed.data;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not inspect CaseIQ installation status.");
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialStatus) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/caseiq/installation", { cache: "no-store" });
        const body: unknown = await res.json().catch(() => null);
        if (cancelled) return;
        if (!res.ok) {
          const message =
            body !== null && typeof body === "object" && "error" in body && typeof body.error === "string"
              ? body.error
              : "Could not inspect CaseIQ installation status.";
          setError(message);
          return;
        }
        const parsed = caseIqHostInstallationSchema.safeParse(body);
        if (!parsed.success) {
          setError("Received an invalid CaseIQ installation response.");
          return;
        }
        setStatus(parsed.data);
        if (!rootDirtyRef.current) setRootInput(parsed.data.root ?? "");
      } catch {
        if (!cancelled) setError("Could not inspect CaseIQ installation status.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialStatus]);

  async function handleSave(event?: React.FormEvent) {
    event?.preventDefault();
    const trimmed = rootInput.trim();
    if (!trimmed) {
      setError("Select or enter the absolute path to your local CaseIQ repository folder.");
      return;
    }
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/caseiq/installation", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ root: trimmed }),
      });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message =
          body !== null && typeof body === "object" && "error" in body && typeof body.error === "string"
            ? body.error
            : "Could not verify or save the CaseIQ installation path.";
        throw new Error(message);
      }
      const parsed = caseIqHostInstallationSchema.safeParse(body);
      if (!parsed.success) throw new Error("CaseIQ save response was invalid.");
      rootDirtyRef.current = false;
      setStatus(parsed.data);
      setRootInput(parsed.data.root ?? trimmed);
      setNotice("CaseIQ installation verified and saved. Ready to use immediately (no restart required).");
      onSaved?.(parsed.data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not verify or save the CaseIQ installation path.");
    } finally {
      setSaving(false);
    }
  }

  async function handleClear() {
    setClearing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/caseiq/installation", { method: "DELETE" });
      const body: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const message =
          body !== null && typeof body === "object" && "error" in body && typeof body.error === "string"
            ? body.error
            : "Could not clear the saved CaseIQ installation.";
        throw new Error(message);
      }
      const parsed = caseIqHostInstallationSchema.safeParse(body);
      if (!parsed.success) throw new Error("CaseIQ clear response was invalid.");
      rootDirtyRef.current = false;
      setStatus(parsed.data);
      setRootInput("");
      setNotice("Saved CaseIQ installation path cleared.");
      onSaved?.(parsed.data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not clear the saved CaseIQ installation.");
    } finally {
      setClearing(false);
    }
  }

  const isInline = variant === "inline";
  const busy = loading || saving || clearing;
  const ready = Boolean(status?.launchable && status?.webExecutionSupported);
  const canEdit = Boolean(status?.editableInUi);

  const formContent = (
    <div className={isInline ? "space-y-3" : "ui-panel min-w-0 space-y-4 p-4 sm:p-5"}>
      {!isInline && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {loading && !status ? (
                <span className="inline-flex items-center gap-1.5 text-xs text-neutral-400">
                  <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
                  Checking local CaseIQ installation…
                </span>
              ) : ready ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-700/70 bg-emerald-950/60 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                  <CheckCircle2 size={13} aria-hidden="true" />
                  Configured &amp; ready
                </span>
              ) : status?.configured ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-700/70 bg-amber-950/60 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                  <AlertTriangle size={13} aria-hidden="true" />
                  Needs attention
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-700/70 bg-amber-950/60 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                  <AlertTriangle size={13} aria-hidden="true" />
                  Not configured on this host
                </span>
              )}
              {status?.source === "env" && (
                <span className="rounded-sm border border-neutral-700 bg-neutral-900 px-2 py-0.5 font-mono text-[10px] text-neutral-400">
                  via WORKBOARD_CASEIQ_ROOT
                </span>
              )}
              {status?.source === "file" && (
                <span className="rounded-sm border border-neutral-700 bg-neutral-900 px-2 py-0.5 font-mono text-[10px] text-neutral-400">
                  via data/caseiq/installation.json
                </span>
              )}
            </div>
            <p className="text-xs leading-5 text-neutral-400">
              Select the local CaseIQ Git repository root (containing{" "}
              <code className="font-mono text-neutral-300">caseiq.ps1</code> and{" "}
              <code className="font-mono text-neutral-300">support-packs/platform/pack.yaml</code>).
              Requires Windows, PowerShell 7 (<code className="font-mono text-neutral-300">pwsh.exe</code>),
              GitHub CLI (<code className="font-mono text-neutral-300">gh.exe</code>), and Copilot CLI.
              Changes apply immediately without restarting Work Board.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/docs/caseiq#安装注册与部署"
              className="ui-subtle-button text-xs"
            >
              <BookOpen size={13} aria-hidden="true" />
              Setup guide
            </Link>
            <button
              type="button"
              onClick={() => void fetchStatus(true)}
              disabled={busy}
              className="ui-subtle-button text-xs"
            >
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} aria-hidden="true" />
              Refresh
            </button>
          </div>
        </div>
      )}

      {status?.source === "env" && (
        <div className="rounded-md border border-neutral-800 bg-neutral-950/60 p-3 text-xs text-neutral-300">
          <p className="font-semibold text-neutral-200">
            Managed by environment variable <code className="font-mono">WORKBOARD_CASEIQ_ROOT</code>
          </p>
          {status.root && (
            <p className="mt-1 break-all font-mono text-[11px] text-neutral-400">{status.root}</p>
          )}
          <p className="mt-1 text-neutral-500">
            To manage this path from the Settings UI instead, remove{" "}
            <code className="font-mono">WORKBOARD_CASEIQ_ROOT</code> from{" "}
            <code className="font-mono">.env</code> and restart Work Board.
          </p>
        </div>
      )}

      {canEdit && (
        <div className="space-y-2.5">
          <label className="block text-xs font-semibold text-neutral-300">
            Local CaseIQ folder path
            <div className="mt-1.5 flex flex-wrap gap-2">
              <input
                type="text"
                value={rootInput}
                onChange={(event) => {
                  rootDirtyRef.current = true;
                  setRootInput(event.target.value);
                  setError(null);
                  setNotice(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void handleSave();
                  }
                }}
                placeholder="C:\Users\...\CaseIQ"
                disabled={busy}
                className="ui-input min-w-[14rem] flex-1 px-3 py-1.5 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => setBrowsing(true)}
                disabled={busy}
                className="ui-secondary-button min-h-9 px-3 py-1.5 text-xs font-semibold"
              >
                <FolderOpen size={14} aria-hidden="true" />
                Browse…
              </button>
              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={busy || !rootInput.trim()}
                className="ui-primary-button min-h-9 px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {saving ? (
                  <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Save size={13} aria-hidden="true" />
                )}
                {saving ? "Verifying…" : "Verify & Save"}
              </button>
              {status?.source === "file" && !isInline && (
                <button
                  type="button"
                  onClick={() => void handleClear()}
                  disabled={busy}
                  className="ui-subtle-button min-h-9 px-3 py-1.5 text-xs text-red-300 hover:text-red-200"
                >
                  <Trash2 size={13} aria-hidden="true" />
                  {clearing ? "Clearing…" : "Clear"}
                </button>
              )}
            </div>
          </label>
          {isInline && (
            <p className="text-[11px] leading-5 text-neutral-400">
              Choose the root folder of your local CaseIQ Git checkout (containing{" "}
              <code className="font-mono">caseiq.ps1</code>). Saved to{" "}
              <code className="font-mono">data/caseiq/installation.json</code> and applied immediately.
            </p>
          )}
        </div>
      )}

      {!status?.availableOnHost && status && !loading && (
        <p className="text-xs text-neutral-400">
          CaseIQ installation can only be configured directly on the local Windows execution host.
        </p>
      )}

      {status?.launchable && (
        <dl className="grid gap-3 rounded-md border border-neutral-800 bg-neutral-950/50 p-3 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-neutral-500">CaseIQ commit</dt>
            <dd className="mt-0.5 font-mono text-neutral-200">
              {status.sourceCommit?.slice(0, 8) ?? "—"}
              {status.sourceBranch ? ` (${status.sourceBranch})` : ""}
            </dd>
          </div>
          <div>
            <dt className="text-neutral-500">Support packs</dt>
            <dd className="mt-0.5 font-medium text-neutral-200">{status.packCount} verified</dd>
          </div>
          <div>
            <dt className="text-neutral-500">Copilot CLI</dt>
            <dd className="mt-0.5 font-mono text-neutral-200">{status.nativeVersion ?? "—"}</dd>
          </div>
          <div>
            <dt className="text-neutral-500">PowerShell 7</dt>
            <dd className={`mt-0.5 font-medium ${status.webExecutionSupported ? "text-emerald-400" : "text-amber-300"}`}>
              {status.webExecutionSupported ? "Ready (pwsh 7+)" : "Required for web runs"}
            </dd>
          </div>
        </dl>
      )}

      {!isInline && status?.reason && !error && (
        <p role="status" className="rounded-md border border-amber-800/60 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          {status.reason}
        </p>
      )}

      {status?.warnings.map((warning) => (
        <p role="status" key={warning} className="text-xs text-amber-300">
          {warning}
        </p>
      ))}

      {error && (
        <p role="alert" className="rounded-md border border-red-900/60 bg-red-950/30 px-3 py-2 text-xs text-red-300">
          {error}
        </p>
      )}

      {notice && (
        <p role="status" className="rounded-md border border-emerald-800/60 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-300">
          {notice}
        </p>
      )}

      {browsing && (
        <FolderBrowserModal
          initialPath={rootInput}
          onClose={() => setBrowsing(false)}
          onSelect={(selectedPath) => {
            rootDirtyRef.current = true;
            setRootInput(selectedPath);
            setError(null);
            setNotice(null);
            setBrowsing(false);
          }}
        />
      )}
    </div>
  );

  return formContent;
}
