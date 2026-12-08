import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { execFileSync } = vi.hoisted(() => ({ execFileSync: vi.fn() }));
vi.mock("node:child_process", async (original) => ({
  ...await original<typeof import("node:child_process")>(),
  execFileSync,
}));

import { createManagedRuntimeConnection, resolveCopilotCliExecutable } from "./copilot-sdk-runner";

const originalPlatform = process.platform;
const originalArch = process.arch;
const originalConfiguredPath = process.env.WORKBOARD_COPILOT_CLI_PATH;
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(targetPath: string, content = "placeholder"): string {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, content, "utf8");
  return targetPath;
}

beforeEach(() => {
  execFileSync.mockReset();
  delete process.env.WORKBOARD_COPILOT_CLI_PATH;
});

afterEach(() => {
  Object.defineProperty(process, "platform", { value: originalPlatform });
  Object.defineProperty(process, "arch", { value: originalArch });
  if (originalConfiguredPath === undefined) {
    delete process.env.WORKBOARD_COPILOT_CLI_PATH;
  } else {
    process.env.WORKBOARD_COPILOT_CLI_PATH = originalConfiguredPath;
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Copilot executable lookup", () => {
  it("hides the Windows lookup window and selects a directly spawnable executable", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    execFileSync.mockReturnValue("C:\\tools\\copilot.cmd\r\nC:\\Program Files\\Copilot\\copilot.exe\r\n");

    expect(resolveCopilotCliExecutable()).toBe("C:\\Program Files\\Copilot\\copilot.exe");
    expect(execFileSync).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/System32\\where\.exe$/i),
      ["copilot"],
      expect.objectContaining({
        cwd: expect.stringMatching(/System32$/i),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      }),
    );
  });

  it("unwraps npm global copilot.cmd to @github/copilot-win32-x64/copilot.exe and skips VS Code copilot-shim", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "arch", { value: "x64" });
    const root = createTempDir("wb-npm-global-");
    const cmdPath = writeFile(
      path.join(root, "copilot.cmd"),
      [
        "@ECHO off",
        "SET dp0=%~dp0",
        'IF EXIST "%dp0%\\node.exe" ( SET "_prog=%dp0%\\node.exe" ) ELSE ( SET "_prog=node" )',
        'endLocal & "%_prog%"  "%dp0%\\node_modules\\@github\\copilot\\npm-loader.js" %*',
      ].join("\r\n"),
    );
    writeFile(path.join(root, "node.exe"), "not-copilot");
    writeFile(path.join(root, "node_modules", "@github", "copilot", "npm-loader.js"), "// loader");
    const nativeBinary = writeFile(
      path.join(root, "node_modules", "@github", "copilot-win32-x64", "copilot.exe"),
      "MZ",
    );
    const vsCodeShim = "C:\\Users\\alice\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe";

    // Even when VS Code copilot-shim appears BEFORE or AFTER npm copilot.cmd, prefer the real native binary.
    execFileSync.mockReturnValue(`${vsCodeShim}\r\n${cmdPath}\r\n`);
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(nativeBinary));

    execFileSync.mockReturnValue(`${cmdPath}\r\n${vsCodeShim}\r\n`);
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(nativeBinary));
  });

  it("unwraps extensionless npm POSIX shim and .ps1 wrapper in non-standard subdirectories", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "arch", { value: "x64" });
    const root = createTempDir("wb-npm-posix-");
    const storeDir = path.join(root, "custom-store", "node_modules", "@github");
    writeFile(path.join(storeDir, "copilot", "npm-loader.js"), "// loader");
    const nativeBinary = writeFile(path.join(storeDir, "copilot-win32-x64", "copilot.exe"), "MZ");

    const posixShim = writeFile(
      path.join(root, "copilot"),
      '#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/custom-store/node_modules/@github/copilot/npm-loader.js" "$@"\n',
    );
    execFileSync.mockReturnValue(`${posixShim}\r\n`);
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(nativeBinary));

    const ps1Shim = writeFile(
      path.join(root, "copilot.ps1"),
      '$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\n& "node.exe" "$basedir/custom-store/node_modules/@github/copilot/npm-loader.js" $args\n',
    );
    execFileSync.mockReturnValue(`${ps1Shim}\r\n`);
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(nativeBinary));
  });

  it("prefers arm64 native binary on Windows ARM64 and falls back to x64 if only x64 is installed", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "arch", { value: "arm64" });
    const root = createTempDir("wb-npm-arm64-");
    const cmdPath = writeFile(
      path.join(root, "copilot.cmd"),
      '"%dp0%\\node_modules\\@github\\copilot\\npm-loader.js" %*\r\n',
    );
    writeFile(path.join(root, "node_modules", "@github", "copilot", "npm-loader.js"), "// loader");
    const x64Binary = writeFile(
      path.join(root, "node_modules", "@github", "copilot-win32-x64", "copilot.exe"),
      "MZ",
    );

    execFileSync.mockReturnValue(`${cmdPath}\r\n`);
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(x64Binary));

    const arm64Binary = writeFile(
      path.join(root, "node_modules", "@github", "copilot-win32-arm64", "copilot.exe"),
      "MZ",
    );
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(arm64Binary));
  });

  it("unwraps pnpm global .pnpm store layout on Windows", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "arch", { value: "x64" });
    const root = createTempDir("wb-pnpm-global-");
    const pnpmPkgDir = path.join(
      root,
      "global",
      "5",
      ".pnpm",
      "@github+copilot@1.0.118-3",
      "node_modules",
      "@github",
    );
    writeFile(path.join(pnpmPkgDir, "copilot", "npm-loader.js"), "// pnpm loader");
    const nativeBinary = writeFile(path.join(pnpmPkgDir, "copilot-win32-x64", "copilot.exe"), "MZ");
    const cmdPath = writeFile(
      path.join(root, "copilot.cmd"),
      '@node "%~dp0\\global\\5\\.pnpm\\@github+copilot@1.0.118-3\\node_modules\\@github\\copilot\\npm-loader.js" %*\r\n',
    );

    execFileSync.mockReturnValue(`${cmdPath}\r\n`);
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(nativeBinary));
  });

  it("follows chained Yarn v1 global .cmd wrappers on Windows", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "arch", { value: "x64" });
    const root = createTempDir("wb-yarn-global-");
    const outerCmd = writeFile(
      path.join(root, "bin", "copilot.cmd"),
      '@"%~dp0..\\Data\\global\\node_modules\\.bin\\copilot.cmd" %*\r\n',
    );
    writeFile(
      path.join(root, "Data", "global", "node_modules", ".bin", "copilot.cmd"),
      '@node "%~dp0\\..\\@github\\copilot\\npm-loader.js" %*\r\n',
    );
    writeFile(
      path.join(root, "Data", "global", "node_modules", "@github", "copilot", "npm-loader.js"),
      "// yarn loader",
    );
    const nativeBinary = writeFile(
      path.join(root, "Data", "global", "node_modules", "@github", "copilot-win32-x64", "copilot.exe"),
      "MZ",
    );

    execFileSync.mockReturnValue(`${outerCmd}\r\n`);
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(nativeBinary));
  });

  it("unwraps Scoop .cmd + .shim wrappers to the real copilot.exe", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    const root = createTempDir("wb-scoop-");
    const nativeBinary = writeFile(path.join(root, "apps", "copilot", "current", "copilot.exe"), "MZ");
    const cmdPath = writeFile(path.join(root, "shims", "copilot.cmd"), "@rem scoop wrapper\r\n");
    writeFile(path.join(root, "shims", "copilot.shim"), `path = "${nativeBinary}"\r\n`);

    execFileSync.mockReturnValue(`${cmdPath}\r\n`);
    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(nativeBinary));
  });

  it("refuses to fall back to VS Code copilot-shim when an unresolved .cmd wrapper is on PATH", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    const vsCodeShim = "C:\\Users\\alice\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\copilot-shim\\copilot.exe";
    execFileSync.mockReturnValue(`C:\\.tools\\npm-global\\copilot.cmd\r\n${vsCodeShim}\r\n`);

    expect(resolveCopilotCliExecutable).toThrow("no directly spawnable executable on PATH");
  });

  it("falls back to VS Code copilot-shim when it is the only Copilot entry on PATH", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    const vsCodeDir = "C:\\Users\\alice\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\copilot-shim";
    execFileSync.mockReturnValue(`${vsCodeDir}\\copilot\r\n${vsCodeDir}\\copilot.exe\r\n`);

    expect(resolveCopilotCliExecutable()).toBe(`${vsCodeDir}\\copilot.exe`);
  });

  it("honors WORKBOARD_COPILOT_CLI_PATH for direct executables and Windows wrappers", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    Object.defineProperty(process, "arch", { value: "x64" });
    const root = createTempDir("wb-override-");
    const directExe = writeFile(path.join(root, "custom", "copilot.exe"), "MZ");
    process.env.WORKBOARD_COPILOT_CLI_PATH = directExe;

    expect(resolveCopilotCliExecutable()).toBe(directExe);
    expect(execFileSync).not.toHaveBeenCalled();

    const cmdPath = writeFile(
      path.join(root, "npm", "copilot.cmd"),
      '@node "%dp0%\\node_modules\\@github\\copilot\\npm-loader.js" %*\r\n',
    );
    writeFile(path.join(root, "npm", "node_modules", "@github", "copilot", "npm-loader.js"), "// loader");
    const unwrappedExe = writeFile(
      path.join(root, "npm", "node_modules", "@github", "copilot-win32-x64", "copilot.exe"),
      "MZ",
    );
    process.env.WORKBOARD_COPILOT_CLI_PATH = cmdPath;

    expect(resolveCopilotCliExecutable()).toBe(fs.realpathSync(unwrappedExe));
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it("rejects invalid WORKBOARD_COPILOT_CLI_PATH values explicitly", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    process.env.WORKBOARD_COPILOT_CLI_PATH = "relative\\copilot.exe";
    expect(resolveCopilotCliExecutable).toThrow("WORKBOARD_COPILOT_CLI_PATH must be an absolute path");

    process.env.WORKBOARD_COPILOT_CLI_PATH = "C:\\definitely-missing-workboard-path\\copilot.exe";
    expect(resolveCopilotCliExecutable).toThrow("WORKBOARD_COPILOT_CLI_PATH does not point to an existing file");
  });

  it("preserves the non-Windows lookup command and first-match behavior", () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    execFileSync.mockReturnValue("/usr/local/bin/copilot\n/usr/bin/copilot\n");

    expect(resolveCopilotCliExecutable()).toBe("/usr/local/bin/copilot");
    expect(execFileSync).toHaveBeenCalledExactlyOnceWith("which", ["copilot"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  });

  it("skips VS Code copilot-shim on macOS/Linux when another real copilot binary is on PATH", () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    execFileSync
      .mockReturnValueOnce("/Applications/Visual Studio Code.app/Contents/Resources/app/bin/copilot-shim/copilot\n")
      .mockReturnValueOnce(
        "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/copilot-shim/copilot\n/opt/homebrew/bin/copilot\n",
      );

    expect(resolveCopilotCliExecutable()).toBe("/opt/homebrew/bin/copilot");
    expect(execFileSync).toHaveBeenNthCalledWith(1, "which", ["copilot"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    expect(execFileSync).toHaveBeenNthCalledWith(2, "which", ["-a", "copilot"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  });

  it("still rejects Windows shell-wrapper-only installations", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    execFileSync.mockReturnValue("C:\\tools\\copilot.cmd\r\nC:\\tools\\copilot.ps1\r\n");

    expect(resolveCopilotCliExecutable).toThrow("no directly spawnable executable on PATH");
  });

  it("propagates lookup failures rather than returning a success-shaped fallback", () => {
    const error = new Error("Copilot is not on PATH");
    execFileSync.mockImplementation(() => { throw error; });

    expect(resolveCopilotCliExecutable).toThrow(error);
  });

  it("uses the hidden lookup for CLI connections but does not resolve a CLI for SDK connections", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    execFileSync.mockReturnValue("C:\\tools\\copilot.exe\r\n");

    expect(createManagedRuntimeConnection("cli")).toMatchObject({
      kind: "stdio",
      path: "C:\\tools\\copilot.exe",
      args: ["--allow-all-tools"],
    });
    expect(execFileSync).toHaveBeenCalledOnce();
    expect(createManagedRuntimeConnection("sdk")).toBeUndefined();
    expect(execFileSync).toHaveBeenCalledOnce();
  });
});

