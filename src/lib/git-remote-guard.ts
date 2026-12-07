import { lookup } from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { extractGitRemoteHostname, isPrivateOrLoopbackHost } from "@/lib/resource-input";

const SAFE_HOSTNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;
const SAFE_IP_LITERAL_PATTERN = /^[0-9a-fA-F:.]+$/;

interface ParsedGitRemoteTarget {
  protocol: "https:" | "http:" | "ssh:";
  hostname: string;
  port: number;
}

function parseGitRemoteTarget(location: string): ParsedGitRemoteTarget | null {
  const value = location.trim();
  if (!value) return null;
  const host = extractGitRemoteHostname(value);
  if (!host) return null;
  if (/^[a-zA-Z0-9._-]+@[^:]+:/.test(value) && !value.includes("://")) {
    return { protocol: "ssh:", hostname: host.toLowerCase(), port: 22 };
  }
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:") {
      return { protocol: "https:", hostname: parsed.hostname.toLowerCase(), port: parsed.port ? Number(parsed.port) : 443 };
    }
    if (parsed.protocol === "http:") {
      return { protocol: "http:", hostname: parsed.hostname.toLowerCase(), port: parsed.port ? Number(parsed.port) : 80 };
    }
    if (parsed.protocol === "ssh:") {
      return { protocol: "ssh:", hostname: parsed.hostname.toLowerCase(), port: parsed.port ? Number(parsed.port) : 22 };
    }
  } catch {
    return null;
  }
  return null;
}

function isAllowedByConfiguredHostAllowlist(hostname: string, env: NodeJS.ProcessEnv): boolean {
  const raw = env.WORKBOARD_ALLOWED_GIT_HOSTS?.trim();
  if (!raw) return true;
  const allowlist = raw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  if (allowlist.length === 0) return true;
  const lower = hostname.toLowerCase();
  return allowlist.some((pattern) =>
    pattern.startsWith(".") ? lower.endsWith(pattern) && lower.length > pattern.length : lower === pattern,
  );
}

function parseConnectAuthority(authority: string): { host: string; port: number } | null {
  const trimmed = authority.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const closing = trimmed.indexOf("]");
    if (closing <= 1) return null;
    const host = trimmed.slice(1, closing).toLowerCase();
    const rest = trimmed.slice(closing + 1);
    if (!rest.startsWith(":")) return null;
    const port = Number(rest.slice(1));
    return Number.isInteger(port) && port > 0 && port <= 65535 ? { host, port } : null;
  }
  const lastColon = trimmed.lastIndexOf(":");
  if (lastColon <= 0) return null;
  const host = trimmed.slice(0, lastColon).toLowerCase();
  const port = Number(trimmed.slice(lastColon + 1));
  return Number.isInteger(port) && port > 0 && port <= 65535 ? { host, port } : null;
}

