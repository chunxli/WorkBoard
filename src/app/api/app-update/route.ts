import { NextRequest, NextResponse } from "next/server";
import {
  getAppUpdateStatus,
  getRunningAppCommit,
  triggerAppSelfUpdate,
  type AppVersionSnapshot,
} from "@/lib/app-update";
import { localHostFilesystemAllowedForRequest } from "@/lib/local-terminal-policy";
import { getSessionUserId } from "@/lib/session";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!localHostFilesystemAllowedForRequest(req)) {
    const runningCommit = getRunningAppCommit();
    const restricted: AppVersionSnapshot = {
      runningCommit,
      diskCommit: null,
      branch: null,
      isMainBranch: false,
      dirtyTracked: false,
      remoteName: "origin",
      targetRef: "origin/main",
      latestCommit: null,
      behindCount: 0,
      aheadCount: 0,
      updateAvailable: false,
      restartRequired: false,
      canOneClickUpdate: false,
      cannotUpdateReason: "One-click app updates are only available on the local host.",
      managedBackgroundRunning: false,
      activeRunCount: 0,
      checkedAt: null,
      checkError: null,
      updateProgress: null,
    };
    return NextResponse.json(restricted, { headers: { "Cache-Control": "no-store" } });
  }

  const refresh = req.nextUrl.searchParams.get("refresh") === "1";
  const snapshot = await getAppUpdateStatus({ refresh });
  return NextResponse.json(snapshot, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!localHostFilesystemAllowedForRequest(req)) {
    return NextResponse.json(
      { error: "One-click app updates are only available on the local host." },
      { status: 403 },
    );
  }

  try {
    const outcome = await triggerAppSelfUpdate();
    if (outcome.started) {
      return NextResponse.json(
        { ok: true, progress: outcome.progress, status: outcome.status },
        { status: 202, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (outcome.alreadyUpToDate) {
      return NextResponse.json(
        { ok: true, alreadyUpToDate: true, status: outcome.status },
        { status: 200, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { error: outcome.reason, status: outcome.status },
      { status: 409, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to start app update.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
