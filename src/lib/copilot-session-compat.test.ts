import { mkdtemp, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as copilotProcess from "./copilot-process";
import {
  assertCopilotSessionNotInUse,
  copilotSessionExists,
  copilotSessionHasHistory,
  processIsAlive,
  readCopilotSessionSnapshot,
  readCompatibleCopilotSessionEvents,
  repairLegacyCopilotSessionEvents,
  resetProcessIdentityCacheForTests,
  upgradeLegacyPermissionEvent,
  upgradeLegacySessionContent,
} from "./copilot-session-compat";

const cleanupPaths: string[] = [];

afterEach(async () => {
  resetProcessIdentityCacheForTests();
  vi.restoreAllMocks();
  await Promise.all(
    cleanupPaths.splice(0).map((entry) => rm(entry, { recursive: true, force: true }))
  );
});

async function createSession(content: string) {
  const baseDirectory = await mkdtemp(path.join(os.tmpdir(), "workboard-session-compat-"));
  cleanupPaths.push(baseDirectory);
  const sessionId = "12345678-1234-4234-8234-123456789abc";
  const sessionDirectory = path.join(baseDirectory, "session-state", sessionId);
  const eventsPath = path.join(sessionDirectory, "events.jsonl");
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(eventsPath, content, "utf8");
  return { baseDirectory, sessionId, sessionDirectory, eventsPath };
}

describe("Copilot session compatibility", () => {
  it("only considers a process stopped when its PID no longer exists", () => {
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("No such process"), { code: "ESRCH" }); });
    expect(processIsAlive(12345)).toBe(false);
  });

  it("keeps an inaccessible process active rather than treating it as closed", () => {
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("Operation not permitted"), { code: "EPERM" }); });
    expect(processIsAlive(12345)).toBe(true);
  });

  it("propagates an unrecognized process-check failure instead of proving inactivity", () => {
    const error = Object.assign(new Error("Process lookup failed"), { code: "EACCES" });
    vi.spyOn(process, "kill").mockImplementation(() => { throw error; });
    expect(() => processIsAlive(12345)).toThrow(error);
  });

  it("does not rewrite a session whose lock owner cannot be signalled", async () => {
    const content = '{"type":"session.permissions_changed","data":{"previousMode":"manual","mode":"allow-all"}}\n';
    const session = await createSession(content);
    await writeFile(path.join(session.sessionDirectory, "inuse.12345.lock"), "");
    vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("Operation not permitted"), { code: "EPERM" }); });
    await expect(repairLegacyCopilotSessionEvents(session.sessionId, session.baseDirectory)).rejects.toThrow("still active");
    expect(await readFile(session.eventsPath, "utf8")).toBe(content);
  });

  it("reads active sessions without rewriting an incomplete trailing record", async () => {
    const content = '{"type":"session.start"}\n{"type":"assistant.message"';
    const session = await createSession(content);
    await writeFile(path.join(session.sessionDirectory, `inuse.${process.pid}.lock`), "");
    const snapshot = await readCopilotSessionSnapshot(session.sessionId, session.baseDirectory);
    expect(snapshot.events).toEqual([{ type: "session.start" }]);
    expect(snapshot.incompleteTail).toBe(true);
    expect(await readFile(session.eventsPath, "utf8")).toBe(content);
    await writeFile(session.eventsPath, `${content}}\n`);
    const completed = await readCopilotSessionSnapshot(session.sessionId, session.baseDirectory);
    expect(completed.events).toHaveLength(2);
    expect(completed.incompleteTail).toBe(false);

    const { analyzeCopilotSessionEvents } = await import("./copilot-session-insights");
    const truncatedInsights = analyzeCopilotSessionEvents(
      [{ type: "assistant.message", data: { content: "Earlier final output" } }, { type: "session.task_complete" }],
      0,
      true,
    );
    expect(truncatedInsights.incompleteTail).toBe(true);
    expect(truncatedInsights.completion.taskComplete).toBe(false);
    expect(truncatedInsights.completion.sessionIdle).toBe(false);
  });

  it("accepts a complete final record without a newline but rejects corrupt interior records", async () => {
    const session = await createSession('{"type":"session.start"}');
    expect((await readCopilotSessionSnapshot(session.sessionId, session.baseDirectory)).events).toHaveLength(1);
    await writeFile(session.eventsPath, '{bad json}\n{"type":"session.start"}\n');
    await expect(readCopilotSessionSnapshot(session.sessionId, session.baseDirectory)).rejects.toThrow("invalid JSON at line 1");
  });

  it("distinguishes persisted sessions from allocated-only IDs", async () => {
    const session = await createSession('{"type":"session.start"}\n');

    await expect(copilotSessionExists(session.sessionId, session.baseDirectory)).resolves.toBe(true);
    await rm(session.eventsPath);
    await expect(copilotSessionExists(session.sessionId, session.baseDirectory)).resolves.toBe(false);
  });

  it("requires nonempty recorded history without changing legacy existence semantics", async () => {
    const session = await createSession("");
    await expect(copilotSessionExists(session.sessionId, session.baseDirectory)).resolves.toBe(true);
    await expect(copilotSessionHasHistory(session.sessionId, session.baseDirectory)).resolves.toBe(false);
    await writeFile(session.eventsPath, '{"type":"session.start"}\n', "utf8");
    await expect(copilotSessionHasHistory(session.sessionId, session.baseDirectory)).resolves.toBe(true);
    await rm(session.eventsPath);
    await expect(copilotSessionHasHistory(session.sessionId, session.baseDirectory)).resolves.toBe(false);
  });

  it("maps legacy permission transitions in both directions", () => {
    const enabled = upgradeLegacyPermissionEvent({
      type: "session.permissions_changed",
      data: { previousMode: "manual", mode: "allow-all" },
    });
    expect(enabled).toEqual({
      changed: true,
      event: {
        type: "session.permissions_changed",
        data: {
          previousAllowAllPermissions: false,
          allowAllPermissions: true,
          previousAllowAllPermissionMode: "off",
          allowAllPermissionMode: "on",
        },
      },
    });

    const disabled = upgradeLegacyPermissionEvent({
      type: "session.permissions_changed",
      data: { previousMode: "allow-all", mode: "manual" },
    });
    expect(disabled.event).toMatchObject({
      data: {
        previousAllowAllPermissions: true,
        allowAllPermissions: false,
        previousAllowAllPermissionMode: "on",
        allowAllPermissionMode: "off",
      },
    });
  });

  it("reports malformed JSON with its line number", () => {
    expect(() => upgradeLegacySessionContent('{"type":"session.start"}\n{bad json}\n')).toThrow(
      "invalid JSON at line 2"
    );
  });

  it("backs up and atomically repairs a session only once", async () => {
    const original = [
      JSON.stringify({ type: "session.start", data: { sessionId: "test" } }),
      JSON.stringify({
        type: "session.permissions_changed",
        data: { previousMode: "manual", mode: "allow-all" },
      }),
      "",
    ].join("\n");
    const session = await createSession(original);

    const repaired = await repairLegacyCopilotSessionEvents(
      session.sessionId,
      session.baseDirectory
    );
    expect(repaired.repairedEvents).toBe(1);
    expect(repaired.eventCount).toBe(2);
    expect(repaired.backupPath).not.toBeNull();
    expect(await readFile(repaired.backupPath!, "utf8")).toBe(original);

    const events = await readCompatibleCopilotSessionEvents(
      session.sessionId,
      session.baseDirectory
    );
    expect(events[1]).toMatchObject({
      data: { previousAllowAllPermissions: false, allowAllPermissions: true },
    });
    await expect(
      repairLegacyCopilotSessionEvents(session.sessionId, session.baseDirectory)
    ).resolves.toEqual({ repairedEvents: 0, backupPath: null, eventCount: 2 });
  });

  it("refuses to rewrite a session held by a live process", async () => {
    const session = await createSession(
      `${JSON.stringify({
        type: "session.permissions_changed",
        data: { previousMode: "manual", mode: "allow-all" },
      })}\n`
    );
    await writeFile(path.join(session.sessionDirectory, `inuse.${process.pid}.lock`), "", "utf8");

    await expect(
      repairLegacyCopilotSessionEvents(session.sessionId, session.baseDirectory)
    ).rejects.toThrow("still active");
    expect(await readFile(session.eventsPath, "utf8")).toContain('"previousMode":"manual"');
  });

  it("ignores stale locks whose PID was recycled to a process started after the lock file", async () => {
    const session = await createSession('{"type":"session.start"}\n');
    const lockPath = path.join(session.sessionDirectory, `inuse.${process.pid}.lock`);
    await writeFile(lockPath, String(process.pid), "utf8");
    // Lock file was created 10 minutes before this Node process started -> PID reuse.
    const beforeCurrentProcess = new Date(Date.now() - Math.floor(process.uptime() * 1_000) - 10 * 60 * 1_000);
    await utimes(lockPath, beforeCurrentProcess, beforeCurrentProcess);

    await expect(
      assertCopilotSessionNotInUse(session.sessionId, session.baseDirectory)
    ).resolves.toBeUndefined();
  });

  it("ignores stale locks from before the current OS boot even if process.kill returns EPERM", async () => {
    const session = await createSession('{"type":"session.start"}\n');
    const lockPath = path.join(session.sessionDirectory, "inuse.12345.lock");
    await writeFile(lockPath, "12345", "utf8");
    vi.spyOn(os, "uptime").mockReturnValue(120);
    const beforeBoot = new Date(Date.now() - 10 * 60 * 1_000);
    await utimes(lockPath, beforeBoot, beforeBoot);
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("Operation not permitted"), { code: "EPERM" });
    });

    await expect(
      assertCopilotSessionNotInUse(session.sessionId, session.baseDirectory)
    ).resolves.toBeUndefined();
  });

  it("ignores stale locks held by an unrelated non-Copilot process such as VS Code or copilotapp", async () => {
    const session = await createSession('{"type":"session.start"}\n');
    const lockPath = path.join(session.sessionDirectory, "inuse.29416.lock");
    await writeFile(lockPath, "29416", "utf8");
    vi.spyOn(process, "kill").mockImplementation(() => true);
    vi.spyOn(copilotProcess, "readLiveProcessIdentity").mockResolvedValueOnce({
      pid: 29416,
      name: "Code",
      startTimeMs: Date.now() - 60_000,
    });

    await expect(
      assertCopilotSessionNotInUse(session.sessionId, session.baseDirectory)
    ).resolves.toBeUndefined();

    resetProcessIdentityCacheForTests();
    vi.spyOn(copilotProcess, "readLiveProcessIdentity").mockResolvedValueOnce({
      pid: 29416,
      name: "copilotapp.exe",
      startTimeMs: Date.now() - 60_000,
    });
    await expect(
      assertCopilotSessionNotInUse(session.sessionId, session.baseDirectory)
    ).resolves.toBeUndefined();
  });

  it("fails closed when OS process inspection throws for a live post-boot lock", async () => {
    const session = await createSession('{"type":"session.start"}\n');
    await writeFile(path.join(session.sessionDirectory, "inuse.29416.lock"), "29416", "utf8");
    vi.spyOn(process, "kill").mockImplementation(() => true);
    vi.spyOn(copilotProcess, "readLiveProcessIdentity").mockRejectedValueOnce(new Error("PowerShell timed out"));

    await expect(
      assertCopilotSessionNotInUse(session.sessionId, session.baseDirectory)
    ).rejects.toThrow("still active");
  });

  it("still detects an active lock when an earlier lock file in the same directory is stale", async () => {
    const session = await createSession('{"type":"session.start"}\n');
    const staleLock = path.join(session.sessionDirectory, "inuse.29416.lock");
    const activeLock = path.join(session.sessionDirectory, `inuse.${process.pid}.lock`);
    await writeFile(staleLock, "29416", "utf8");
    await writeFile(activeLock, String(process.pid), "utf8");
    vi.spyOn(process, "kill").mockImplementation(() => true);
    vi.spyOn(copilotProcess, "readLiveProcessIdentity").mockImplementation(async (pid) =>
      pid === 29416
        ? { pid, name: "Code", startTimeMs: Date.now() + 60_000 }
        : { pid, name: "copilot.exe", startTimeMs: Date.now() - 60_000 },
    );

    await expect(
      assertCopilotSessionNotInUse(session.sessionId, session.baseDirectory)
    ).rejects.toThrow(`process ${process.pid}`);
  });

  it("classifies Copilot lock holder names and parses POSIX ps elapsed times", () => {
    expect(copilotProcess.isPotentialCopilotLockHolderName("copilot.exe")).toBe(true);
    expect(copilotProcess.isPotentialCopilotLockHolderName("copilot-runtime")).toBe(true);
    expect(copilotProcess.isPotentialCopilotLockHolderName("node.exe")).toBe(true);
    expect(copilotProcess.isPotentialCopilotLockHolderName("Code.exe")).toBe(false);
    expect(copilotProcess.isPotentialCopilotLockHolderName("copilotapp.exe")).toBe(false);
    expect(copilotProcess.isPotentialCopilotLockHolderName("msedge")).toBe(false);

    expect(copilotProcess.parsePosixPsElapsedMs("05:12")).toBe(312_000);
    expect(copilotProcess.parsePosixPsElapsedMs("02:05:12")).toBe(7_512_000);
    expect(copilotProcess.parsePosixPsElapsedMs("1-02:05:12")).toBe(93_912_000);
    expect(copilotProcess.parsePosixPsElapsedMs("invalid")).toBeNull();
  });
});