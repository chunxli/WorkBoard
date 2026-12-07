import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/auth", () => ({
  auth: (handler: unknown) => handler,
}));

import { validateCsrfRequest } from "./proxy";
import { isAllowedEntraUser, isValidPinnedEntraIssuer } from "./lib/auth-mode";
import { buildMinimalGitEnvironment, resolveGitExecutable } from "./lib/git-safety";
import { localHostFilesystemAvailable, localTerminalAvailable } from "./lib/local-terminal-policy";
import { ManagedRuntime } from "./lib/managed-runtime";
import { isProtectedHostSecretPath } from "./lib/native-runtime-paths";
import { redactJsonlLine, serializeRedactedSessionEvent } from "./lib/secret-redaction";

describe("CSRF protection in proxy", () => {
  it("allows GET requests and exempt webhook/external/auth endpoints without Origin", () => {
    expect(validateCsrfRequest(new NextRequest("http://127.0.0.1:3100/api/works"), "local")).toBeNull();
    expect(
      validateCsrfRequest(
        new NextRequest("http://127.0.0.1:3100/api/webhooks/github/r1", { method: "POST" }),
        "local",
      ),
    ).toBeNull();
    expect(
      validateCsrfRequest(
        new NextRequest("http://127.0.0.1:3100/api/external/trigger", { method: "POST" }),
        "local",
      ),
    ).toBeNull();
  });

  it("blocks cross-origin, missing-Origin, Sec-Fetch-Site cross-site, and form/text-plain simple POSTs", () => {
    // Missing Origin
    expect(
      validateCsrfRequest(
        new NextRequest("http://127.0.0.1:3100/api/works", { method: "POST" }),
        "local",
      )?.status,
    ).toBe(403);

    // Null Origin
    expect(
      validateCsrfRequest(
        new NextRequest("http://127.0.0.1:3100/api/works", {
          method: "POST",
          headers: { Origin: "null" },
        }),
        "local",
      )?.status,
    ).toBe(403);

    // Cross-origin Origin
    expect(
      validateCsrfRequest(
        new NextRequest("http://127.0.0.1:3100/api/works", {
          method: "POST",
          headers: { Origin: "https://evil.example" },
        }),
        "local",
      )?.status,
    ).toBe(403);

    // Sec-Fetch-Site: cross-site
    expect(
      validateCsrfRequest(
        new NextRequest("http://127.0.0.1:3100/api/works", {
          method: "POST",
          headers: {
            Origin: "http://127.0.0.1:3100",
            "Sec-Fetch-Site": "cross-site",
          },
        }),
        "local",
      )?.status,
    ).toBe(403);

    // Simple CORS request Content-Type: text/plain
    expect(
      validateCsrfRequest(
        new NextRequest("http://127.0.0.1:3100/api/works", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:3100",
            Origin: "http://127.0.0.1:3100",
            "Content-Type": "text/plain;charset=UTF-8",
          },
          body: "{}",
        }),
        "local",
      )?.status,
    ).toBe(415);
  });

  it("allows legitimate same-origin JSON, octet-stream, and bodyless state-changing requests", () => {
    expect(
      validateCsrfRequest(
        new NextRequest("http://127.0.0.1:3100/api/works", {
          method: "POST",
          headers: {
            Host: "127.0.0.1:3100",
            Origin: "http://127.0.0.1:3100",
            "Sec-Fetch-Site": "same-origin",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ directoryPath: "C:\\work" }),
        }),
        "local",
      ),
    ).toBeNull();

    // Bodyless cancel POST
    expect(
      validateCsrfRequest(
        new NextRequest("http://localhost:3100/api/runs/r1/cancel", {
          method: "POST",
          headers: {
            Host: "localhost:3100",
            Origin: "http://localhost:3100",
            "Sec-Fetch-Site": "same-origin",
          },
        }),
        "local",
      ),
    ).toBeNull();
  });
});