async function startPinnedConnectProxy(
  expectedHost: string,
  expectedPort: number,
  pinnedAddress: string,
): Promise<{ port: number; close: () => Promise<void> }> {
  const normalizedExpectedHost = expectedHost.toLowerCase().replace(/^\[|\]$/g, "");
  const activeSockets = new Set<Duplex>();
  const server = http.createServer((req, res) => {
    // Handle direct HTTP requests (only used if WORKBOARD_ALLOW_INSECURE_HTTP_GIT=true).
    if (!req.url) {
      res.writeHead(403).end();
      return;
    }
    let parsed: URL;
    try {
      parsed = new URL(req.url);
    } catch {
      res.writeHead(403).end();
      return;
    }
    const reqHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    const reqPort = parsed.port ? Number(parsed.port) : 80;
    if (parsed.protocol !== "http:" || reqHost !== normalizedExpectedHost || reqPort !== expectedPort) {
      res.writeHead(403).end("Forbidden");
      return;
    }
    const upstream = http.request(
      {
        host: pinnedAddress,
        port: expectedPort,
        method: req.method,
        path: `${parsed.pathname}${parsed.search}`,
        headers: { ...req.headers, host: parsed.host },
      },
      (upRes) => {
        res.writeHead(upRes.statusCode ?? 502, upRes.headers);
        upRes.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });

  server.on("connect", (req, clientSocket, head) => {
    activeSockets.add(clientSocket);
    clientSocket.on("close", () => activeSockets.delete(clientSocket));
    const parsed = parseConnectAuthority(req.url ?? "");
    if (!parsed || parsed.host !== normalizedExpectedHost || parsed.port !== expectedPort) {
      clientSocket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      clientSocket.destroy();
      return;
    }
    const upstream = net.connect({ host: pinnedAddress, port: expectedPort });
    activeSockets.add(upstream);
    upstream.setNoDelay(true);
    upstream.setTimeout(15_000, () => upstream.destroy());
    if (clientSocket instanceof net.Socket) {
      clientSocket.setNoDelay(true);
      clientSocket.setTimeout(15_000, () => clientSocket.destroy());
    }
    upstream.on("close", () => {
      activeSockets.delete(upstream);
      if (!clientSocket.destroyed) clientSocket.destroy();
    });
    clientSocket.on("close", () => {
      if (!upstream.destroyed) upstream.destroy();
    });
    upstream.on("connect", () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => {
      if (!clientSocket.destroyed) {
        clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        clientSocket.destroy();
      }
    });
    clientSocket.on("error", () => {
      if (!upstream.destroyed) upstream.destroy();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    close: async () => {
      for (const socket of activeSockets) socket.destroy();
      activeSockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export interface PinnedGitRemoteOptions {
  extraGitArgs: string[];
  extraGitEnv: Record<string, string>;
}

/**
 * Validates that a Git remote resolves exclusively to public IP addresses and pins the
 * validated IP for the duration of the Git command, eliminating DNS rebinding TOCTOU:
 * - HTTPS/HTTP remotes route through an ephemeral loopback CONNECT proxy that dials ONLY the pinned IP.
 * - SSH remotes pin `HostName=<pinnedIp>` + `HostKeyAlias=<hostname>` with `ProxyCommand=none`.
 */
export async function withPinnedGitRemote<T>(
  location: string,
  fn: (options: PinnedGitRemoteOptions) => Promise<T>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<T> {
  if (env.WORKBOARD_ALLOW_PRIVATE_GIT_REMOTES === "true") {
    return fn({ extraGitArgs: [], extraGitEnv: {} });
  }

  const target = parseGitRemoteTarget(location);
  if (!target || !target.hostname || isPrivateOrLoopbackHost(target.hostname)) {
    throw new Error("Repository URL resolves to a private or loopback host");
  }
  if (!isAllowedByConfiguredHostAllowlist(target.hostname, env)) {
    throw new Error("Repository host is not in WORKBOARD_ALLOWED_GIT_HOSTS");
  }

  const normalizedHost = target.hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(normalizedHost, { all: true }).catch(() => []);
  if (addresses.length === 0 || addresses.some((entry) => isPrivateOrLoopbackHost(entry.address))) {
    throw new Error("Repository URL resolves to a private, loopback, or unreachable host");
  }

  const pinned = (addresses.find((entry) => entry.family === 4) ?? addresses[0]).address;
  if (!SAFE_IP_LITERAL_PATTERN.test(pinned)) {
    throw new Error("Repository URL resolved to an invalid IP literal");
  }

  if (target.protocol === "https:" || target.protocol === "http:") {
    const proxy = await startPinnedConnectProxy(normalizedHost, target.port, pinned);
    try {
      return await fn({
        extraGitArgs: [
          "-c", "http.followRedirects=false",
          "-c", `http.proxy=http://127.0.0.1:${proxy.port}`,
        ],
        extraGitEnv: { NO_PROXY: "", no_proxy: "" },
      });
    } finally {
      await proxy.close();
    }
  }

  // SSH / SCP remote: pin HostName to the validated public IP while preserving HostKeyAlias.
  const hostKeyAlias = SAFE_HOSTNAME_PATTERN.test(normalizedHost) ? normalizedHost : pinned;
  return fn({
    extraGitArgs: ["-c", "http.followRedirects=false"],
    extraGitEnv: {
      GIT_SSH_COMMAND: `ssh -o HostName=${pinned} -o HostKeyAlias=${hostKeyAlias} -o ProxyCommand=none -o PermitLocalCommand=no -o BatchMode=yes`,
    },
  });
}
