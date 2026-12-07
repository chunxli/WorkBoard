export type ResourceSourceType = "LOCAL_PATH" | "GIT_URL";

const SCP_GIT_REMOTE_PATTERN =
  /^[a-zA-Z0-9._-]+@([a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?):(?![-/])[a-zA-Z0-9._/-]+$/;

const SAFE_SSH_USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

function parseIpv4ToUint32(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    result = ((result << 8) | octet) >>> 0;
  }
  return result;
}

function isNonGlobalIpv4(ip: number): boolean {
  const a = (ip >>> 24) & 0xff;
  const b = (ip >>> 16) & 0xff;
  const c = (ip >>> 8) & 0xff;
  const d = ip & 0xff;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / IMDS)
  if (a === 168 && b === 63 && c === 129 && d === 16) return true; // Azure WireServer
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved/broadcast)
  return false;
}

function parseIpv6ToBigInt(value: string): bigint | null {
  if (value.includes("%")) return null;
  const doubleColonParts = value.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseGroups = (segment: string, allowEmbeddedIpv4: boolean): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (!token) return null;
      if (token.includes(".")) {
        if (!allowEmbeddedIpv4 || i !== tokens.length - 1) return null;
        const ipv4 = parseIpv4ToUint32(token);
        if (ipv4 === null) return null;
        groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
        groups.push(parseInt(token, 16));
      }
    }
    return groups;
  };

  let groups: number[];
  if (doubleColonParts.length === 1) {
    const parsed = parseGroups(doubleColonParts[0], true);
    if (!parsed || parsed.length !== 8) return null;
    groups = parsed;
  } else {
    const left = parseGroups(doubleColonParts[0], false);
    const right = parseGroups(doubleColonParts[1], true);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  }

  let result = BigInt(0);
  for (const group of groups) {
    result = (result << BigInt(16)) | BigInt(group);
  }
  return result;
}

function ipv6InPrefix(ip: bigint, prefixHex: bigint, prefixBits: number): boolean {
  const shift = BigInt(128 - prefixBits);
  return (ip >> shift) === (prefixHex >> shift);
}

function isNonGlobalIpv6(ip: bigint): boolean {
  // ::/96 (covers ::/128 unspecified, ::1/128 loopback, and IPv4-compatible ::w.x.y.z)
  if ((ip >> BigInt(32)) === BigInt(0)) return true;
  // ::ffff:0:0/96 (IPv4-mapped)
  if ((ip >> BigInt(32)) === BigInt(0xffff)) return true;
  // ::ffff:0:0:0/96 (IPv4-translated)
  if ((ip >> BigInt(32)) === (BigInt(0xffff) << BigInt(32))) return true;
  // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local-use)
  if ((ip >> BigInt(32)) === ((BigInt(0x0064) << BigInt(80)) | (BigInt(0xff9b) << BigInt(64)))) return true;
  if (ipv6InPrefix(ip, (BigInt(0x0064) << BigInt(112)) | (BigInt(0xff9b) << BigInt(96)) | (BigInt(0x0001) << BigInt(80)), 48)) return true;
  // 100::/64 (discard-only)
  if (ipv6InPrefix(ip, BigInt(0x0100) << BigInt(112), 64)) return true;
  // 2001::/32 (Teredo) and 2001:db8::/32 (documentation)
  if (ipv6InPrefix(ip, BigInt(0x2001) << BigInt(112), 32)) return true;
  if (ipv6InPrefix(ip, (BigInt(0x2001) << BigInt(112)) | (BigInt(0x0db8) << BigInt(96)), 32)) return true;
  // 2002::/16 (6to4 — can embed arbitrary IPv4)
  if (ipv6InPrefix(ip, BigInt(0x2002) << BigInt(112), 16)) return true;
  // fc00::/7 (Unique Local Addresses: fc00:: - fdff::)
  if (ipv6InPrefix(ip, BigInt(0xfc00) << BigInt(112), 7)) return true;
  // fe80::/10 (Link-local: fe80:: - febf::)
  if (ipv6InPrefix(ip, BigInt(0xfe80) << BigInt(112), 10)) return true;
  // ff00::/8 (Multicast)
  if (ipv6InPrefix(ip, BigInt(0xff00) << BigInt(112), 8)) return true;
  return false;
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host === "0.0.0.0" || host === "::" || host === "::1") {
    return true;
  }
  const ipv4 = parseIpv4ToUint32(host);
  if (ipv4 !== null) {
    return isNonGlobalIpv4(ipv4);
  }
  // Reject non-canonical IPv4 forms (integer/hex/octal dotted shorthands like 0177.0.0.1 or 0x7f000001).
  if (/^(?:0x[0-9a-f]+|\d+)(?:\.(?:0x[0-9a-f]+|\d+))*$/i.test(host)) {
    return true;
  }
  if (host.includes(":")) {
    const ipv6 = parseIpv6ToBigInt(host);
    // Fail closed on malformed IPv6 or zone-scoped literals.
    if (ipv6 === null) return true;
    return isNonGlobalIpv6(ipv6);
  }
  return false;
}

