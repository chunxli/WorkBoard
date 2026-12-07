import { defaultUrlTransform } from "react-markdown";
import type { PairedWorkLane } from "@/lib/work-session-pair";

const SESSION_STATE_FILES_PATTERN =
  /(?:^|\/)session-state\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/files\/(.+)$/i;

const SAFE_EXTERNAL_PROTOCOLS = /^(?:https?|mailto|ircs?|xmpp):/i;
const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/;
const WINDOWS_SLASH_DRIVE_PREFIX = /^\/([A-Za-z]:\/.*)$/;
const APP_ROUTE_PREFIX = /^\/(?:work|runs|tasks|docs|settings|repos|mcp|api)(?:\/|\?|#|$)/i;
const POSIX_LOCAL_ROOT_PREFIX = /^\/(?:Users|home|tmp|var|opt|mnt|private|root|srv|etc)\//;

export interface ConversationLinkContext {
  workId?: string;
  sessionId?: string | null;
  lane?: PairedWorkLane;
  slotKey?: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function splitUrlSuffix(raw: string): { base: string; fragment: string } {
  const hashIndex = raw.indexOf("#");
  const withoutHash = hashIndex >= 0 ? raw.slice(0, hashIndex) : raw;
  const fragment = hashIndex >= 0 ? raw.slice(hashIndex) : "";
  const queryIndex = withoutHash.indexOf("?");
  const base = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
  return { base, fragment };
}

function stripTrailingLineColumn(filePath: string): string {
  // Preserve Windows drive prefix like "C:/foo" while stripping ":42" or ":42:10" at the end of a filename.
  const match = /^(.*\/[^/:]+?):(\d+)(?::\d+)?$/.exec(filePath);
  if (match) return match[1];
  const bareMatch = /^([^/:]+):(\d+)(?::\d+)?$/.exec(filePath);
  if (bareMatch && !/^[A-Za-z]$/.test(bareMatch[1])) return bareMatch[1];
  return filePath;
}

function normalizeRelativeSegments(rawPath: string): string | null {
  const normalized = rawPath.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  if (!normalized) return null;
  const parts: string[] = [];
  for (const part of normalized.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." || part.includes(":") || /[\u0000-\u001f\u007f]/.test(part)) {
      return null;
    }
    parts.push(part);
  }
  return parts.length > 0 ? parts.join("/") : null;
}

function buildAbsolutePreviewHref(
  workId: string,
  normalizedLocalPath: string,
  fragment: string,
): string {
  const sessionMatch = SESSION_STATE_FILES_PATTERN.exec(normalizedLocalPath);
  if (sessionMatch) {
    const matchedSessionId = sessionMatch[1];
    const innerFile = normalizeRelativeSegments(sessionMatch[2]);
    if (innerFile) {
      const params = new URLSearchParams({
        sessionId: matchedSessionId,
        sessionFile: innerFile,
        open: "1",
      });
      return `/api/works/${encodeURIComponent(workId)}/files?${params}${fragment}`;
    }
  }
  const params = new URLSearchParams({
    target: normalizedLocalPath,
    open: "1",
  });
  return `/api/works/${encodeURIComponent(workId)}/files?${params}${fragment}`;
}

function parseFileUriToLocalPath(rawUri: string): { localPath: string; fragment: string } | null {
  const { base, fragment } = splitUrlSuffix(rawUri);
  const rest = base.slice("file:".length);
  let pathname = "";
  if (rest.startsWith("///")) {
    pathname = rest.slice(2); // keeps leading "/" e.g. "/C:/Users/..." or "/Users/..."
  } else if (rest.startsWith("//localhost/")) {
    pathname = rest.slice("//localhost".length);
  } else if (rest.startsWith("//")) {
    const withoutSlashes = rest.slice(2);
    if (/^[A-Za-z]:[\\/]/.test(withoutSlashes)) {
      pathname = withoutSlashes;
    } else {
      // Refuse remote UNC hosts like file://remote-host/share
      return null;
    }
  } else if (rest.startsWith("/")) {
    pathname = rest;
  } else {
    return null;
  }

  let decoded = safeDecode(pathname).replaceAll("\\", "/");
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return null;
  const slashDrive = WINDOWS_SLASH_DRIVE_PREFIX.exec(decoded);
  if (slashDrive) {
    decoded = slashDrive[1];
  }
  decoded = stripTrailingLineColumn(decoded);
  if (!decoded || decoded.endsWith("/")) return null;
  return { localPath: decoded, fragment };
}

export function transformConversationLinkHref(
  rawValue: string,
  context: ConversationLinkContext = {},
): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return "";
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return "";

  const controlStripped = trimmed.replace(/[\u0000-\u001f\u007f\s]+/g, "");
  if (!controlStripped) return "";

  if (trimmed.startsWith("#")) {
    return trimmed;
  }

  // Block UNC / protocol-relative paths immediately (including mixed slashes /\ and \/).
  if (/^[\\/]{2}/.test(controlStripped)) {
    return "";
  }

  const { workId, sessionId, lane, slotKey } = context;

  // 1. file:// URIs
  if (/^file:/i.test(controlStripped)) {
    if (!workId) return "";
    const parsed = parseFileUriToLocalPath(trimmed);
    if (!parsed) return "";
    return buildAbsolutePreviewHref(workId, parsed.localPath, parsed.fragment);
  }

  // 2. Windows drive-letter paths (e.g. C:/Users/... or C:\Users\...)
  if (WINDOWS_DRIVE_PREFIX.test(trimmed)) {
    if (!workId) return "";
    const { base, fragment } = splitUrlSuffix(trimmed);
    const decoded = stripTrailingLineColumn(safeDecode(base).replaceAll("\\", "/"));
    if (!decoded || /[\u0000-\u001f\u007f]/.test(decoded) || decoded.endsWith("/")) return "";
    return buildAbsolutePreviewHref(workId, decoded, fragment);
  }

  // 3. Explicit URL schemes (http, https, mailto, javascript, data, etc.)
  const colon = controlStripped.indexOf(":");
  const slash = controlStripped.indexOf("/");
  const question = controlStripped.indexOf("?");
  const hash = controlStripped.indexOf("#");
  const hasExplicitScheme =
    colon > 0 &&
    (slash === -1 || colon < slash) &&
    (question === -1 || colon < question) &&
    (hash === -1 || colon < hash);

  if (hasExplicitScheme) {
    return SAFE_EXTERNAL_PROTOCOLS.test(controlStripped) ? defaultUrlTransform(trimmed) : "";
  }

  // 4. Leading "/" paths: distinguish app routes vs POSIX local file paths
  if (trimmed.startsWith("/")) {
    if (trimmed.includes("\\")) {
      return "";
    }
    if (APP_ROUTE_PREFIX.test(trimmed)) {
      return defaultUrlTransform(trimmed);
    }
    if (workId && (POSIX_LOCAL_ROOT_PREFIX.test(trimmed) || WINDOWS_SLASH_DRIVE_PREFIX.test(trimmed))) {
      const { base, fragment } = splitUrlSuffix(trimmed);
      let decoded = safeDecode(base).replaceAll("\\", "/");
      const slashDrive = WINDOWS_SLASH_DRIVE_PREFIX.exec(decoded);
      if (slashDrive) decoded = slashDrive[1];
      decoded = stripTrailingLineColumn(decoded);
      if (!decoded || /[\u0000-\u001f\u007f]/.test(decoded) || decoded.endsWith("/")) return "";
      return buildAbsolutePreviewHref(workId, decoded, fragment);
    }
    return defaultUrlTransform(trimmed);
  }

  // 5. Relative file links in conversation messages (e.g. "report.html", "./copilot-cli/out.html#q7")
  const { base, fragment } = splitUrlSuffix(trimmed);
  const stripped = stripTrailingLineColumn(safeDecode(base));
  const relativePath = normalizeRelativeSegments(stripped);
  if (!relativePath) return "";
  if (workId) {
    const params = new URLSearchParams({ path: relativePath, open: "1" });
    if (lane) params.set("lane", lane);
    if (slotKey && slotKey !== lane) params.set("slotKey", slotKey);
    if (sessionId) params.set("sessionId", sessionId);
    return `/api/works/${encodeURIComponent(workId)}/files?${params}${fragment}`;
  }

  return defaultUrlTransform(trimmed);
}

