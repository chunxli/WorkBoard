#!/usr/bin/env node

import "dotenv/config";
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { nextHostnameArgs, resolveRuntimeAuthMode } from "./auth-mode.mjs";
import { ensurePrivateDirectory, ensurePrivateFilePermissions } from "./autostart.mjs";
import { protectRuntimeTraces } from "./protect-runtime-traces.mjs";

const action = process.argv[2]?.toLowerCase();
if (action !== "dev" && action !== "start") {
  console.error("Usage: node scripts/run-next.mjs <dev|start>");
  process.exit(1);
}

const root = path.resolve(import.meta.dirname, "..");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
ensurePrivateDirectory(path.join(root, "data"));
ensurePrivateFilePermissions(path.join(root, ".env"));
const rawDatabaseUrl = (process.env.DATABASE_URL ?? "file:./dev.db").trim();
if (rawDatabaseUrl.toLowerCase().startsWith("file:")) {
  const filePart = rawDatabaseUrl.slice("file:".length).split("?")[0]?.trim();
  if (filePart && filePart !== ":memory:") {
    const dbPath = path.isAbsolute(filePart) ? path.resolve(filePart) : path.resolve(root, filePart);
    for (const candidate of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`, `${dbPath}-journal`]) {
      ensurePrivateFilePermissions(candidate);
    }
  }
}
if (action === "start") await protectRuntimeTraces(root);
const mode = resolveRuntimeAuthMode();
if (mode === "local") {
  console.log(
    "[Work Board] Login-free local mode: listening on 127.0.0.1 only.",
  );
}

const child = spawn(
  process.execPath,
  [nextBin, action, "-p", "3100", ...nextHostnameArgs()],
  { cwd: root, env: process.env, stdio: "inherit", windowsHide: false },
);

child.once("error", (error) => {
  console.error(`[Work Board] Failed to start Next.js: ${error.message}`);
  process.exit(1);
});
child.once("exit", (code) => process.exit(code ?? 1));
