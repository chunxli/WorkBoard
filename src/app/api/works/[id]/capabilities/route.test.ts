import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const { getSessionUserIdMock, findFirstMock, inspectMock } = vi.hoisted(() => ({
  getSessionUserIdMock: vi.fn(),
  findFirstMock: vi.fn(),
  inspectMock: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getSessionUserId: getSessionUserIdMock }));
vi.mock("@/lib/prisma", () => ({
  prisma: { work: { findFirst: findFirstMock } },
}));
vi.mock("@/lib/work-capabilities", () => ({
  inspectWorkCapabilities: inspectMock,
}));

describe("GET /api/works/[id]/capabilities", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects unauthenticated callers", async () => {
    getSessionUserIdMock.mockResolvedValue(null);
    const response = await GET(new NextRequest("http://localhost/api/works/w1/capabilities"), {
      params: Promise.resolve({ id: "w1" }),
    });
    expect(response.status).toBe(401);
    expect(findFirstMock).not.toHaveBeenCalled();
  });

  it("returns 404 when the Work does not belong to the signed-in user", async () => {
    getSessionUserIdMock.mockResolvedValue("user-1");
    findFirstMock.mockResolvedValue(null);
    const response = await GET(new NextRequest("http://localhost/api/works/w1/capabilities"), {
      params: Promise.resolve({ id: "w1" }),
    });
    expect(response.status).toBe(404);
    expect(inspectMock).not.toHaveBeenCalled();
  });

  it("returns private no-store capabilities for an owned Work", async () => {
    getSessionUserIdMock.mockResolvedValue("user-1");
    findFirstMock.mockResolvedValue({
      id: "w1",
      userId: "user-1",
      directoryPath: "C:\\work\\demo",
      hostname: "devbox",
      defaultEngine: "CLI",
      sessionPair: null,
      runs: [],
    });
    inspectMock.mockResolvedValue({
      workId: "w1",
      availableOnHost: true,
      unavailableReason: null,
      paired: false,
      activeScopes: [{ scope: "COPILOT", label: "Copilot CLI", sessionId: null }],
      hasCaseIqMcpConfigTab: false,
      skills: [],
      mcpServers: [],
      warnings: [],
    });

    const response = await GET(new NextRequest("http://localhost/api/works/w1/capabilities"), {
      params: Promise.resolve({ id: "w1" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      workId: "w1",
      availableOnHost: true,
    });
  });
});
