import { execFileSync } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";
import { resolveNextDistDir } from "./scripts/next-output.mjs";

const distDir = resolveNextDistDir();

function readBuildCommitEnv(): Record<string, string> {
  try {
    const out = execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "show", "-s", "--format=%H%x1f%h%x1f%s%x1f%cI", "HEAD"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
        timeout: 3000,
      },
    ).trim();
    const [sha, shortSha, subject, committedAt] = out.split("\x1f");
    if (sha && /^[a-f0-9]{40}$/i.test(sha) && shortSha) {
      return {
        WORKBOARD_BUILD_COMMIT_SHA: sha.toLowerCase(),
        WORKBOARD_BUILD_COMMIT_SHORT_SHA: shortSha.toLowerCase(),
        WORKBOARD_BUILD_COMMIT_SUBJECT: (subject ?? "").trim(),
        WORKBOARD_BUILD_COMMIT_DATE: (committedAt ?? "").trim(),
      };
    }
  } catch {
    // Building outside a Git checkout: fall back to runtime detection.
  }
  return {};
}

const buildCommitEnv = readBuildCommitEnv();

function resolveIsolatedTsconfigPath(activeDistDir: string): string | undefined {
  if (activeDistDir === ".next") return undefined;
  const targetDir = path.join(process.cwd(), activeDistDir);
  mkdirSync(targetDir, { recursive: true });
  const isolatedTsconfig = path.join(targetDir, "tsconfig.json");
  if (!existsSync(isolatedTsconfig)) {
    writeFileSync(
      isolatedTsconfig,
      `${JSON.stringify(
        {
          extends: "../tsconfig.json",
          include: [
            "../next-env.d.ts",
            "../**/*.ts",
            "../**/*.tsx",
            "../**/*.mts",
            "./types/**/*.ts",
            "./dev/types/**/*.ts",
          ],
          exclude: ["../node_modules"],
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
  }
  return `${activeDistDir}/tsconfig.json`;
}

const isolatedTsconfigPath = resolveIsolatedTsconfigPath(distDir);

const nextConfig: NextConfig = {
  distDir,
  env: buildCommitEnv,
  ...(isolatedTsconfigPath ? { typescript: { tsconfigPath: isolatedTsconfigPath } } : {}),
  serverExternalPackages: ["@github/copilot-sdk", "node-notifier"],
  outputFileTracingIncludes: {
    "*": [
      "./scripts/workboard-caseiq.ps1",
      "./scripts/caseiq-native-delegate.mjs",
      "./scripts/caseiq-auth-observer.mjs",
      "./scripts/native-bridge-protocol.mjs",
      "./scripts/native-mcp-permissions.mjs",
      "./scripts/native-shared-oauth.mjs",
      "./scripts/owned-process.mjs",
      "./scripts/private-runtime-directory.ps1",
      "./scripts/supportiq-mcp-bridge.mjs",
      "./scripts/workboard-resume.ps1",
      "./node_modules/zod/**/*",
      "./node_modules/json5/**/*",
    ],
  },
  outputFileTracingExcludes: {
    "*": ["./data/**/*", "./.workboard/**/*", "./.env*", "./*.db*"],
  },
  experimental: {
    proxyClientMaxBodySize: 26 * 1024 * 1024,
  },
  async headers() {
    return [
      {
        source: "/((?!api/works/[^/]+/files).*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          {
            key: "Content-Security-Policy",
            value: "img-src 'self' data: blob:; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
