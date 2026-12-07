import { appendFile, mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  normalizeConversationEvent,
  readSessionConversationPage,
  redactSensitiveToolOutput,
} from "./session-conversation";
import { createLineStreamRedactor } from "./secret-redaction";
import { captureDirectorySnapshot, isSensitiveSnapshotPath } from "./directory-snapshot";

const directories: string[] = [];
const sessionId = "12345678-1234-4234-8234-123456789abc";
async function fixture(content: string | Buffer) {
  const baseDirectory = await mkdtemp(path.join(tmpdir(), "workboard-conversation-"));
  directories.push(baseDirectory);
  const directory = path.join(baseDirectory, "session-state", sessionId);
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, "events.jsonl");
  await writeFile(file, content);
  return { baseDirectory, file };
}
const message = (content: string) => JSON.stringify({ type: "user.message", data: { content } }) + "\n";
const mcpCall = (id: string, mcpServerName: string) => JSON.stringify({
  type: "tool.execution_start", id, data: { toolCallId: id, mcpServerName, arguments: { secret: "not usage metadata" } },
}) + "\n";
const mcpFailure = (toolCallId: string) => JSON.stringify({
  type: "tool.execution_complete", data: { toolCallId, success: false },
}) + "\n";
const skill = (id: string, name: string) => JSON.stringify({ type: "skill.invoked", id, data: { name, content: "Not usage metadata" } }) + "\n";
afterEach(async () => { await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))); });

describe("full-session usage alongside paged history", () => {
  it("counts calls outside the visible page and preserves a distinct summary per session file", async () => {
    const state = await fixture(mcpCall("first", "Example") + skill("one", "review") + message("x".repeat(512)) +
      message("Next Follow Up") + mcpCall("second", "Example") + mcpFailure("first") + message("latest"));
    const other = await fixture(mcpCall("first", "Other session"));
    const first = await readSessionConversationPage(sessionId, { ...state, includeUsage: true, pageBytes: 64 });
    expect(first.hasEarlier).toBe(true);
    expect(first.events.some((event) => event.sourceId === "first")).toBe(false);
    expect(first.sessionUsage).toEqual({ mcp: [{ name: "Example", count: 2, failedCount: 1 }], skills: [{ name: "review", count: 1 }], partial: false });
    expect((await readSessionConversationPage(sessionId, { ...other, includeUsage: true })).sessionUsage)
      .toEqual({ mcp: [{ name: "Other session", count: 1, failedCount: 0 }], skills: [], partial: false });
    const earlier = await readSessionConversationPage(sessionId, { ...state, before: first.previousCursor! });
    expect(earlier).not.toHaveProperty("sessionUsage");
  });

  it("reuses unchanged summaries and updates an append only once even with concurrent polls", async () => {
    const state = await fixture(mcpCall("first", "Example"));
    const options = { ...state, includeUsage: true };
    const first = await readSessionConversationPage(sessionId, options);
    expect((await readSessionConversationPage(sessionId, options)).sessionUsage).toBe(first.sessionUsage);
    await appendFile(state.file, mcpCall("second", "Example") + mcpCall("first", "Example") + skill("one", "review"));
    const pages = await Promise.all(Array.from({ length: 4 }, () =>
      readSessionConversationPage(sessionId, { ...options, cursor: first.nextCursor })));
    for (const page of pages) {
      expect(page.sessionUsage).toEqual({ mcp: [{ name: "Example", count: 2, failedCount: 0 }], skills: [{ name: "review", count: 1 }], partial: false });
      expect(page.sessionUsage).toBe(pages[0].sessionUsage);
    }
    expect(first.sessionUsage?.mcp[0].count).toBe(1);
  });

  it("updates the cached failure count on an appended completion without changing totals or older snapshots", async () => {
    const state = await fixture(mcpCall("pending", "Example"));
    const options = { ...state, includeUsage: true };
    const first = await readSessionConversationPage(sessionId, options);
    await appendFile(state.file, mcpFailure("pending") + mcpFailure("pending"));
    const later = await readSessionConversationPage(sessionId, { ...options, cursor: first.nextCursor });
    expect(later.sessionUsage?.mcp).toEqual([{ name: "Example", count: 1, failedCount: 1 }]);
    expect(first.sessionUsage?.mcp).toEqual([{ name: "Example", count: 1, failedCount: 0 }]);
  });

  it("does not count a partial tail or count a completed record twice once its newline is appended", async () => {
    const pending = Buffer.from(skill("invoked", "测试"));
    const split = pending.indexOf(Buffer.from("试")) + 1;
    const state = await fixture(Buffer.concat([Buffer.from(mcpCall("first", "Example")), pending.subarray(0, split)]));
    const options = { ...state, includeUsage: true };
    const partial = await readSessionConversationPage(sessionId, options);
    expect(partial.incompleteTail).toBe(true);
    expect(partial.sessionUsage).toMatchObject({ skills: [] });
    await appendFile(state.file, pending.subarray(split, -1));
    expect((await readSessionConversationPage(sessionId, options)).sessionUsage?.skills).toEqual([{ name: "测试", count: 1 }]);
    await appendFile(state.file, "\n" + skill("more", "测试"));
    expect((await readSessionConversationPage(sessionId, options)).sessionUsage?.skills).toEqual([{ name: "测试", count: 2 }]);
  });

  it("rebuilds counts when history is rewritten, truncated, or replaced", async () => {
    const initial = mcpCall("first", "McpOne") + skill("one", "review");
    const state = await fixture(initial);
    const options = { ...state, includeUsage: true };
    expect((await readSessionConversationPage(sessionId, options)).sessionUsage?.mcp).toEqual([{ name: "McpOne", count: 1, failedCount: 0 }]);
    await writeFile(state.file, initial.replace("McpOne", "McpTwo"));
    await utimes(state.file, new Date(), new Date(Date.now() + 1000));
    expect((await readSessionConversationPage(sessionId, options)).sessionUsage?.mcp).toEqual([{ name: "McpTwo", count: 1, failedCount: 0 }]);
    await writeFile(state.file, "");
    expect((await readSessionConversationPage(sessionId, options)).sessionUsage).toEqual({ mcp: [], skills: [], partial: false });
    await rename(state.file, state.file + ".old");
    await writeFile(state.file, mcpCall("third", "Replacement"));
    expect((await readSessionConversationPage(sessionId, options)).sessionUsage?.mcp).toEqual([{ name: "Replacement", count: 1, failedCount: 0 }]);
  });

  it("labels incomplete older usage evidence without damaging a readable latest page", async () => {
    const latest = "latest " + ".".repeat(64);
    const state = await fixture("{invalid}\n" + mcpCall("first", "Example") + message(latest));
    const page = await readSessionConversationPage(sessionId, { ...state, includeUsage: true, pageBytes: 64 });
    expect(page.events.map((event) => event.text)).toEqual([latest]);
    expect(page.sessionUsage).toEqual({ mcp: [{ name: "Example", count: 1, failedCount: 0 }], skills: [], partial: true });
  });
});

