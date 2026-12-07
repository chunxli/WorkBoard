import os, { hostname } from "node:os";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSessionUserId } from "@/lib/session";
import { getCaseIqStateRoot, pathIsWithin } from "@/lib/native-runtime-paths";
import { nativeSessionBindingHome, readNativeSessionBindingSync } from "@/lib/native-session-bindings";
import {
  findWorkSessionSlotByKey,
  findWorkSessionSlotBySessionId,
  type WorkSessionSlotLike,
} from "@/lib/work-session-pair";
import {
  listCreatedRunFiles,
  listWorkDirectory,
  previewSessionArtifactFile,
  previewWorkFile,
  resolveRelativePathWithinRoot,
  WorkDirectoryError,
} from "@/lib/work-directory-browser";

const SESSION_STATE_TARGET_PATTERN =
  /[\\/]session-state[\\/]([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})[\\/]files[\\/](.+)$/i;

const querySchema = z
  .object({
    path: z.string().max(4096).default(""),
    target: z.string().min(1).max(4096).optional(),
    sessionId: z.uuid().optional(),
    sessionFile: z.string().min(1).max(4096).optional(),
    lane: z.enum(["CLI", "CASEIQ"]).optional(),
    slotKey: z.string().trim().min(1).max(64).optional(),
    offset: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
    open: z.literal("1").optional(),
    createdInRun: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine((value) => !(value.open && value.createdInRun), "Cannot combine open and createdInRun.")
  .refine(
    (value) =>
      value.open === "1" ||
      (!value.target && !value.sessionId && !value.sessionFile && !value.lane && !value.slotKey),
    "Conversation link file resolution requires open=1.",
  )
  .refine(
    (value) => !value.sessionFile || Boolean(value.sessionId),
    "sessionFile requires sessionId.",
  );

function isMissingFileError(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");
}

async function resolveOwnedSessionFilesDirectory(options: {
  userId: string;
  workId: string;
  sessionId: string;
  sessionPair: { cliSessionId: string; caseIqSessionId: string } | null;
  sessionSlots?: readonly WorkSessionSlotLike[] | null;
}): Promise<string | null> {
  const { userId, workId, sessionId, sessionPair, sessionSlots } = options;
  const matchedSlot = findWorkSessionSlotBySessionId({ sessionPair, sessionSlots }, sessionId);
  let isCaseIq = matchedSlot?.engine === "CASEIQ";

  if (!matchedSlot) {
    const ownedRun = await prisma.run.findFirst({
      where: { workId, copilotSessionId: sessionId },
      select: { providerId: true, engine: true },
    });
    if (!ownedRun) return null;
    isCaseIq = ownedRun.providerId === "caseiq" || ownedRun.engine === "CASEIQ";
  }

  if (isCaseIq) {
    const binding = readNativeSessionBindingSync(sessionId);
    if (!binding || binding.userId !== userId || binding.workId !== workId) return null;
    const home = nativeSessionBindingHome(binding);
    if (!home || !pathIsWithin(path.join(getCaseIqStateRoot(), "native", sessionId), home)) {
      return null;
    }
    return path.join(/* turbopackIgnore: true */ home, "session-state", sessionId, "files");
  }

  const copilotHome = path.resolve(
    /* turbopackIgnore: true */ process.env.COPILOT_HOME ?? path.join(os.homedir(), ".copilot"),
  );
  return path.join(/* turbopackIgnore: true */ copilotHome, "session-state", sessionId, "files");
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await params;
  const query = querySchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) return NextResponse.json({ error: "Invalid Work file request" }, { status: 400 });

  const needsExtendedWorkContext = Boolean(
    query.data.target || query.data.sessionFile || query.data.sessionId || query.data.lane || query.data.slotKey,
  );

  if (!needsExtendedWorkContext) {
    const work = await prisma.work.findFirst({ where: { id, userId }, select: { directoryPath: true } });
    if (!work) return NextResponse.json({ error: "Work not found" }, { status: 404 });
    try {
      if (query.data.createdInRun) {
        const run = await prisma.run.findFirst({
          where: { id: query.data.createdInRun, workId: id, experimentVariantId: null },
          select: { id: true, status: true, executionPath: true, outputDir: true },
        });
        if (!run) return NextResponse.json({ error: "Run not found" }, { status: 404 });
        const createdPaths = run.status === "PENDING" || run.status === "RUNNING"
          ? []
          : await listCreatedRunFiles(work.directoryPath, run);
        return NextResponse.json({ createdPaths }, { headers: { "Cache-Control": "private, no-store" } });
      }
      if (query.data.open === "1") return await previewWorkFile(work.directoryPath, query.data.path);
      return NextResponse.json(await listWorkDirectory(work.directoryPath, query.data.path, query.data.offset), {
        headers: { "Cache-Control": "private, no-store" },
      });
    } catch (error) {
      if (error instanceof WorkDirectoryError) return NextResponse.json({ error: error.message }, { status: error.status });
      const code = error instanceof Error && "code" in error ? error.code : null;
      if (code === "ENOENT" || code === "ENOTDIR") return NextResponse.json({ error: "File or folder not found. Refresh to see the current contents." }, { status: 404 });
      if (code === "EACCES" || code === "EPERM") return NextResponse.json({ error: "Permission denied for this Work file or folder." }, { status: 403 });
      console.error("[Work files] Unable to read Work directory", error);
      return NextResponse.json({ error: "Unable to read Work files. Check the server logs." }, { status: 500 });
    }
  }

  const work = await prisma.work.findFirst({
    where: { id, userId },
    select: {
      directoryPath: true,
      hostname: true,
      sessionPair: { select: { cliSessionId: true, caseIqSessionId: true } },
      sessionSlots: { orderBy: { position: "asc" } },
    },
  });
  if (!work) return NextResponse.json({ error: "Work not found" }, { status: 404 });
  if (work.hostname && work.hostname !== hostname()) {
    return NextResponse.json(
      { error: "Open this Work on its owning host to preview local files." },
      { status: 403 },
    );
  }

  try {
    if (query.data.sessionFile && query.data.sessionId) {
      const sessionFilesDir = await resolveOwnedSessionFilesDirectory({
        userId,
        workId: id,
        sessionId: query.data.sessionId,
        sessionPair: work.sessionPair,
        sessionSlots: work.sessionSlots,
      });
      if (!sessionFilesDir) {
        return NextResponse.json(
          { error: "This Session file does not belong to this Work." },
          { status: 403 },
        );
      }
      return await previewSessionArtifactFile(sessionFilesDir, query.data.sessionFile);
    }

    if (query.data.target) {
      const relativeInWork = await resolveRelativePathWithinRoot(work.directoryPath, query.data.target);
      if (relativeInWork !== null) {
        return await previewWorkFile(work.directoryPath, relativeInWork);
      }
      const sessionTargetMatch = SESSION_STATE_TARGET_PATTERN.exec(query.data.target);
      if (sessionTargetMatch) {
        const sessionFilesDir = await resolveOwnedSessionFilesDirectory({
          userId,
          workId: id,
          sessionId: sessionTargetMatch[1],
          sessionPair: work.sessionPair,
          sessionSlots: work.sessionSlots,
        });
        if (sessionFilesDir) {
          return await previewSessionArtifactFile(
            sessionFilesDir,
            sessionTargetMatch[2].replaceAll("\\", "/"),
          );
        }
      }
      return NextResponse.json(
        { error: "The requested file is outside this Work directory." },
        { status: 403 },
      );
    }

    const matchedSlot =
      findWorkSessionSlotBySessionId(work, query.data.sessionId) ??
      findWorkSessionSlotByKey(work, query.data.slotKey ?? query.data.lane);

    // For relative links emitted inside a multi-session lane, check the lane's own
    // output directory first so files like report.md / README.md resolve to that
    // session's output rather than an identically named file in the shared Work root.
    if (matchedSlot) {
      const lanePrefix = `${matchedSlot.resultsRoot}/${matchedSlot.folderName}`;
      if (!query.data.path.startsWith(`${matchedSlot.resultsRoot}/`)) {
        try {
          return await previewWorkFile(work.directoryPath, `${lanePrefix}/${query.data.path}`);
        } catch (laneError) {
          if (!isMissingFileError(laneError)) throw laneError;
        }
      }
    }

    try {
      return await previewWorkFile(work.directoryPath, query.data.path);
    } catch (primaryError) {
      if (!isMissingFileError(primaryError)) throw primaryError;

      const candidateSessionId = query.data.sessionId ?? matchedSlot?.sessionId ?? null;
      if (candidateSessionId) {
        const sessionFilesDir = await resolveOwnedSessionFilesDirectory({
          userId,
          workId: id,
          sessionId: candidateSessionId,
          sessionPair: work.sessionPair,
          sessionSlots: work.sessionSlots,
        });
        if (sessionFilesDir) {
          return await previewSessionArtifactFile(sessionFilesDir, query.data.path);
        }
      }

      throw primaryError;
    }
  } catch (error) {
    if (error instanceof WorkDirectoryError) return NextResponse.json({ error: error.message }, { status: error.status });
    const code = error instanceof Error && "code" in error ? error.code : null;
    if (code === "ENOENT" || code === "ENOTDIR") return NextResponse.json({ error: "File or folder not found. Refresh to see the current contents." }, { status: 404 });
    if (code === "EACCES" || code === "EPERM") return NextResponse.json({ error: "Permission denied for this Work file or folder." }, { status: 403 });
    console.error("[Work files] Unable to read Work directory", error);
    return NextResponse.json({ error: "Unable to read Work files. Check the server logs." }, { status: 500 });
  }
}
