export type WorkBoardAuthMode = "entra" | "local";

export interface AuthEnvironment {
  AUTH_MICROSOFT_ENTRA_ID_ID?: string;
  AUTH_MICROSOFT_ENTRA_ID_SECRET?: string;
}

export function resolveAuthMode(
  environment: AuthEnvironment = process.env as AuthEnvironment
): WorkBoardAuthMode {
  const clientId = environment.AUTH_MICROSOFT_ENTRA_ID_ID?.trim() ?? "";
  const clientSecret = environment.AUTH_MICROSOFT_ENTRA_ID_SECRET?.trim() ?? "";

  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error(
      "Set both AUTH_MICROSOFT_ENTRA_ID_ID and AUTH_MICROSOFT_ENTRA_ID_SECRET, or leave both empty for local mode."
    );
  }
  return clientId ? "entra" : "local";
}

export const authMode = resolveAuthMode();

export function isLoopbackHostname(host: string | null | undefined): boolean {
  const value = host?.trim().toLowerCase();
  if (!value) return false;
  if (value === "::1") return true;

  try {
    const hostname = new URL(`http://${value}`).hostname.replace(/^\[|\]$/g, "");
    return hostname === "localhost" || hostname === "localhost." || hostname === "127.0.0.1" || hostname === "::1";
  } catch {
    return false;
  }
}

export function isValidPinnedEntraIssuer(issuer: string | undefined): boolean {
  const trimmed = issuer?.trim() ?? "";
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const lowerPath = parsed.pathname.toLowerCase();
  if (
    lowerPath.includes("/common") ||
    lowerPath.includes("/organizations") ||
    lowerPath.includes("/consumers")
  ) {
    return false;
  }
  return true;
}

export function isAllowedEntraUser(options: {
  issuer?: string;
  allowedUsersRaw?: string;
  email?: string | null;
  profile?: Record<string, unknown> | null;
}): boolean {
  if (!isValidPinnedEntraIssuer(options.issuer)) return false;
  const allowSet = new Set(
    (options.allowedUsersRaw ?? "")
      .split(/[,;\s]+/)
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
  if (allowSet.size === 0) return false;

  const candidates = [
    options.email,
    typeof options.profile?.oid === "string" ? options.profile.oid : null,
    typeof options.profile?.sub === "string" ? options.profile.sub : null,
    typeof options.profile?.preferred_username === "string" ? options.profile.preferred_username : null,
    typeof options.profile?.upn === "string" ? options.profile.upn : null,
    typeof options.profile?.email === "string" ? options.profile.email : null,
  ];
  return candidates.some(
    (value) => typeof value === "string" && value.trim().length > 0 && allowSet.has(value.trim().toLowerCase()),
  );
}