describe("Entra allowlist, Host-spoof protection, and secret file boundaries", () => {
  it("requires a pinned tenant issuer and explicit user allowlist in Entra mode", () => {
    expect(isValidPinnedEntraIssuer("")).toBe(false);
    expect(isValidPinnedEntraIssuer("https://login.microsoftonline.com/common/v2.0")).toBe(false);
    expect(isValidPinnedEntraIssuer("https://login.microsoftonline.com/consumers/v2.0")).toBe(false);
    const tenantIssuer = "https://login.microsoftonline.com/00000000-0000-4000-8000-000000000010/v2.0";
    expect(isValidPinnedEntraIssuer(tenantIssuer)).toBe(true);

    expect(
      isAllowedEntraUser({
        issuer: tenantIssuer,
        allowedUsersRaw: "",
        email: "owner@contoso.example",
      }),
    ).toBe(false);

    expect(
      isAllowedEntraUser({
        issuer: tenantIssuer,
        allowedUsersRaw: "owner@contoso.example",
        email: "other@contoso.example",
      }),
    ).toBe(false);

    expect(
      isAllowedEntraUser({
        issuer: tenantIssuer,
        allowedUsersRaw: "owner@contoso.example",
        profile: { preferred_username: "Owner@Contoso.Example" },
      }),
    ).toBe(true);
  });

  it("refuses spoofed localhost Host headers when Entra mode binds to a non-loopback interface", () => {
    if (process.platform === "win32") {
      expect(
        localTerminalAvailable("localhost:3100", {
          AUTH_MICROSOFT_ENTRA_ID_ID: "cid",
          AUTH_MICROSOFT_ENTRA_ID_SECRET: "sec",
          WORKBOARD_BIND_HOST: "0.0.0.0",
        }),
      ).toBe(false);

      expect(
        localTerminalAvailable("localhost:3100", {
          AUTH_MICROSOFT_ENTRA_ID_ID: "",
          AUTH_MICROSOFT_ENTRA_ID_SECRET: "",
        }),
      ).toBe(true);
    }
  });

  it("shields .env, dev.db, and data/ while keeping source files in the WorkBoard repo openable", () => {
    const cwd = process.cwd();
    expect(isProtectedHostSecretPath(path.join(cwd, ".env"))).toBe(true);
    expect(isProtectedHostSecretPath(path.join(cwd, ".env.local"))).toBe(true);
    expect(isProtectedHostSecretPath(path.join(cwd, "dev.db"))).toBe(true);
    expect(isProtectedHostSecretPath(path.join(cwd, "dev.db-wal"))).toBe(true);
    expect(isProtectedHostSecretPath(path.join(cwd, "data", "runs", "r1.log"))).toBe(true);

    expect(isProtectedHostSecretPath(path.join(cwd, ".env.example"))).toBe(false);
    expect(isProtectedHostSecretPath(path.join(cwd, "README.md"))).toBe(false);
    expect(isProtectedHostSecretPath(cwd)).toBe(false);
  });

  it("blocks Win32 \\\\?\\ prefixes, NTFS directory junctions, and cloud/VCS credential stores", async () => {
    const cwd = process.cwd();
    const home = os.homedir();
    expect(isProtectedHostSecretPath(path.join(home, ".aws", "credentials"))).toBe(true);
    expect(isProtectedHostSecretPath(path.join(home, ".azure", "accessTokens.json"))).toBe(true);
    expect(isProtectedHostSecretPath(path.join(home, ".git-credentials"))).toBe(true);

    if (process.platform === "win32") {
      expect(isProtectedHostSecretPath(`\\\\?\\${path.join(cwd, ".env")}`)).toBe(true);
      expect(isProtectedHostSecretPath(`\\\\?\\${path.join(cwd, "dev.db")}`)).toBe(true);
      expect(isProtectedHostSecretPath(`\\\\?\\${path.join(home, ".ssh", "id_ed25519")}`)).toBe(true);

      const tempRoot = await mkdtemp(path.join(os.tmpdir(), "wb-junc-sec-"));
      try {
        const targetDataDir = path.join(cwd, "data");
        await mkdir(targetDataDir, { recursive: true });
        const junctionPath = path.join(tempRoot, "innocent-folder");
        await symlink(targetDataDir, junctionPath, "junction");
        expect(isProtectedHostSecretPath(junctionPath)).toBe(true);
        expect(isProtectedHostSecretPath(path.join(junctionPath, "nested", "secret.json"))).toBe(true);
      } finally {
        await rm(tempRoot, { recursive: true, force: true });
      }
    }
  });

  it("ignores spoofed X-Forwarded-Host headers unless WORKBOARD_TRUST_PROXY=true and enforces AUTH_URL in Entra mode", () => {
    const spoofedReq = new NextRequest("http://127.0.0.1:3100/api/works", {
      method: "POST",
      headers: {
        Host: "127.0.0.1:3100",
        "X-Forwarded-Host": "evil.example",
        "X-Forwarded-Proto": "https",
        Origin: "https://evil.example",
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    expect(validateCsrfRequest(spoofedReq, "entra", {})?.status).toBe(403);
    expect(
      validateCsrfRequest(spoofedReq, "entra", {
        AUTH_URL: "https://board.contoso.example",
        WORKBOARD_TRUST_PROXY: "true",
      })?.status,
    ).toBe(403);

    expect(
      localHostFilesystemAvailable(
        "127.0.0.1:3100",
        {
          AUTH_MICROSOFT_ENTRA_ID_ID: "cid",
          AUTH_MICROSOFT_ENTRA_ID_SECRET: "sec",
          AUTH_URL: "https://board.contoso.example",
        },
      ),
    ).toBe(false);
  });

  it("strips server secrets from minimal Git environment and gates out-of-workspace SDK reads", async () => {
    const gitEnv = buildMinimalGitEnvironment(
      {},
      {
        NODE_ENV: "production",
        PATH: "/usr/bin",
        AUTH_SECRET: "super-secret-auth",
        AUTH_MICROSOFT_ENTRA_ID_SECRET: "super-secret-entra",
        DATABASE_URL: "file:./dev.db",
        SUPPORTIQ_CLIENT_ID: "internal-client-id",
      },
    );
    expect(gitEnv.AUTH_SECRET).toBeUndefined();
    expect(gitEnv.AUTH_MICROSOFT_ENTRA_ID_SECRET).toBeUndefined();
    expect(gitEnv.DATABASE_URL).toBeUndefined();
    expect(gitEnv.SUPPORTIQ_CLIENT_ID).toBeUndefined();
    expect(gitEnv.GIT_TERMINAL_PROMPT).toBe("0");
    expect(gitEnv.GIT_ALLOW_PROTOCOL).toBe("https:ssh");
    expect(
      buildMinimalGitEnvironment({}, { NODE_ENV: "test", WORKBOARD_ALLOW_INSECURE_HTTP_GIT: "true" }).GIT_ALLOW_PROTOCOL,
    ).toBe("http:https:ssh");

    const workspace = await mkdtemp(path.join(os.tmpdir(), "wb-sdk-boundary-"));
    try {
      const runtime = new ManagedRuntime("sess-1", true, false, {
        workspaceRoot: workspace,
        enforceWorkspaceBoundary: true,
      });
      const inWorkspace = await runtime.onPermissionRequest(
        { kind: "read", path: path.join(workspace, "README.md") } as never,
        { sessionId: "sess-1" } as never,
      );
      expect(inWorkspace).toEqual({ kind: "approve-once" });

      let resolvedOut = false;
      const outPromise = Promise.resolve(
        runtime.onPermissionRequest(
          { kind: "read", path: path.join(process.cwd(), ".env") } as never,
          { sessionId: "sess-1" } as never,
        ),
      ).then(() => {
        resolvedOut = true;
      });
      const snap = await runtime.snapshot();
      expect(resolvedOut).toBe(false);
      expect(snap.requests).toHaveLength(1);
      runtime.cancelPending();
      await outPromise;
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("blocks Windows NTFS ADS suffixes and trailing-dot path segments and scrubs exported JSONL events", () => {
    if (process.platform === "win32") {
      const cwd = process.cwd();
      const home = os.homedir();
      expect(isProtectedHostSecretPath(`${path.join(cwd, ".env")}::$DATA`)).toBe(true);
      expect(isProtectedHostSecretPath(`${path.join(cwd, "custom.db")}::$DATA`)).toBe(true);
      expect(isProtectedHostSecretPath(`${path.join(home, ".netrc")}::$DATA`)).toBe(true);
      expect(isProtectedHostSecretPath(`${path.join(home, ".gnupg")}::$INDEX_ALLOCATION`)).toBe(true);
      expect(isProtectedHostSecretPath(`${path.join(cwd, "data")}.`)).toBe(true);
    }

    const scrubbed = redactJsonlLine(
      JSON.stringify({
        type: "tool.execution_complete",
        data: {
          authorization: "Bearer top-secret-header",
          output: "Header Authorization: Bearer eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.payload123456",
        },
      }),
    );
    expect(scrubbed).not.toContain("top-secret-header");
    expect(scrubbed).not.toContain("payload123456");
    expect(serializeRedactedSessionEvent({ token: "raw-token-value" })).toContain('"[redacted]"');
  });

  it("resolves absolute git.exe on Windows, gates SDK shell/fileEdits/sandboxBypass while keeping in-workspace commands automatic, and preserves valid JSONL", async () => {
    if (process.platform === "win32") {
      const gitExe = resolveGitExecutable();
      expect(path.isAbsolute(gitExe)).toBe(true);
      expect(gitExe.toLowerCase()).toMatch(/\.exe$/);
    }

    const nestedEvent = {
      type: "tool.execution_complete",
      data: {
        result: {
          content: `${JSON.stringify({ access_token: "nested-oauth-secret", client_secret: "nested-client-sec" })} and curl -H "X-Api-Key: secret-key-val" https://example.com`,
        },
      },
    };
    const serialized = serializeRedactedSessionEvent(nestedEvent);
    expect(() => JSON.parse(serialized)).not.toThrow();
    expect(serialized).not.toContain("nested-oauth-secret");
    expect(serialized).not.toContain("nested-client-sec");
    expect(serialized).not.toContain("secret-key-val");

    const workspace = await mkdtemp(path.join(os.tmpdir(), "wb-sdk-shell-"));
    try {
      const runtime = new ManagedRuntime("sess-shell", true, false, {
        workspaceRoot: workspace,
        enforceWorkspaceBoundary: true,
      });

      // Safe read-only in-workspace directory listing and relative read stay automatic (zero UX friction).
      expect(
        await runtime.onPermissionRequest(
          {
            kind: "shell",
            fullCommandText: "ls -la src",
            resolvedWorkingDirectory: workspace,
            possiblePaths: [],
            possibleUrls: [],
          } as never,
          { sessionId: "sess-shell" } as never,
        ),
      ).toEqual({ kind: "approve-once" });

      expect(
        await runtime.onPermissionRequest(
          { kind: "read", path: "src/index.ts" } as never,
          { sessionId: "sess-shell" } as never,
        ),
      ).toEqual({ kind: "approve-once" });

      // Script execution, git commands (fsmonitor risk), subexpressions, secret reads, sandboxBypass, and out-of-workspace fileEdits queue for approval.
      const pendingCalls = [
        Promise.resolve(
          runtime.onPermissionRequest(
            {
              kind: "shell",
              fullCommandText: "npm test",
              resolvedWorkingDirectory: workspace,
              possiblePaths: [],
              possibleUrls: [],
            } as never,
            { sessionId: "sess-shell" } as never,
          ),
        ),
        Promise.resolve(
          runtime.onPermissionRequest(
            {
              kind: "shell",
              fullCommandText: "ls (node -e 'console.error(1)')",
              resolvedWorkingDirectory: workspace,
              possiblePaths: [],
              possibleUrls: [],
            } as never,
            { sessionId: "sess-shell" } as never,
          ),
        ),
        Promise.resolve(
          runtime.onPermissionRequest(
            {
              kind: "shell",
              fullCommandText: "git status",
              resolvedWorkingDirectory: workspace,
              possiblePaths: [],
              possibleUrls: [],
            } as never,
            { sessionId: "sess-shell" } as never,
          ),
        ),
        Promise.resolve(
          runtime.onPermissionRequest(
            {
              kind: "shell",
              fullCommandText: "git grep --open-files-in-pager=node pattern",
              resolvedWorkingDirectory: workspace,
              possiblePaths: [],
              possibleUrls: [],
            } as never,
            { sessionId: "sess-shell" } as never,
          ),
        ),
        Promise.resolve(
          runtime.onPermissionRequest(
            {
              kind: "shell",
              fullCommandText: "Get-Content ~/.ssh/id_ed25519",
              resolvedWorkingDirectory: workspace,
              possiblePaths: [],
              possibleUrls: [],
            } as never,
            { sessionId: "sess-shell" } as never,
          ),
        ),
        Promise.resolve(
          runtime.onPermissionRequest(
            {
              kind: "write",
              fileName: "safe.ts",
              fileEdits: [{ after: { path: "../outside.ts" } }],
            } as never,
            { sessionId: "sess-shell" } as never,
          ),
        ),
        Promise.resolve(
          runtime.onPermissionRequest(
            {
              kind: "read",
              path: "src/index.ts",
              requestSandboxBypass: true,
            } as never,
            { sessionId: "sess-shell" } as never,
          ),
        ),
      ];
      expect((await runtime.snapshot()).requests).toHaveLength(7);
      runtime.cancelPending();
      await Promise.all(pendingCalls);
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it("rejects repos with extensions.worktreeConfig or core.worktree and disables submodule recursion", async () => {
    const { execFileSync } = await import("node:child_process");
    const { inspectRepoLocalGitSafetyEnv } = await import("@/lib/git-env");
    const { withPinnedGitRemote } = await import("@/lib/git-remote-guard");

    const repoDir = await mkdtemp(path.join(os.tmpdir(), "wb-git-safety-"));
    try {
      execFileSync(resolveGitExecutable(), ["init", "-q"], { cwd: repoDir, windowsHide: true });
      const cleanEnv = await inspectRepoLocalGitSafetyEnv(repoDir);
      const envEntries = Object.entries(cleanEnv);
      expect(envEntries.some(([, value]) => value === "submodule.recurse")).toBe(true);
      expect(envEntries.some(([, value]) => value === "fetch.recurseSubmodules")).toBe(true);

      execFileSync(resolveGitExecutable(), ["config", "--local", "core.repositoryformatversion", "1"], {
        cwd: repoDir,
        windowsHide: true,
      });
      execFileSync(resolveGitExecutable(), ["config", "--local", "extensions.worktreeConfig", "true"], {
        cwd: repoDir,
        windowsHide: true,
      });
      await expect(inspectRepoLocalGitSafetyEnv(repoDir)).rejects.toThrow(/worktreeConfig/i);
    } finally {
      await rm(repoDir, { recursive: true, force: true });
    }

    await expect(
      withPinnedGitRemote("https://[64:ff9b::169.254.169.254]/a/b.git", async () => "nope", {
        NODE_ENV: "test",
      }),
    ).rejects.toThrow(/private or loopback/i);
    await expect(
      withPinnedGitRemote("https://github.com/org/repo.git", async () => "nope", {
        NODE_ENV: "test",
        WORKBOARD_ALLOWED_GIT_HOSTS: "gitlab.com",
      }),
    ).rejects.toThrow(/WORKBOARD_ALLOWED_GIT_HOSTS/i);
  });
});
