import { NextResponse, type NextRequest } from "next/server";
import { auth } from "@/auth";
import { authMode, isLoopbackHostname } from "@/lib/auth-mode";

const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function validateCsrfRequest(
  req: Pick<NextRequest, "method" | "headers" | "nextUrl">,
  mode: "local" | "entra" = authMode,
  env: Record<string, string | undefined> = process.env,
): NextResponse | null {
  if (!STATE_CHANGING_METHODS.has(req.method.toUpperCase())) return null;

  const pathname = req.nextUrl.pathname;
  if (
    !(pathname === "/api" || pathname.startsWith("/api/") || pathname === "/mcp" || pathname.startsWith("/mcp/"))
  ) {
    return null;
  }
  if (
    pathname === "/api/webhooks/github" ||
    pathname.startsWith("/api/webhooks/github/") ||
    pathname === "/api/external/trigger" ||
    pathname === "/api/auth" ||
    pathname.startsWith("/api/auth/")
  ) {
    return null;
  }

  const secFetchSite = req.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site" || secFetchSite === "same-site") {
    return NextResponse.json(
      { error: "Cross-site state-changing API requests are not allowed." },
      { status: 403 },
    );
  }

  const rawOrigin = req.headers.get("origin")?.trim();
  if (!rawOrigin || rawOrigin.toLowerCase() === "null") {
    return NextResponse.json(
      { error: "State-changing API requests require a matching Origin header." },
      { status: 403 },
    );
  }

  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(rawOrigin);
  } catch {
    return NextResponse.json({ error: "Invalid Origin header." }, { status: 403 });
  }

  const trustProxy = env.WORKBOARD_TRUST_PROXY === "true";
  const configuredAuthUrl = mode === "entra" ? env.AUTH_URL?.trim() : undefined;
  let expectedHost: string;
  let expectedProto: string;

  if (configuredAuthUrl) {
    try {
      const canonical = new URL(configuredAuthUrl);
      expectedHost = canonical.host.toLowerCase();
      expectedProto = canonical.protocol.toLowerCase();
    } catch {
      return NextResponse.json({ error: "Invalid server AUTH_URL configuration." }, { status: 500 });
    }
  } else {
    expectedHost = (
      (trustProxy ? req.headers.get("x-forwarded-host")?.split(",")[0]?.trim() : undefined) ||
      req.headers.get("host")?.trim() ||
      req.nextUrl.host
    ).toLowerCase();
    const forwardedProto = trustProxy
      ? req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase()
      : undefined;
    expectedProto = forwardedProto ? `${forwardedProto}:` : req.nextUrl.protocol.toLowerCase();
  }

  if (mode === "local" && !isLoopbackHostname(parsedOrigin.host)) {
    return NextResponse.json(
      { error: "Local mode state-changing requests require a loopback Origin." },
      { status: 403 },
    );
  }
  if (parsedOrigin.host.toLowerCase() !== expectedHost || parsedOrigin.protocol.toLowerCase() !== expectedProto) {
    return NextResponse.json(
      { error: "Origin does not match the target WorkBoard host." },
      { status: 403 },
    );
  }

  const contentType = req.headers.get("content-type")?.trim().toLowerCase();
  if (
    contentType &&
    !contentType.startsWith("application/json") &&
    !contentType.startsWith("application/octet-stream")
  ) {
    return NextResponse.json(
      { error: "Unsupported Content-Type for state-changing API request." },
      { status: 415 },
    );
  }

  return null;
}

// Next.js 16 renamed the `middleware` file convention to `proxy` (runs on the Node.js runtime,
// which is required here since `auth()` needs a DB lookup via the Prisma session adapter).
const authenticatedProxy = auth((req) => {
  if (!req.auth) {
    const isApiRoute = req.nextUrl.pathname.startsWith("/api");
    if (isApiRoute) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const signInUrl = new URL("/api/auth/signin", req.nextUrl.origin);
    signInUrl.searchParams.set("callbackUrl", req.nextUrl.pathname);
    return NextResponse.redirect(signInUrl);
  }

  const csrfRejection = validateCsrfRequest(req, "entra");
  if (csrfRejection) return csrfRejection;
});

function localProxy(req: NextRequest) {
  if (!isLoopbackHostname(req.headers.get("host"))) {
    if (req.nextUrl.pathname.startsWith("/api")) {
      return NextResponse.json(
        { error: "Local mode only accepts loopback requests" },
        { status: 403 },
      );
    }
    return new NextResponse("Local mode only accepts loopback requests", { status: 403 });
  }
  const csrfRejection = validateCsrfRequest(req, "local");
  if (csrfRejection) return csrfRejection;
  return NextResponse.next();
}

export default authMode === "local" ? localProxy : authenticatedProxy;

export const config = {
  // Everything except: the public health check, the auth routes themselves, the GitHub webhook receiver (HMAC-signed,
  // called by GitHub not a signed-in user) and the external trigger endpoint (Bearer-token
  // authenticated), plus static assets. Note `/api/webhooks/github/...` is excluded but
  // `/api/webhooks` (the CRUD routes for managing webhook configs) is NOT — those need login.
  matcher: [
    "/((?!api/health$|api/auth(?:/|$)|api/webhooks/github(?:/|$)|api/external/trigger$|_next/static|_next/image|favicon.ico|icon.svg).*)",
  ],
};
