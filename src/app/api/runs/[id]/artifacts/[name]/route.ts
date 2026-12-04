import { readFile } from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { assertSafeRunFilePath } from "@/lib/run-artifacts";
import { ownedRunWhere } from "@/lib/run-access";
import { getSessionUserId } from "@/lib/session";
import { assertPairedRunArtifactLocation } from "@/lib/work-pair-directories";

const ARTIFACTS = {
  "result.md": "text/markdown; charset=utf-8",
  "transcript.jsonl": "application/x-ndjson; charset=utf-8",
  "diff.patch": "text/x-diff; charset=utf-8",
  "run.json": "application/json; charset=utf-8",
  "stdout.log": "text/plain; charset=utf-8",
  "stderr.log": "text/plain; charset=utf-8",
} as const;

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string; name: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id, name } = await params;
  if (!Object.hasOwn(ARTIFACTS, name)) {
    return NextResponse.json({ error: "Unknown artifact" }, { status: 404 });
  }

  const run = await prisma.run.findFirst({
    where: ownedRunWhere(userId, id),
    select: {
      id: true, outputDir: true, engine: true, providerId: true, executionPath: true, copilotSessionId: true,
      work: { select: { directoryPath: true, sessionPair: true, sessionSlots: { orderBy: { position: "asc" } } } },
    },
  });
  if (!run?.outputDir) return NextResponse.json({ error: "Artifact not found" }, { status: 404 });

  try {
    await assertPairedRunArtifactLocation(run.work, run);
    const safeFile = await assertSafeRunFilePath(path.join(run.outputDir, name), {
      workDirectory: run.work?.directoryPath,
      executionPath: run.executionPath,
      isWorkRun: Boolean(run.work),
    });
    const content = await readFile(safeFile);
    return new Response(content, {
      headers: {
        "Content-Type": ARTIFACTS[name as keyof typeof ARTIFACTS],
        "Content-Disposition": `attachment; filename="${name}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return NextResponse.json({ error: "Artifact not found" }, { status: 404 });
  }
}