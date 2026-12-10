"use client";

import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  ArrowUp,
  Bookmark,
  BookmarkMinus,
  BookmarkPlus,
  Check,
  ChevronRight,
  ExternalLink,
  Folder,
  FolderPlus,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import CreateFolderControl from "@/components/CreateFolderControl";

export interface RootDirectoryOption {
  id: string;
  label: string;
  path: string;
  builtIn: boolean;
}

interface DirectoryEntry {
  name: string;
  path: string;
}

const browseResponseSchema = z.object({
  current: z.string(),
  parent: z.string().nullable(),
  entries: z.array(z.object({ name: z.string(), path: z.string() })),
});

function comparablePath(value: string): string {
  const trimmed = value.trim().replace(/[\\/]+$/, "");
  return /^[a-z]:/i.test(trimmed) || trimmed.startsWith("\\\\")
    ? trimmed.toLowerCase()
    : trimmed;
}

function directoryName(value: string): string {
  return value.trim().split(/[\\/]/).filter(Boolean).pop() ?? "Root";
}

export default function RootDirectoryPicker({
  userId,
  initialRoots,
  selectedPath,
  browseTarget,
  canOpenExplorer,
  onBrowse,
  onSelect,
}: {
  userId: string;
  initialRoots: RootDirectoryOption[];
  selectedPath: string;
  browseTarget?: { path: string; nonce: number } | null;
  canOpenExplorer: boolean;
  onBrowse?: () => void;
  onSelect: (path: string) => void;
}) {
  const [roots, setRoots] = useState(initialRoots);
  const [rootPath, setRootPath] = useState("");
  const [browsePath, setBrowsePath] = useState("");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(true);
  const browseRequest = useRef(0);
  const restoredPreference = useRef<string | null>(null);
  const lastHandledBrowseNonce = useRef(0);
  const preferenceKey = `workboard:last-root:${userId}`;
  const selectedRoot = roots.find((root) => root.path === rootPath) ?? null;
  const isCustomBrowsedPath = Boolean(
    browsePath &&
    !roots.some((root) => comparablePath(root.path) === comparablePath(browsePath)) &&
    comparablePath(browsePath) !== comparablePath(rootPath) &&
    !comparablePath(browsePath).startsWith(`${comparablePath(rootPath)}${browsePath.includes("\\") ? "\\" : "/"}`),
  );
  const dropdownValue = isCustomBrowsedPath ? browsePath : rootPath;
  const shortcutPath = selectedPath.trim() || browsePath;
  const shortcutAlreadySaved = roots.some(
    (root) => comparablePath(root.path) === comparablePath(shortcutPath)
  );

  function navigateBrowser(nextPath: string) {
    browseRequest.current += 1;
    setBrowsePath(nextPath);
    setRefreshKey((current) => current + 1);
    setEntries([]);
    setParentPath(null);
    setError(null);
    setLoading(Boolean(nextPath));
  }

  function selectRoot(nextPath: string) {
    setRootPath(nextPath);
    navigateBrowser(nextPath);
    setCreatingFolder(false);
    try {
      if (nextPath) window.localStorage.setItem(preferenceKey, nextPath);
      else window.localStorage.removeItem(preferenceKey);
      setPreferenceError(null);
    } catch (reason) {
      setPreferenceError(`Cannot remember the selected folder: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }

  useEffect(() => {
    if (restoredPreference.current === preferenceKey) return;
    const timer = setTimeout(() => {
      let nextPath = initialRoots[0]?.path ?? "";
      try {
        const remembered = window.localStorage.getItem(preferenceKey);
        const match = initialRoots.find((root) => root.path === remembered);
        if (match) nextPath = match.path;
        else if (remembered !== null) window.localStorage.removeItem(preferenceKey);
        setPreferenceError(null);
      } catch (reason) {
        setPreferenceError(`Cannot restore the last selected folder: ${reason instanceof Error ? reason.message : String(reason)}`);
      }
      restoredPreference.current = preferenceKey;
      browseRequest.current += 1;
      setRoots(initialRoots);
      setRootPath(nextPath);
      setBrowsePath(nextPath);
      setEntries([]);
      setParentPath(null);
      setError(null);
      setLoading(Boolean(nextPath));
      setRestoring(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [initialRoots, preferenceKey]);

  useEffect(() => {
    if (!browsePath) {
      return;
    }
    const requestId = ++browseRequest.current;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      void fetch(`/api/fs/browse?path=${encodeURIComponent(browsePath)}`, {
        signal: controller.signal,
        cache: "no-store",
      })
        .then(async (response) => {
          const body: unknown = await response.json();
          if (controller.signal.aborted || requestId !== browseRequest.current) return;
          if (!response.ok) {
            const failure = z.object({ error: z.string() }).safeParse(body);
            throw new Error(failure.success ? failure.data.error : "Failed to list directory");
          }
          const parsed = browseResponseSchema.safeParse(body);
          if (!parsed.success) throw new Error("The server returned invalid directory contents.");
          setEntries(parsed.data.entries);
          setParentPath(parsed.data.parent);
        })
        .catch((reason) => {
          if (controller.signal.aborted || requestId !== browseRequest.current) return;
          const message = reason instanceof Error ? reason.message : String(reason);
          setEntries([]);
          setParentPath(null);
          setError(message);
        })
        .finally(() => {
          if (!controller.signal.aborted && requestId === browseRequest.current) setLoading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [browsePath, refreshKey]);

  useEffect(() => {
    if (!browseTarget || browseTarget.nonce === lastHandledBrowseNonce.current) return;
    const targetPath = browseTarget.path.trim();
    if (!targetPath) return;
    const timer = setTimeout(() => {
      if (browseTarget.nonce === lastHandledBrowseNonce.current) return;
      lastHandledBrowseNonce.current = browseTarget.nonce;
      const matchedRoot = roots.find((root) => comparablePath(root.path) === comparablePath(targetPath));
      if (matchedRoot) {
        setRootPath(matchedRoot.path);
      }
      navigateBrowser(targetPath);
      setCreatingFolder(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [browseTarget, roots]);

  async function openExplorer(path: string) {
    setOpeningPath(path);
    setError(null);
    try {
      const response = await fetch("/api/fs/open-explorer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof body.error === "string" ? body.error : "Failed to open Explorer");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setOpeningPath(null);
    }
  }

  async function saveCurrentRoot() {
    if (!shortcutPath) {
      setError("Select a directory first");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/work-path-shortcuts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: directoryName(shortcutPath),
          rootPath: shortcutPath,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof body.error === "string" ? body.error : "Failed to save root");
      }
      const saved: RootDirectoryOption = {
        id: body.id,
        label: body.label,
        path: body.rootPath,
        builtIn: false,
      };
      setRoots((current) => [saved, ...current]);
      selectRoot(saved.path);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  async function removeRoot() {
    if (!selectedRoot || selectedRoot.builtIn) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/work-path-shortcuts/${selectedRoot.id}`, {
        method: "DELETE",
      });
      if (!response.ok) throw new Error("Failed to remove root");
      const remaining = roots.filter((root) => root.id !== selectedRoot.id);
      setRoots(remaining);
      const nextRootPath = remaining[0]?.path ?? "";
      selectRoot(nextRootPath);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md border border-neutral-800 bg-neutral-950/35">
      <div className="shrink-0 space-y-2 border-b border-neutral-800 px-2.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-neutral-400">
            <Bookmark size={13} className="text-emerald-400" aria-hidden="true" />
            Work root directory
          </span>
          <span className="text-[11px] text-neutral-500">Parent folder of your Works</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <select
            aria-label="Common root directory"
            value={dropdownValue}
            disabled={restoring}
            onChange={(event) => selectRoot(event.target.value)}
            className="min-h-8 min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-2 text-xs font-medium text-neutral-200"
          >
            {isCustomBrowsedPath && (
              <option value={browsePath}>{directoryName(browsePath)} (browsed)</option>
            )}
            {roots.map((root) => (
              <option key={root.id} value={root.path}>{root.label}</option>
            ))}
          </select>
          {onBrowse && (
            <button
              type="button"
              onClick={onBrowse}
              title="Browse any folder on this machine"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded border border-neutral-700 bg-neutral-800 px-2.5 text-xs font-medium text-neutral-200 hover:border-neutral-600 hover:bg-neutral-700"
            >
              <Folder size={13} aria-hidden="true" />
              Browse
            </button>
          )}
          {!isCustomBrowsedPath && selectedRoot && !selectedRoot.builtIn && (
            <button
              type="button"
              onClick={() => void removeRoot()}
              disabled={saving}
              aria-label="Remove common root"
              title="Unpin from Work root directories (does not delete files on disk)"
              className="grid size-8 shrink-0 place-items-center rounded text-neutral-500 hover:bg-red-950/60 hover:text-red-300 disabled:opacity-40"
            >
              <BookmarkMinus size={14} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            onClick={() => void saveCurrentRoot()}
            disabled={saving || !shortcutPath || shortcutAlreadySaved}
            aria-label="Add selected folder as common root"
            title={
              shortcutAlreadySaved
                ? "This folder is already pinned as a Work root directory"
                : shortcutPath
                  ? `Pin "${directoryName(shortcutPath)}" as a Work root directory`
                  : "Select a folder first to pin it as a Work root directory"
            }
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded border border-neutral-700 bg-neutral-800 px-2 text-[11px] font-medium text-neutral-200 hover:bg-neutral-700 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
          >
            {saving ? (
              <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
            ) : (
              <BookmarkPlus size={13} aria-hidden="true" />
            )}
            <span>{shortcutAlreadySaved ? "Pinned" : "Pin"}</span>
          </button>
        </div>
      </div>

      {creatingFolder && browsePath && (
        <CreateFolderControl
          parentPath={browsePath}
          onCancel={() => setCreatingFolder(false)}
          onCreated={(createdPath) => {
            setCreatingFolder(false);
            navigateBrowser(createdPath);
            onSelect(createdPath);
          }}
        />
      )}

      <div className="flex shrink-0 items-center gap-1.5 border-b border-neutral-800/80 bg-neutral-950/30 px-2.5 py-1.5 text-[11px] text-neutral-500">
        {parentPath && browsePath !== rootPath && (
          <button
            type="button"
            onClick={() => {
              navigateBrowser(parentPath);
              setCreatingFolder(false);
            }}
            aria-label="Go to parent folder"
            title="Go up to parent folder"
            className="grid size-7 shrink-0 place-items-center rounded text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
          >
            <ArrowUp size={13} aria-hidden="true" />
          </button>
        )}
        <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-neutral-400" title={browsePath}>
          {browsePath || "No root selected"}
        </span>
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => setCreatingFolder((current) => !current)}
            disabled={!browsePath || loading}
            aria-label="Create folder in current directory"
            aria-expanded={creatingFolder}
            title="Create a new Work folder inside this root"
            className={`grid size-7 place-items-center rounded disabled:cursor-not-allowed disabled:opacity-40 ${
              creatingFolder
                ? "bg-emerald-950/60 text-emerald-300"
                : "text-neutral-500 hover:bg-neutral-800 hover:text-neutral-100"
            }`}
          >
            <FolderPlus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => navigateBrowser(browsePath)}
            disabled={loading || !browsePath}
            aria-label="Refresh root directory"
            title="Refresh folder list"
            className="grid size-7 place-items-center rounded text-neutral-500 hover:bg-neutral-800 hover:text-neutral-100 disabled:opacity-40"
          >
            <RefreshCw size={13} className={loading ? "animate-spin" : ""} aria-hidden="true" />
          </button>
          {canOpenExplorer && (
            <button
              type="button"
              onClick={() => void openExplorer(browsePath)}
              disabled={!browsePath || openingPath !== null}
              aria-label="Open current folder in Explorer"
              title="Open this root folder in Windows Explorer"
              className="grid size-7 place-items-center rounded text-neutral-500 hover:bg-neutral-800 hover:text-neutral-100 disabled:opacity-40"
            >
              {openingPath === browsePath ? (
                <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
              ) : (
                <ExternalLink size={13} aria-hidden="true" />
              )}
            </button>
          )}
        </div>
        {browsePath && (() => {
          const currentSelected = Boolean(selectedPath.trim()) && comparablePath(selectedPath) === comparablePath(browsePath);
          return (
            <button
              type="button"
              aria-pressed={currentSelected}
              onClick={() => onSelect(browsePath)}
              title={`Use ${browsePath} itself as the Work directory`}
              className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 font-semibold transition ${
                currentSelected
                  ? "bg-[var(--dir-selected-background)] text-[var(--dir-selected-foreground)] ring-1 ring-inset ring-[var(--dir-selected-border)]"
                  : "text-emerald-400 hover:bg-neutral-800/70 hover:text-emerald-300"
              }`}
            >
              {currentSelected && <Check size={12} aria-hidden="true" />}
              {currentSelected ? "Using root" : "Use root"}
            </button>
          );
        })()}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-neutral-800/60 px-3 py-1.5 text-[11px] text-neutral-500">
        <span className="font-semibold text-neutral-400">
          Work directories{!loading && entries.length > 0 ? ` (${entries.length})` : ""}
        </span>
        <span className="truncate text-[10px]">Click to pick · › to open</span>
      </div>

      <div className="relative min-h-44 flex-1">
        <div role="group" aria-label="Root directory folders" className="absolute inset-0 overflow-y-auto">
        {loading && (
          <div className="flex items-center gap-2 px-3 py-4 text-xs text-neutral-500">
            <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> Loading folders...
          </div>
        )}
        {!loading && entries.map((entry) => {
          const selected = Boolean(selectedPath.trim()) && comparablePath(selectedPath) === comparablePath(entry.path);
          return (
            <div
              key={entry.path}
              data-selected={selected ? "true" : undefined}
              className={`root-dir-entry group flex items-center gap-1 border-t border-neutral-800 px-2 py-1 first:border-0 transition-colors ${selected ? "" : "hover:bg-neutral-900/70"}`}
            >
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => onSelect(entry.path)}
                onDoubleClick={() => {
                  navigateBrowser(entry.path);
                  setCreatingFolder(false);
                }}
                title={entry.path}
                className="root-dir-entry-button flex min-w-0 flex-1 items-center gap-2 rounded px-1 py-1.5 text-left text-xs text-neutral-300"
              >
                <Folder size={14} className="root-dir-entry-icon shrink-0 text-emerald-500" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{entry.name}</span>
                {selected && <Check size={14} className="root-dir-entry-icon shrink-0" aria-hidden="true" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  navigateBrowser(entry.path);
                  setCreatingFolder(false);
                }}
                aria-label={`Open subfolder ${entry.name}`}
                title={`Open subfolder ${entry.name} (or double-click)`}
                className={`grid size-7 shrink-0 place-items-center rounded hover:bg-neutral-800 hover:text-neutral-100 ${
                  selected ? "root-dir-entry-icon" : "text-neutral-500"
                }`}
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
              {canOpenExplorer && (
                <button
                  type="button"
                  onClick={() => void openExplorer(entry.path)}
                  disabled={openingPath !== null}
                  aria-label={`Open ${entry.name} in Explorer`}
                  title="Open in Windows Explorer"
                  className={`grid size-7 shrink-0 place-items-center rounded hover:bg-neutral-800 hover:text-neutral-100 disabled:opacity-40 ${
                    selected ? "root-dir-entry-icon opacity-85 hover:opacity-100" : "text-neutral-600 opacity-70 group-hover:opacity-100"
                  }`}
                >
                  {openingPath === entry.path ? (
                    <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <ExternalLink size={12} aria-hidden="true" />
                  )}
                </button>
              )}
            </div>
          );
        })}
        {!loading && !error && entries.length === 0 && (
          <p className="px-3 py-4 text-xs text-neutral-500">No work folders inside this root yet. Click &ldquo;Use root&rdquo; or create a new folder above.</p>
        )}
      </div>
      </div>
      {error && <p role="alert" className="shrink-0 border-t border-red-900/50 px-3 py-2 text-xs text-red-400">{error}</p>}
      {preferenceError && <p role="alert" className="border-t border-red-900/50 px-3 py-2 text-xs text-red-400">{preferenceError}</p>}
    </div>
  );
}