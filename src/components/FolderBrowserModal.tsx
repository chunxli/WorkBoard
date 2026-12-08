"use client";

import { createPortal } from "react-dom";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ArrowUp, Check, CornerDownLeft, Folder, FolderPlus, HardDrive, X } from "lucide-react";
import CreateFolderControl from "@/components/CreateFolderControl";

interface BrowseEntry {
  name: string;
  path: string;
}

interface BrowseResponse {
  current: string | null;
  parent: string | null;
  entries: BrowseEntry[];
  roots: BrowseEntry[];
  error?: string;
}

export function normalizeBrowsePathInput(raw: string | undefined | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export default function FolderBrowserModal({
  initialPath,
  onSelect,
  onClose,
}: {
  initialPath?: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}) {
  const initialTarget = normalizeBrowsePathInput(initialPath);
  const [data, setData] = useState<BrowseResponse | null>(null);
  const [pathInput, setPathInput] = useState(initialTarget);
  const [loading, setLoading] = useState(true);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const requestSeq = useRef(0);
  const inputDirtyRef = useRef(false);
  const titleId = useId();
  const portalTarget = typeof document === "undefined" ? null : document.body;

  const load = useCallback(async (dirPath?: string, options?: { fromMount?: boolean }) => {
    const seq = ++requestSeq.current;
    const target = normalizeBrowsePathInput(dirPath);
    if (!options?.fromMount) {
      inputDirtyRef.current = false;
      if (target) setPathInput(target);
    }
    setLoading(true);
    setCreatingFolder(false);
    try {
      const url = target ? `/api/fs/browse?path=${encodeURIComponent(target)}` : "/api/fs/browse";
      const res = await fetch(url, { cache: "no-store" });
      const body = (await res.json()) as BrowseResponse;
      if (requestSeq.current !== seq) return;
      setData({
        current: body.current ?? null,
        parent: body.parent ?? null,
        entries: Array.isArray(body.entries) ? body.entries : [],
        roots: Array.isArray(body.roots) ? body.roots : [],
        ...(body.error ? { error: body.error } : {}),
      });
      if (!inputDirtyRef.current && body.current && (!body.error || !target)) {
        setPathInput(body.current);
      }
    } catch {
      if (requestSeq.current !== seq) return;
      setData((prev) => ({
        current: prev?.current ?? (target || null),
        parent: prev?.parent ?? null,
        entries: [],
        roots: prev?.roots ?? [],
        error: "无法读取该目录，请检查路径是否正确。",
      }));
    } finally {
      if (requestSeq.current === seq) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void load(initialTarget || undefined, { fromMount: true });
    }, 0);
    return () => clearTimeout(id);
  }, [initialTarget, load]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  if (!portalTarget) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center overflow-y-auto bg-black/75 p-3 backdrop-blur-sm sm:p-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex h-[min(42rem,calc(100dvh-1.5rem))] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-[var(--line)] bg-[var(--surface)] shadow-2xl shadow-black/60 sm:h-[min(42rem,calc(100dvh-3rem))]"
      >
        <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3.5">
          <h3 id={titleId} className="flex items-center gap-2 text-sm font-bold">
            <Folder size={16} className="text-emerald-400" aria-hidden="true" />
            选择本地文件夹
          </h3>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCreatingFolder((current) => !current)}
              disabled={loading || !data?.current || Boolean(data.error)}
              aria-label="在当前目录创建文件夹"
              aria-expanded={creatingFolder}
              title="创建文件夹"
              className={`grid size-8 place-items-center rounded-md disabled:opacity-40 ${
                creatingFolder
                  ? "bg-emerald-950/60 text-emerald-300"
                  : "text-neutral-500 hover:bg-neutral-800 hover:text-white"
              }`}
            >
              <FolderPlus size={15} aria-hidden="true" />
            </button>
            <button type="button" onClick={onClose} aria-label="关闭" title="关闭" className="grid size-8 place-items-center rounded-md text-neutral-500 hover:bg-neutral-800 hover:text-white">
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col p-4">

        <form
          onSubmit={(event) => {
            event.preventDefault();
            const target = normalizeBrowsePathInput(pathInput);
            void load(target || undefined);
          }}
          className="mb-3 flex items-center gap-2"
        >
          <input
            type="text"
            aria-label="文件夹路径"
            value={pathInput}
            onChange={(event) => {
              inputDirtyRef.current = true;
              setPathInput(event.target.value);
            }}
            placeholder="输入路径并按 Enter 跳转，例如 C:\Users\..."
            className="ui-input min-h-9 min-w-0 flex-1 px-3 py-1.5 font-mono text-xs"
          />
          <button
            type="submit"
            aria-label="跳转到该目录"
            title="跳转到该目录"
            className="ui-secondary-button min-h-9 shrink-0 px-3 py-1.5 text-xs font-semibold"
          >
            <CornerDownLeft size={13} aria-hidden="true" />
            跳转
          </button>
        </form>

        {creatingFolder && data?.current && (
          <div className="mb-3 overflow-hidden rounded-md border border-neutral-800">
            <CreateFolderControl
              parentPath={data.current}
              onCancel={() => setCreatingFolder(false)}
              onCreated={onSelect}
            />
          </div>
        )}

        <div className="mb-2 flex flex-wrap gap-1.5">
          {data?.roots.map((root) => (
            <button
              type="button"
              key={root.path}
              onClick={() => void load(root.path)}
              className="inline-flex items-center gap-1.5 rounded-md border border-neutral-700 px-2.5 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
            >
              <HardDrive size={13} aria-hidden="true" />
              {root.name}
            </button>
          ))}
        </div>

        <div className="min-h-40 flex-1 overflow-y-auto rounded-md border border-neutral-800 bg-neutral-950/40">
          {loading && <p className="p-3 text-sm text-neutral-500">加载中...</p>}
          {!loading && data?.error && (
            <div className="space-y-2 p-3 text-sm">
              <p role="alert" className="text-red-400">{data.error}</p>
              {data.parent && (
                <button
                  type="button"
                  onClick={() => void load(data.parent!)}
                  className="ui-secondary-button min-h-8 px-2.5 py-1 text-xs"
                >
                  <ArrowUp size={13} aria-hidden="true" />
                  前往上一级 ({data.parent})
                </button>
              )}
            </div>
          )}
          {!loading && data && !data.error && (
            <ul className="divide-y divide-neutral-800 text-sm">
              {data.parent && (
                <li>
                  <button
                    type="button"
                    onClick={() => void load(data.parent!)}
                    className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-neutral-300 hover:bg-neutral-800"
                  >
                    <ArrowUp size={14} aria-hidden="true" />
                    上一级
                  </button>
                </li>
              )}
              {data.entries.map((entry) => (
                <li key={entry.path}>
                  <button
                    type="button"
                    onClick={() => void load(entry.path)}
                    className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-neutral-800"
                  >
                    <Folder size={14} className="text-emerald-500" aria-hidden="true" />
                    {entry.name}
                  </button>
                </li>
              ))}
              {data.entries.length === 0 && !data.parent && (
                <li className="px-3 py-2 text-neutral-500">空文件夹</li>
              )}
            </ul>
          )}
        </div>

        </div>
        <div className="flex justify-end gap-2 border-t border-neutral-800 bg-neutral-950/30 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="ui-secondary-button"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => data?.current && !data.error && onSelect(data.current)}
            disabled={loading || !data?.current || Boolean(data.error)}
            className="ui-primary-button"
          >
            <Check size={15} aria-hidden="true" />
            使用此文件夹
          </button>
        </div>
      </div>
    </div>,
    portalTarget
  );
}
