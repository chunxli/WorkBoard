import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

import { openDirectoryInVSCode } from "./local-vscode";

const cleanupPaths: string[] = [];

describe("local VS Code opener", () => {
  beforeEach(() => {
    spawn.mockReset();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(cleanupPaths.splice(0).map((entry) => rm(entry, { recursive: true, force: true })));
  });

  it.skipIf(process.platform !== "win32")("spawns Code.exe directly without cmd.exe or batch metacharacter expansion", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "workboard-vscode-"));
    cleanupPaths.push(root);
    const fakeCodeExe = path.join(root, "Code.exe");
    await writeFile(fakeCodeExe, "");
    vi.stubEnv("WORKBOARD_VSCODE_EXECUTABLE", fakeCodeExe);

    const directoryWithMetachars = path.join(root, "proj & calc (1) %PATH%");
    await mkdir(directoryWithMetachars);

    const child = new EventEmitter() as EventEmitter & { unref: ReturnType<typeof vi.fn> };
    child.unref = vi.fn();
    spawn.mockImplementation(() => {
      queueMicrotask(() => child.emit("spawn"));
      return child;
    });

    await openDirectoryInVSCode(directoryWithMetachars);

    expect(spawn).toHaveBeenCalledWith(
      path.resolve(fakeCodeExe),
      [path.resolve(directoryWithMetachars)],
      { detached: true, stdio: "ignore", shell: false, windowsHide: false }
    );
    expect(spawn.mock.calls[0]?.[0]).not.toBe("cmd.exe");
    expect(child.unref).toHaveBeenCalledOnce();
  });
});
