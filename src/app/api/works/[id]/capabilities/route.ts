import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSessionUserId } from "@/lib/session";
import { inspectWorkCapabilities } from "@/lib/work-capabilities";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store", "Vary": "Cookie" };

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const userId = await getSessionUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers });
  }
  const { id } = await params;
  const work = await prisma.work.findFirst({
    where: { id, userId },
    select: {
      id: true,
      userId: true,
      directoryPath: true,
      hostname: true,
      defaultEngine: true,
      sessionPair: {
        select: {
          cliSessionId: true,
          caseIqSessionId: true,
        },
      },
      sessionSlots: {
        orderBy: { position: "asc" },
      },
      runs: {
        where: { experimentVariantId: null },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 20,
        select: {
          id: true,
          engine: true,
          providerId: true,
          copilotSessionId: true,
        },
      },
    },
  });
  if (!work) {
    return NextResponse.json({ error: "Work not found" }, { status: 404, headers });
  }

  try {
    const capabilities = await inspectWorkCapabilities({
      workId: work.id,
      userId: work.userId,
      directoryPath: work.directoryPath,
      workHostname: work.hostname,
      defaultEngine: work.defaultEngine,
      sessionPair: work.sessionPair,
      sessionSlots: work.sessionSlots,
      runs: work.runs,
    });
    return NextResponse.json(capabilities, { headers });
  } catch (error) {
    console.error("[Work Board] Failed to inspect Work capabilities.", error);
    return NextResponse.json(
      { error: "Failed to inspect available Skills and MCP servers." },
      { status: 500, headers },
    );
  }
}
