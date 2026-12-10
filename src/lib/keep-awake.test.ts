import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn as realSpawn } from "node:child_process";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const childProcessMock = vi.hoisted(() => ({
  spawn: vi.fn(),
  useRealSpawn: false,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) =>
      childProcessMock.useRealSpawn
        ? actual.spawn(...args)
        : childProcessMock.spawn(...args),
  };
});

import {
  acquireActiveRunKeepAwake,
  buildWindowsKeepAwakeScript,
  getKeepAwakeStateForTests,
  preventSystemSleep,
  resetKeepAwakeForTests,
  resolveDisplayAwakeMode,
} from "./keep-awake";

interface FakeChild extends EventEmitter {
  stdin: PassThrough;
  kill: ReturnType<typeof vi.fn>;
  written: string[];
}

function makeFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  const stdin = new PassThrough();
  const written: string[] = [];
  const origWrite = stdin.write.bind(stdin);
  stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
    written.push(String(chunk));
    return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof stdin.write;
  child.stdin = stdin;
  child.written = written;
  child.kill = vi.fn();
  return child;
}

const originalPreventSleep = process.env.CODEBOARD_PREVENT_SLEEP;
const originalDisplayMode = process.env.CODEBOARD_KEEP_DISPLAY_AWAKE_DURING_RUNS;

beforeEach(() => {
  childProcessMock.useRealSpawn = false;
  childProcessMock.spawn.mockReset();
  delete process.env.CODEBOARD_PREVENT_SLEEP;
  delete process.env.CODEBOARD_KEEP_DISPLAY_AWAKE_DURING_RUNS;
  resetKeepAwakeForTests();
});

afterEach(() => {
  resetKeepAwakeForTests();
  if (originalPreventSleep === undefined) delete process.env.CODEBOARD_PREVENT_SLEEP;
  else process.env.CODEBOARD_PREVENT_SLEEP = originalPreventSleep;
  if (originalDisplayMode === undefined) delete process.env.CODEBOARD_KEEP_DISPLAY_AWAKE_DURING_RUNS;
  else process.env.CODEBOARD_KEEP_DISPLAY_AWAKE_DURING_RUNS = originalDisplayMode;
  vi.restoreAllMocks();
});

describe("keep-awake Modern Standby support", () => {
  it("parses CODEBOARD_KEEP_DISPLAY_AWAKE_DURING_RUNS modes cleanly", () => {
    expect(resolveDisplayAwakeMode(undefined)).toBe("true");
    expect(resolveDisplayAwakeMode("")).toBe("true");
    expect(resolveDisplayAwakeMode("true")).toBe("true");
    expect(resolveDisplayAwakeMode("ac-only")).toBe("ac-only");
    expect(resolveDisplayAwakeMode("AC")).toBe("ac-only");
    expect(resolveDisplayAwakeMode("false")).toBe("false");
    expect(resolveDisplayAwakeMode("off")).toBe("false");
  });

  it("transitions Windows helper between idle and active across overlapping runs and releases idempotently", () => {
    if (process.platform !== "win32") return;
    const child = makeFakeChild();
    childProcessMock.spawn.mockReturnValue(child);
    vi.spyOn(console, "log").mockImplementation(() => {});

    preventSystemSleep();
    expect(childProcessMock.spawn).toHaveBeenCalledOnce();
    expect(getKeepAwakeStateForTests()).toEqual({
      enabled: true,
      activeRuns: 0,
      mode: "idle",
      hasProcess: true,
    });
    expect(child.written).toEqual([]);

    const releaseFirst = acquireActiveRunKeepAwake();
    expect(child.written).toEqual(["active\n"]);
    expect(getKeepAwakeStateForTests().activeRuns).toBe(1);

    // Overlapping second Run keeps active mode without redundant writes.
    const releaseSecond = acquireActiveRunKeepAwake();
    expect(child.written).toEqual(["active\n"]);
    expect(getKeepAwakeStateForTests().activeRuns).toBe(2);

    // Releasing first Run keeps active mode until second also completes; double-release is a no-op.
    releaseFirst();
    releaseFirst();
    expect(getKeepAwakeStateForTests().activeRuns).toBe(1);
    expect(child.written).toEqual(["active\n"]);

    // Final release returns immediately to idle.
    releaseSecond();
    expect(getKeepAwakeStateForTests().activeRuns).toBe(0);
    expect(child.written).toEqual(["active\n", "idle\n"]);
  });

  it("does not spawn a helper when preventSystemSleep was not enabled or CODEBOARD_PREVENT_SLEEP=false", () => {
    const release = acquireActiveRunKeepAwake();
    expect(childProcessMock.spawn).not.toHaveBeenCalled();
    release();

    process.env.CODEBOARD_PREVENT_SLEEP = "false";
    preventSystemSleep();
    const releaseDisabled = acquireActiveRunKeepAwake();
    expect(childProcessMock.spawn).not.toHaveBeenCalled();
    releaseDisabled();
  });

  it("starts directly in active mode if a Run is already held when preventSystemSleep initializes", () => {
    if (process.platform !== "win32") return;
    const child = makeFakeChild();
    childProcessMock.spawn.mockReturnValue(child);
    vi.spyOn(console, "log").mockImplementation(() => {});

    const release = acquireActiveRunKeepAwake();
    preventSystemSleep();
    const args = childProcessMock.spawn.mock.calls[0]?.[1] as string[];
    const encoded = args[args.indexOf("-EncodedCommand") + 1];
    const decoded = Buffer.from(encoded, "base64").toString("utf16le");
    expect(decoded).toContain("$mode = 'active'");
    expect(child.written).toEqual([]);

    release();
    expect(child.written).toEqual(["idle\n"]);
  });

  it.runIf(process.platform === "win32")(
    "runs the real Windows PowerShell keep-awake helper cleanly through active -> idle -> exit",
    async () => {
      childProcessMock.useRealSpawn = true;
      try {
        const script = buildWindowsKeepAwakeScript({
          parentPid: process.pid,
          displayMode: "true",
          initialMode: "idle",
        });
        const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
        const encoded = Buffer.from(script, "utf16le").toString("base64");
        const child = realSpawn(
          path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
          { cwd: system32, stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
        );

        let stderr = "";
        child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });

        child.stdin.write("active\n");
        child.stdin.write("idle\n");
        child.stdin.end("exit\n");

        const exitCode = await new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.once("exit", (code) => resolve(code));
        });
        expect(exitCode).toBe(0);
        // PowerShell 5.1 may emit a benign CLIXML progress banner before script execution; ensure no error records.
        expect(stderr).not.toMatch(/S="error"|Exception|ParserError/i);
      } finally {
        childProcessMock.useRealSpawn = false;
      }
    },
    20_000,
  );
});