describe("session conversation history", () => {
  it("retains native attachment references without trusting them as registered Work files", () => {
    const event = normalizeConversationEvent({ type: "user.message", data: { content: "", attachments: [
      { type: "file", path: "C:\\synthetic\\image.png", displayName: "image.png" },
      { type: "directory", path: "C:\\outside", displayName: "Not a Work attachment" },
    ] } }, "fixture", 0);
    expect(event).toMatchObject({ role: "user", text: "", attachmentPaths: ["C:\\synthetic\\image.png"] });
    expect(event).not.toHaveProperty("attachments");
  });

  it("keeps every retained event reachable beyond the old log limit", async () => {
    const state = await fixture(Array.from({ length: 2105 }, (_, index) => message(`turn ${index}`)).join(""));
    let page = await readSessionConversationPage(sessionId, { ...state, pageBytes: 1024 });
    const seen = new Map(page.events.map((event) => [event.id, event.text]));
    let before = page.previousCursor;
    while (before) {
      const earlier = await readSessionConversationPage(sessionId, { ...state, before, pageBytes: 1024 });
      earlier.events.forEach((event) => seen.set(event.id, event.text));
      before = earlier.previousCursor;
    }
    while (page.hasMore) {
      page = await readSessionConversationPage(sessionId, { ...state, cursor: page.nextCursor, pageBytes: 1024 });
      page.events.forEach((event) => seen.set(event.id, event.text));
    }
    expect(seen.size).toBe(2105);
    expect([...seen.values()]).toContain("turn 0");
    expect([...seen.values()]).toContain("turn 2104");
  });

  it("does not consume a partial UTF-8/JSON tail before the writer finishes it", async () => {
    const utf8 = Buffer.from(message("\u4f60\u597d"));
    const state = await fixture(Buffer.concat([Buffer.from(message("first")), utf8.subarray(0, utf8.length - 6)]));
    const first = await readSessionConversationPage(sessionId, state);
    expect(first.events.map((event) => event.text)).toEqual(["first"]);
    expect(first.incompleteTail).toBe(true);
    await appendFile(state.file, utf8.subarray(utf8.length - 6));
    const next = await readSessionConversationPage(sessionId, { ...state, cursor: first.nextCursor });
    expect(next.events.map((event) => event.text)).toEqual(["\u4f60\u597d"]);
    expect(next.incompleteTail).toBe(false);
  });

  it("polls new events without repeating the previous page", async () => {
    const state = await fixture(message("same"));
    const first = await readSessionConversationPage(sessionId, state);
    await appendFile(state.file, message("same"));
    const next = await readSessionConversationPage(sessionId, { ...state, cursor: first.nextCursor });
    expect(next.events).toHaveLength(1);
    expect(next.events[0].id).not.toBe(first.events[0].id);
    expect((await readSessionConversationPage(sessionId, { ...state, cursor: next.nextCursor })).events).toEqual([]);
  });

  it("requires reset on truncation or replacement and rejects another session cursor", async () => {
    const state = await fixture(message("original"));
    const first = await readSessionConversationPage(sessionId, state);
    await writeFile(state.file, "");
    await expect(readSessionConversationPage(sessionId, { ...state, cursor: first.nextCursor })).rejects.toMatchObject({ reset: true });
    await writeFile(state.file, message("original"));
    const current = await readSessionConversationPage(sessionId, state);
    await rename(state.file, state.file + ".old");
    await writeFile(state.file, message("original"));
    await expect(readSessionConversationPage(sessionId, { ...state, cursor: current.nextCursor })).rejects.toMatchObject({ reset: true });
    await expect(readSessionConversationPage("22345678-1234-4234-8234-123456789abc", { ...state, cursor: current.nextCursor })).rejects.toThrow("Invalid conversation cursor");
  });

  it("accepts a complete non-newline record and reports corrupt interior records", async () => {
    const state = await fixture(message("complete").trimEnd());
    expect((await readSessionConversationPage(sessionId, state)).events[0].text).toBe("complete");
    await writeFile(state.file, "{broken}\n");
    await expect(readSessionConversationPage(sessionId, state)).rejects.toMatchObject({ status: 422 });
  });

  it("detects a same-size rewrite even when the session retains its first and last bytes", async () => {
    const original = Array.from({ length: 30 }, () => message("original")).join("");
    const state = await fixture(original);
    const first = await readSessionConversationPage(sessionId, state);
    const middle = message("original").length * 15;
    await writeFile(state.file, original.slice(0, middle) + original.slice(middle).replace("original", "modified"));
    await utimes(state.file, new Date(), new Date(Date.now() + 1000));
    await expect(readSessionConversationPage(sessionId, { ...state, cursor: first.nextCursor })).rejects.toMatchObject({ reset: true });
  });

  it("keeps oversized records explicit and does not lose subsequent turns", async () => {
    const state = await fixture(message("x".repeat(8 * 1024 * 1024 + 1)) + message("following turn"));
    const page = await readSessionConversationPage(sessionId, { ...state, cursor: undefined });
    let forward = page;
    const texts = page.events.map((event) => event.text);
    while (forward.hasMore) {
      forward = await readSessionConversationPage(sessionId, { ...state, cursor: forward.nextCursor });
      texts.push(...forward.events.map((event) => event.text));
    }
    expect(texts).toContain("following turn");
    let before = page.previousCursor;
    let largeRecord = page.events.some((event) => event.type === "oversized.event");
    while (before) {
      const earlier = await readSessionConversationPage(sessionId, { ...state, before });
      largeRecord ||= earlier.events.some((event) => event.type === "oversized.event");
      before = earlier.previousCursor;
    }
    expect(largeRecord).toBe(true);
  });

  it("preserves tools and subagent messages without exposing session configuration", () => {
    expect(normalizeConversationEvent({ type: "assistant.message", agentId: "agent-1", data: { content: "Agent answer" } }, "source", 1))
      .toMatchObject({ role: "assistant", agentId: "agent-1", text: "Agent answer" });
    expect(normalizeConversationEvent({ type: "tool.execution_complete", data: { toolCallId: "call-1", success: false, result: { detailedContent: "Tool error" } } }, "source", 2))
      .toMatchObject({ role: "tool", toolCallId: "call-1", status: "failed", text: "Tool error" });
    expect(normalizeConversationEvent({ type: "session.start", data: { secret: "private" } }, "source", 0)?.text).toBe("");
  });

  it("correlates Steering only through the transport message ID carried in event data", () => {
    expect(normalizeConversationEvent({
      id: "unrelated-event-id",
      type: "user.message",
      data: { content: "Steered instruction", messageId: "transport-message-id" },
    }, "source", 0)).toMatchObject({
      sourceId: "unrelated-event-id",
      messageId: "transport-message-id",
      text: "Steered instruction",
    });
  });

  it("redacts bearer tokens, Basic/Token auth headers, PATs, and secret JSON fields in tool completion outputs", () => {
    const raw =
      'Authorization: Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.secretpayload and Authorization: Basic dXNlcjpzZWNyZXRwYXNz and Authorization: Token super_secret_token_999 and CLIENT_SECRET="quoted-secret-123" and PASSWORD=\'single-secret-456\' and ghp_1234567890abcdefghijklmnopqrstuvwx and {"access_token":"top-secret-value","password":"Password123!"}';
    const scrubbed = redactSensitiveToolOutput(raw);
    expect(scrubbed).not.toContain("dXNlcjpzZWNyZXRwYXNz");
    expect(scrubbed).not.toContain("super_secret_token_999");
    expect(scrubbed).not.toContain("quoted-secret-123");
    expect(scrubbed).not.toContain("single-secret-456");
    expect(scrubbed).not.toContain("Password123!");

    const toolComplete = normalizeConversationEvent(
      {
        type: "tool.execution_complete",
        data: {
          toolCallId: "call-sec",
          success: true,
          result: { apiKey: "sk-live-secret-12345", password: "Password123!", ok: true },
        },
      },
      "source",
      3,
    );
    expect(toolComplete?.text).not.toContain("sk-live-secret-12345");
    expect(toolComplete?.text).not.toContain("Password123!");
    expect(toolComplete?.text).toContain("[redacted]");

    const streamRedactor = createLineStreamRedactor();
    const pemLines = [
      "before",
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEpAIBAAKCAQEAsecretkeybodyline1",
      "MIIEpAIBAAKCAQEAsecretkeybodyline2",
      "-----END RSA PRIVATE KEY-----",
      "after",
    ].map((line) => streamRedactor(line));
    expect(pemLines.join("\n")).toContain("[redacted-private-key]");
    expect(pemLines.join("\n")).not.toContain("secretkeybodyline1");
    expect(pemLines.join("\n")).not.toContain("secretkeybodyline2");
    expect(pemLines[0]).toBe("before");
    expect(pemLines[5]).toBe("after");

    // Unterminated PEM header followed by normal prose must recover instead of blanking the rest of the run
    const unterminatedRedactor = createLineStreamRedactor();
    const mixedLines = [
      "-----BEGIN PRIVATE KEY-----",
      "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ==",
      "Normal log line after truncated snippet",
    ].map((line) => unterminatedRedactor(line));
    expect(mixedLines[0]).toBe("[redacted-private-key]");
    expect(mixedLines[1]).toBe("");
    expect(mixedLines[2]).toBe("Normal log line after truncated snippet");

    // Short-wrapped base64 PEM body lines must remain suppressed until the END marker
    const shortWrapRedactor = createLineStreamRedactor();
    const shortWrapLines = [
      "before",
      "-----BEGIN PRIVATE KEY-----",
      "MIIE",
      "vQIB",
      "AQ==",
      "-----END PRIVATE KEY-----",
      "after",
    ].map((line) => shortWrapRedactor(line));
    expect(shortWrapLines).toEqual(["before", "[redacted-private-key]", "", "", "", "", "after"]);
    expect(scrubbed).not.toContain("secretpayload");
    expect(scrubbed).not.toContain("ghp_1234567890");
    expect(scrubbed).not.toContain("top-secret-value");
    expect(
      normalizeConversationEvent(
        {
          type: "tool.execution_complete",
          data: { toolCallId: "call-sec", success: true, result: { content: raw } },
        },
        "source",
        3,
      )?.text,
    ).toBe(scrubbed);
  });

  it("hashes sensitive files in directory snapshots without capturing their raw secret plaintext", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "workboard-snapshot-sec-"));
    directories.push(dir);
    await writeFile(path.join(dir, ".env"), "AUTH_SECRET=super-secret-token\n", "utf8");
    await writeFile(path.join(dir, ".env.example"), "AUTH_SECRET=\n", "utf8");
    await writeFile(path.join(dir, "cert.key"), "-----BEGIN PRIVATE KEY-----\n", "utf8");
    await writeFile(path.join(dir, "README.md"), "# Safe readme\n", "utf8");

    expect(isSensitiveSnapshotPath(".env")).toBe(true);
    expect(isSensitiveSnapshotPath(".env.local")).toBe(true);
    expect(isSensitiveSnapshotPath(".env.example")).toBe(false);
    expect(isSensitiveSnapshotPath("keys/server.pem")).toBe(true);

    const snapshot = await captureDirectorySnapshot(dir);
    expect(snapshot.entries[".env"]?.sha256).toBeTruthy();
    expect(snapshot.entries[".env"]?.text).toBeUndefined();
    expect(snapshot.entries["cert.key"]?.text).toBeUndefined();
    expect(snapshot.entries[".env.example"]?.text).toBe("AUTH_SECRET=\n");
    expect(snapshot.entries["README.md"]?.text).toBe("# Safe readme\n");
  });
});