const SAFE_INLINE_RASTER_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;

export function transformConversationImageSrc(
  rawValue: string,
  context: ConversationLinkContext = {},
): string {
  const trimmed = rawValue.trim();
  if (!trimmed) return "";
  if (SAFE_INLINE_RASTER_DATA_IMAGE.test(trimmed)) {
    return trimmed;
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return "";
  const controlStripped = trimmed.replace(/[\u0000-\u001f\u007f\s]+/g, "");
  // Never auto-load external http(s) or protocol-relative images on render (prevents prompt-injection pixel exfiltration).
  if (
    /^[\\/]{2}/.test(controlStripped) ||
    (/^[a-zA-Z][a-zA-Z0-9+.-]*:/i.test(controlStripped) && !/^file:/i.test(controlStripped))
  ) {
    return "";
  }
  if (/^\/api\/works\/[^/]+\/(?:files|attachments)(?:\?|$)/i.test(trimmed)) {
    return defaultUrlTransform(trimmed);
  }
  const rewritten = transformConversationLinkHref(trimmed, context);
  return rewritten.startsWith("/api/works/") ? rewritten : "";
}

export function shouldOpenConversationLinkInNewTab(href: string | undefined): boolean {
  if (!href) return false;
  if (/^https?:\/\//i.test(href)) return true;
  if (href.startsWith("/api/works/") && href.includes("open=1")) return true;
  return false;
}
