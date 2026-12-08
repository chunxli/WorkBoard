import { NextRequest, NextResponse } from "next/server";
import { CaseIqIntegrationError } from "@/lib/caseiq-errors";
import {
  clearCaseIqHostRegistration,
  getCaseIqHostInstallationSummary,
  saveCaseIqHostRegistration,
} from "@/lib/caseiq-installation";
import { caseIqHostInstallationUpdateSchema } from "@/lib/caseiq-options";
import { localTerminalAvailable } from "@/lib/local-terminal-policy";
import { RunStartInProgressError, withRunStartLock } from "@/lib/run-start-lock";
import { getSessionUserId } from "@/lib/session";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };

function isLocalWindowsHost(request: NextRequest): boolean {
  return localTerminalAvailable(
    request.headers.get("host") ?? request.nextUrl.hostname,
    process.env,
    request.headers.get("x-forwarded-host"),
  );
}

function sameOriginAllowed(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const expected = `${request.nextUrl.protocol}//${request.headers.get("host") ?? request.nextUrl.host}`;
  return origin === expected;
}

function handleFailure(error: unknown) {
  if (error instanceof CaseIqIntegrationError || error instanceof RunStartInProgressError) {
    return NextResponse.json(
      { error: error.message },
      { status: error instanceof CaseIqIntegrationError ? error.status : 409, headers },
    );
  }
  console.error("[CaseIQ] Host installation request failed.", error);
  return NextResponse.json(
    { error: "CaseIQ installation could not be checked or saved. Inspect local diagnostics." },
    { status: 500, headers },
  );
}

export async function GET(request: NextRequest) {
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  try {
    const summary = await getCaseIqHostInstallationSummary({
      allowHostPaths: isLocalWindowsHost(request),
    });
    return NextResponse.json(summary, { headers });
  } catch (error) {
    return handleFailure(error);
  }
}

export async function PUT(request: NextRequest) {
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  if (!isLocalWindowsHost(request) || !sameOriginAllowed(request)) {
    return NextResponse.json(
      { error: "Configure the CaseIQ installation from this site's local Windows host." },
      { status: 403, headers },
    );
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return NextResponse.json(
      { error: "CaseIQ installation configuration requires application/json." },
      { status: 415, headers },
    );
  }
  const parsed = caseIqHostInstallationUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "Enter a valid local CaseIQ directory path.";
    return NextResponse.json({ error: message }, { status: 400, headers });
  }
  try {
    return await withRunStartLock(["caseiq-installation:host"], async () => {
      const updated = await saveCaseIqHostRegistration(parsed.data.root);
      return NextResponse.json(updated, { headers });
    });
  } catch (error) {
    return handleFailure(error);
  }
}

export async function DELETE(request: NextRequest) {
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  if (!isLocalWindowsHost(request) || !sameOriginAllowed(request)) {
    return NextResponse.json(
      { error: "Manage the CaseIQ installation from this site's local Windows host." },
      { status: 403, headers },
    );
  }
  try {
    return await withRunStartLock(["caseiq-installation:host"], async () => {
      const updated = await clearCaseIqHostRegistration();
      return NextResponse.json(updated, { headers });
    });
  } catch (error) {
    return handleFailure(error);
  }
}
