import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { localHostFilesystemAllowedForRequest } from "@/lib/local-terminal-policy";
import { createRepoSchema, updateRepoSchema } from "@/lib/validation";
import { getSessionUserId } from "@/lib/session";

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const body = await req.json().catch(() => null);
  const parsed = updateRepoSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const existing = await prisma.repo.findFirst({ where: { id, userId } });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const merged = createRepoSchema.safeParse({
    name: parsed.data.name ?? existing.name,
    sourceType: parsed.data.sourceType ?? existing.sourceType,
    location: parsed.data.location ?? existing.location,
    defaultBranch: parsed.data.defaultBranch ?? existing.defaultBranch,
  });
  if (!merged.success) {
    return NextResponse.json({ error: merged.error.flatten() }, { status: 400 });
  }
  if (merged.data.sourceType === "LOCAL_PATH" && !localHostFilesystemAllowedForRequest(req)) {
    return NextResponse.json(
      { error: "Local filesystem repositories are only available on loopback" },
      { status: 403 }
    );
  }

  try {
    const repo = await prisma.repo.update({ where: { id, userId }, data: parsed.data });
    return NextResponse.json(repo);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "";
    if (code === "P2025") return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(
      { error: code === "P2002" ? "This resource already exists" : "Failed to update resource" },
      { status: code === "P2002" ? 409 : 500 }
    );
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const deleted = await prisma.repo.deleteMany({ where: { id, userId } });
  if (deleted.count === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
