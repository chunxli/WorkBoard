import { describe, expect, it } from "vitest";
import {
  shouldOpenConversationLinkInNewTab,
  transformConversationImageSrc,
  transformConversationLinkHref,
} from "./conversation-links";

describe("transformConversationLinkHref", () => {
  const workId = "work-123";
  const sessionId = "9b3ec276-fed7-463a-8024-2986f6af99f7";

  it("rewrites file:// URIs inside a Work directory and preserves hash anchors", () => {
    const href = transformConversationLinkHref(
      "file:///C:/Users/alice/Cases/demo/work-results-1/copilot-cli/report.html#q7",
      { workId },
    );
    expect(href).toBe(
      "/api/works/work-123/files?target=C%3A%2FUsers%2Falice%2FCases%2Fdemo%2Fwork-results-1%2Fcopilot-cli%2Freport.html&open=1#q7",
    );
    expect(shouldOpenConversationLinkInNewTab(href)).toBe(true);
  });

  it("rewrites session-state/<uuid>/files/... URIs without exposing host directories in the URL", () => {
    const href = transformConversationLinkHref(
      `file:///C:/Users/alice/.workboard/caseiq/inst/native/${sessionId}/cases/_unclassified/sessions/${sessionId}/session-state/${sessionId}/files/icm-draft.html#sec`,
      { workId },
    );
    expect(href).toBe(
      `/api/works/work-123/files?sessionId=${sessionId}&sessionFile=icm-draft.html&open=1#sec`,
    );
    expect(shouldOpenConversationLinkInNewTab(href)).toBe(true);
  });

  it("rewrites Windows drive paths and strips optional :line:col suffixes", () => {
    const href = transformConversationLinkHref("C:/Users/alice/Cases/demo/src/index.ts:42:5", {
      workId,
    });
    expect(href).toBe(
      "/api/works/work-123/files?target=C%3A%2FUsers%2Falice%2FCases%2Fdemo%2Fsrc%2Findex.ts&open=1",
    );
  });

  it("rewrites relative file paths with optional paired lane and session fallback", () => {
    const href = transformConversationLinkHref("./reports/summary.html#top", {
      workId,
      lane: "CLI",
      sessionId,
    });
    expect(href).toBe(
      `/api/works/work-123/files?path=reports%2Fsummary.html&open=1&lane=CLI&sessionId=${sessionId}#top`,
    );
  });

  it("preserves external https URLs, hash fragments, and internal app routes", () => {
    const external = "https://learn.microsoft.com/en-us/azure/foundry";
    expect(transformConversationLinkHref(external, { workId })).toBe(external);
    expect(shouldOpenConversationLinkInNewTab(external)).toBe(true);

    expect(transformConversationLinkHref("#overview", { workId })).toBe("#overview");
    expect(shouldOpenConversationLinkInNewTab("#overview")).toBe(false);

    expect(transformConversationLinkHref("/runs/run-1", { workId })).toBe("/runs/run-1");
    expect(shouldOpenConversationLinkInNewTab("/runs/run-1")).toBe(false);
  });

  it.each([
    "javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:text/html,<script>alert(1)</script>",
    "file://remote-server/share/report.html",
    "\\\\remote-server\\share\\report.html",
    "//evil.example/payload",
    "/\\evil.example/phish",
    "\\/evil.example/phish",
    "/\t/evil.example/phish",
    "/\n/evil.example/phish",
    "../../etc/passwd",
  ])("blocks unsafe or traversal link %j", (unsafe) => {
    expect(transformConversationLinkHref(unsafe, { workId })).toBe("");
    expect(transformConversationLinkHref(unsafe)).toBe("");
  });

  it("blocks external and protocol-relative Markdown images while allowing inline raster data URIs and Work previews", () => {
    expect(transformConversationImageSrc("https://evil.example/exfil.png?secret=1", { workId })).toBe("");
    expect(transformConversationImageSrc("//evil.example/exfil.png", { workId })).toBe("");
    expect(transformConversationImageSrc("/\\evil.example/exfil.png", { workId })).toBe("");
    expect(transformConversationImageSrc("\\/evil.example/exfil.png", { workId })).toBe("");
    expect(transformConversationImageSrc("/\t/evil.example/exfil.png", { workId })).toBe("");
    expect(transformConversationImageSrc("data:image/svg+xml;base64,PHN2Zz4=", { workId })).toBe("");
    expect(transformConversationImageSrc("data:image/png;base64,iVBORw0KGgo=", { workId })).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );
    expect(transformConversationImageSrc("./charts/out.png", { workId })).toBe(
      "/api/works/work-123/files?path=charts%2Fout.png&open=1",
    );
  });
});