export function isAllowedGitRemoteUrl(
  location: string,
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): boolean {
  const value = location.trim();
  if (!value || value.length > 1000) return false;
  if (value.startsWith("-") || /[\u0000-\u0020\u007f]/.test(value)) return false;

  const allowPrivate = env.WORKBOARD_ALLOW_PRIVATE_GIT_REMOTES === "true";
  const allowInsecureHttp = env.WORKBOARD_ALLOW_INSECURE_HTTP_GIT === "true";

  const scpMatch = SCP_GIT_REMOTE_PATTERN.exec(value);
  if (scpMatch) {
    if (value.includes("..")) return false;
    return allowPrivate || !isPrivateOrLoopbackHost(scpMatch[1]);
  }

  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== "https:" &&
      parsed.protocol !== "ssh:" &&
      !(allowInsecureHttp && parsed.protocol === "http:")
    ) {
      return false;
    }
    if (parsed.password) return false;
    if (parsed.username) {
      // Permit standard SSH usernames (e.g., ssh://git@github.com/org/repo.git), never HTTP(S) credentials.
      if (parsed.protocol !== "ssh:" || !SAFE_SSH_USERNAME_PATTERN.test(parsed.username)) {
        return false;
      }
    }
    if (!parsed.hostname || parsed.hostname.startsWith("-")) return false;
    if (!allowPrivate && isPrivateOrLoopbackHost(parsed.hostname)) return false;
    return parsed.pathname.length > 1 && !parsed.pathname.includes("..");
  } catch {
    return false;
  }
}

export function extractGitRemoteHostname(location: string): string | null {
  const value = location.trim();
  const scpMatch = SCP_GIT_REMOTE_PATTERN.exec(value);
  if (scpMatch) return scpMatch[1] ?? null;
  try {
    return new URL(value).hostname || null;
  } catch {
    return null;
  }
}

export function isValidGitBranchName(branch: string): boolean {
  const value = branch.trim();
  if (!value || value.length > 200) return false;
  if (
    value.startsWith("-") ||
    value.startsWith("/") ||
    value.startsWith(".") ||
    value.endsWith("/") ||
    value.endsWith(".") ||
    value.endsWith(".lock")
  ) {
    return false;
  }
  if (
    value.includes("..") ||
    value.includes("@{") ||
    value.includes("//") ||
    /[\u0000-\u0020\u007f~^:?*[\\]/.test(value)
  ) {
    return false;
  }
  return true;
}

export function inferResourceSourceType(location: string): ResourceSourceType {
  const value = location.trim();
  return isAllowedGitRemoteUrl(value) ? "GIT_URL" : "LOCAL_PATH";
}

export function inferResourceName(location: string): string {
  const value = location.trim().replace(/[\\/]+$/, "");
  return (value.split(/[\\/:]/).pop() ?? value).replace(/\.git$/i, "") || "resource";
}