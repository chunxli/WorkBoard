import type { NextRequest } from "next/server";
import { isLoopbackHostname, resolveAuthMode, type AuthEnvironment } from "@/lib/auth-mode";

export type LocalTerminalEnvironment = Record<string, string | undefined>;

export function localHostFilesystemAvailable(
  requestHost: string,
  environment: LocalTerminalEnvironment = process.env,
  forwardedHost?: string | null,
): boolean {
  if (environment.WORKBOARD_ENABLE_LOCAL_TERMINAL === "true") return true;
  const mode = resolveAuthMode(environment as AuthEnvironment);
  const bindHost = environment.WORKBOARD_BIND_HOST?.trim() || "127.0.0.1";
  // When bound to a non-loopback interface or configured behind an external URL/proxy in Entra mode,
  // never trust loopback socket/Host values without explicit WORKBOARD_ENABLE_LOCAL_TERMINAL=true.
  if (mode === "entra") {
    if (!isLoopbackHostname(bindHost)) return false;
    const authUrl = environment.AUTH_URL?.trim();
    if (authUrl) {
      try {
        if (!isLoopbackHostname(new URL(authUrl).hostname)) return false;
      } catch {
        return false;
      }
    }
    if (forwardedHost && !isLoopbackHostname(forwardedHost.split(",")[0]?.trim())) {
      return false;
    }
  }
  return isLoopbackHostname(requestHost);
}

export function localTerminalAvailable(
  requestHost: string,
  environment: LocalTerminalEnvironment = process.env,
  forwardedHost?: string | null,
): boolean {
  if (process.platform !== "win32") return false;
  return localHostFilesystemAvailable(requestHost, environment, forwardedHost);
}

export function localHostFilesystemAllowedForRequest(
  req: NextRequest,
  environment: LocalTerminalEnvironment = process.env,
): boolean {
  const host = req.headers.get("host") || req.nextUrl.host;
  const forwardedHost = req.headers.get("x-forwarded-host");
  return localHostFilesystemAvailable(host, environment, forwardedHost);
}

export function localTerminalAllowedForRequest(
  req: NextRequest,
  environment: LocalTerminalEnvironment = process.env,
): boolean {
  const host = req.headers.get("host") || req.nextUrl.host;
  const forwardedHost = req.headers.get("x-forwarded-host");
  return localTerminalAvailable(host, environment, forwardedHost);
}