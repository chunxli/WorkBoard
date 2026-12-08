import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CaseIqIntegrationError } from "@/lib/caseiq-errors";
import type { CaseIqHostInstallationStatus } from "@/lib/caseiq-options";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  local: vi.fn(),
  summary: vi.fn(),
  save: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("@/lib/session", () => ({ getSessionUserId: mocks.user }));
vi.mock("@/lib/local-terminal-policy", () => ({ localTerminalAvailable: mocks.local }));
vi.mock("@/lib/caseiq-installation", () => ({
  getCaseIqHostInstallationSummary: mocks.summary,
  saveCaseIqHostRegistration: mocks.save,
  clearCaseIqHostRegistration: mocks.clear,
}));

import { DELETE, GET, PUT } from "./route";

const unconfiguredSummary: CaseIqHostInstallationStatus = {
  availableOnHost: true,
  source: "none",
  configured: false,
  launchable: false,
  editableInUi: true,
  root: null,
  reason: "Configure the trusted CaseIQ installation on this WorkBoard host (Settings → CaseIQ installation).",
  sourceCommit: null,
  sourceBranch: null,
  sourceDirty: false,
  nativeVersion: null,
  packCount: 0,
  webExecutionSupported: false,
  webExecutionReason: null,
  warnings: [],
};

const readySummary: CaseIqHostInstallationStatus = {
  ...unconfiguredSummary,
  source: "file",
  configured: true,
  launchable: true,
  root: "C:\\Dev\\CaseIQ",
  reason: null,
  sourceCommit: "a".repeat(40),
  sourceBranch: "main",
  nativeVersion: "1.0.107",
  packCount: 103,
  webExecutionSupported: true,
};

function put(body: unknown, headers: Record<string, string> = {}) {
  return PUT(
    new NextRequest("http://localhost/api/caseiq/installation", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: "http://localhost", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue("owner");
  mocks.local.mockReturnValue(true);
  mocks.summary.mockResolvedValue(unconfiguredSummary);
  mocks.save.mockResolvedValue(readySummary);
  mocks.clear.mockResolvedValue(unconfiguredSummary);
});

describe("CaseIQ host installation API", () => {
  it("requires authentication and forwards local-host visibility to GET summary", async () => {
    const ok = await GET(new NextRequest("http://localhost/api/caseiq/installation"));
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toContain("no-store");
    expect(mocks.summary).toHaveBeenCalledWith({ allowHostPaths: true });

    mocks.local.mockReturnValueOnce(false);
    await GET(new NextRequest("http://localhost/api/caseiq/installation"));
    expect(mocks.summary).toHaveBeenLastCalledWith({ allowHostPaths: false });

    mocks.user.mockResolvedValue(null);
    expect((await GET(new NextRequest("http://localhost/api/caseiq/installation"))).status).toBe(401);
    expect((await put({ root: "C:\\Dev\\CaseIQ" })).status).toBe(401);
    expect((await DELETE(new NextRequest("http://localhost/api/caseiq/installation", { method: "DELETE" }))).status).toBe(401);
  });

  it("verifies and saves a local CaseIQ path on PUT and clears it on DELETE", async () => {
    const saved = await put({ root: "C:\\Dev\\CaseIQ" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual(readySummary);
    expect(mocks.save).toHaveBeenCalledWith("C:\\Dev\\CaseIQ");

    const cleared = await DELETE(
      new NextRequest("http://localhost/api/caseiq/installation", {
        method: "DELETE",
        headers: { Origin: "http://localhost" },
      }),
    );
    expect(cleared.status).toBe(200);
    expect(mocks.clear).toHaveBeenCalledOnce();
  });

  it("rejects remote hosts, foreign origins, invalid content types, invalid payloads, and env-override conflicts", async () => {
    expect((await put({ root: "C:\\Dev\\CaseIQ" }, { Origin: "https://evil.example" })).status).toBe(403);
    mocks.local.mockReturnValueOnce(false);
    expect((await put({ root: "C:\\Dev\\CaseIQ" })).status).toBe(403);
    mocks.local.mockReturnValueOnce(false);
    expect((await DELETE(new NextRequest("http://localhost/api/caseiq/installation", { method: "DELETE" }))).status).toBe(403);
    expect((await put({ root: "C:\\Dev\\CaseIQ" }, { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await put({ root: "   " })).status).toBe(400);
    expect((await put({ root: "C:\\Dev\\CaseIQ", extra: true })).status).toBe(400);

    mocks.save.mockRejectedValueOnce(new CaseIqIntegrationError("Controlled by WORKBOARD_CASEIQ_ROOT.", 409));
    expect((await put({ root: "C:\\Dev\\CaseIQ" })).status).toBe(409);
  });
});
