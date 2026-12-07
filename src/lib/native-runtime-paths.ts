import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

function getServerRealpathNative(): ((target: string) => string) | null {
  const proc = typeof process !== "undefined"
    ? (process as typeof process & {
        getBuiltinModule?: (id: string) => { realpathSync?: { native?: (p: string) => string } } | undefined;
      })
    : undefined;
  return proc?.getBuiltinModule?.("node:fs")?.realpathSync?.native ?? null;
}

export function stripWin32DevicePrefix(input: string): string {
  const trimmed = input.trim();
  const match = /^[\\/]{2}[.?][\\/]([A-Za-z]:[\\/](?:.*)?)$/.exec(trimmed);
  return match ? match[1] : trimmed;
}

export function sanitizeWin32PathSegments(input: string): string {
  const resolved = path.resolve(/* turbopackIgnore: true */ stripWin32DevicePrefix(input));
  if (process.platform !== "win32") return resolved;
  const parsed = path.parse(resolved);
  const rest = resolved.slice(parsed.root.length);
  if (!rest) return parsed.root;
  const cleanedSegments = rest
    .split(/[\\/]+/)
    .filter(Boolean)
    .map((segment) => {
      const withoutAds = segment.split(":")[0] ?? "";
      if (withoutAds === "." || withoutAds === "..") return withoutAds;
      return withoutAds.replace(/[. ]+$/g, "");
    })
    .filter(Boolean);
  return cleanedSegments.length > 0
    ? path.join(/* turbopackIgnore: true */ parsed.root, ...cleanedSegments)
    : parsed.root;
}

function normalizeComparisonPath(candidate: string): string {
  const resolved = sanitizeWin32PathSegments(candidate);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function resolveCanonicalHostPath(candidate: string): string {
  const lexical = sanitizeWin32PathSegments(candidate);
  const realpathNative = getServerRealpathNative();
  if (!realpathNative) return lexical;
  const trailing: string[] = [];
  let current = lexical;
  for (;;) {
    try {
      const real = realpathNative(current);
      const strippedReal = sanitizeWin32PathSegments(real);
      return trailing.length > 0
        ? path.join(/* turbopackIgnore: true */ strippedReal, ...trailing.reverse())
        : strippedReal;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return lexical;
      }
      trailing.push(path.basename(current));
      current = parent;
    }
  }
}

function contains(root: string, candidate: string): boolean {
  const relative = path.relative(normalizeComparisonPath(root), normalizeComparisonPath(candidate));
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

export function getCaseIqStateRoot(): string {
  const instance = createHash("sha256").update(path.resolve(process.cwd()).toLowerCase()).digest("hex").slice(0, 12);
  const root = path.resolve(/* turbopackIgnore: true */ process.env.WORKBOARD_CASEIQ_STATE_ROOT ??
    path.join(os.homedir(), ".workboard", "caseiq", instance));
  if (contains(root, os.homedir()) || contains(root, process.cwd()) || root === path.parse(root).root) {
    throw new Error("CaseIQ runtime storage must not be a home, project, or filesystem root.");
  }
  return root;
}

export function getCaseIqSharedOAuthRoot(userId: string, launcherPath: string): string {
  const installation = path.resolve(launcherPath);
  const scope = createHash("sha256").update(JSON.stringify([
    userId, os.hostname(), os.userInfo().username,
    process.platform === "win32" ? installation.toLowerCase() : installation,
  ])).digest("hex");
  return path.join(getCaseIqStateRoot(), "shared-oauth", scope);
}

function privateRuntimePaths(): string[] {
  return [
    getCaseIqStateRoot(),
    path.join(process.cwd(), "data", "caseiq"),
    path.join(process.cwd(), "data", "terminal-launches"),
  ];
}

export function isPrivateRuntimePath(candidate: string): boolean {
  const targets = [stripWin32DevicePrefix(candidate), resolveCanonicalHostPath(candidate)];
  return privateRuntimePaths().some((root) => {
    const canonicalRoot = resolveCanonicalHostPath(root);
    return targets.some((target) => contains(root, target) || contains(canonicalRoot, target));
  });
}

export function overlapsPrivateRuntimePath(candidate: string): boolean {
  const targets = [stripWin32DevicePrefix(candidate), resolveCanonicalHostPath(candidate)];
  return privateRuntimePaths().some((root) => {
    const canonicalRoot = resolveCanonicalHostPath(root);
    return targets.some(
      (target) =>
        contains(root, target) ||
        contains(target, root) ||
        contains(canonicalRoot, target) ||
        contains(target, canonicalRoot),
    );
  });
}

function resolveDatabaseFilePaths(appRoot: string, env: Record<string, string | undefined> = process.env): string[] {
  const raw = env.DATABASE_URL?.trim();
  if (!raw || !raw.toLowerCase().startsWith("file:")) return [];
  const filePart = raw.slice("file:".length).split("?")[0]?.trim();
  if (!filePart || filePart === ":memory:") return [];
  const baseDb = path.isAbsolute(filePart)
    ? path.resolve(/* turbopackIgnore: true */ stripWin32DevicePrefix(filePart))
    : path.resolve(/* turbopackIgnore: true */ appRoot, filePart);
  return [baseDb, `${baseDb}-wal`, `${baseDb}-shm`, `${baseDb}-journal`];
}

function isSingleProtectedPath(resolvedCandidate: string): boolean {
  const appRoot = resolveCanonicalHostPath(process.cwd());
  const lexicalAppRoot = path.resolve(/* turbopackIgnore: true */ stripWin32DevicePrefix(process.cwd()));
  const home = os.homedir();
  const copilotHome = process.env.COPILOT_HOME?.trim();
  const appData = process.env.APPDATA?.trim();
  const localAppData = process.env.LOCALAPPDATA?.trim();

  const protectedDirs = [
    path.join(/* turbopackIgnore: true */ appRoot, "data"),
    path.join(/* turbopackIgnore: true */ lexicalAppRoot, "data"),
    path.join(/* turbopackIgnore: true */ home, ".workboard"),
    path.join(/* turbopackIgnore: true */ home, ".copilot"),
    path.join(/* turbopackIgnore: true */ home, ".ssh"),
    path.join(/* turbopackIgnore: true */ home, ".aws"),
    path.join(/* turbopackIgnore: true */ home, ".azure"),
    path.join(/* turbopackIgnore: true */ home, ".kube"),
    path.join(/* turbopackIgnore: true */ home, ".gnupg"),
    ...(copilotHome ? [stripWin32DevicePrefix(copilotHome)] : []),
    ...(appData ? [path.join(/* turbopackIgnore: true */ appData, "GitHub CLI")] : []),
    ...(localAppData ? [path.join(/* turbopackIgnore: true */ localAppData, "WorkBoard")] : []),
  ];
  if (
    protectedDirs.some(
      (dir) => contains(dir, resolvedCandidate) || contains(resolveCanonicalHostPath(dir), resolvedCandidate),
    )
  ) {
    return true;
  }

  const protectedExactFiles = [
    path.join(/* turbopackIgnore: true */ home, ".git-credentials"),
    path.join(/* turbopackIgnore: true */ home, ".netrc"),
    path.join(/* turbopackIgnore: true */ home, "_netrc"),
    ...resolveDatabaseFilePaths(appRoot),
    ...resolveDatabaseFilePaths(lexicalAppRoot),
  ];
  const normalizedCandidate = normalizeComparisonPath(resolvedCandidate);
  if (
    protectedExactFiles.some(
      (file) =>
        normalizeComparisonPath(file) === normalizedCandidate ||
        normalizeComparisonPath(resolveCanonicalHostPath(file)) === normalizedCandidate,
    )
  ) {
    return true;
  }

  const candidateDir = normalizeComparisonPath(path.dirname(resolvedCandidate));
  if (
    candidateDir === normalizeComparisonPath(appRoot) ||
    candidateDir === normalizeComparisonPath(lexicalAppRoot)
  ) {
    const base = path.basename(resolvedCandidate).toLowerCase();
    if (
      (base === ".env" ||
        (base.startsWith(".env.") &&
          base !== ".env.example" &&
          base !== ".env.sample" &&
          base !== ".env.template")) ||
      base.endsWith(".db") ||
      base.endsWith(".db-wal") ||
      base.endsWith(".db-shm") ||
      base.endsWith(".db-journal")
    ) {
      return true;
    }
  }
  return false;
}

export function isProtectedHostSecretPath(candidate: string): boolean {
  if (!candidate || !candidate.trim()) return false;
  if (isPrivateRuntimePath(candidate)) return true;
  const lexical = sanitizeWin32PathSegments(candidate);
  if (isSingleProtectedPath(lexical)) return true;
  const canonical = resolveCanonicalHostPath(candidate);
  return canonical !== lexical && isSingleProtectedPath(canonical);
}

export function pathIsWithin(root: string, candidate: string): boolean {
  return contains(resolveCanonicalHostPath(root), resolveCanonicalHostPath(candidate));
}

export function isDisallowedUncPath(
  candidate: string,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (env.WORKBOARD_ALLOW_UNC_PATHS === "true") return false;
  const trimmed = candidate.trim();
  if (!trimmed) return false;
  if (/^[\\/]{2}/.test(trimmed)) {
    if (/^[\\/]{2}[.?][\\/]UNC[\\/]/i.test(trimmed)) return true;
    const driveDeviceMatch = /^[\\/]{2}[.?][\\/]([A-Za-z]:[\\/](?:.*)?)$/.exec(trimmed);
    if (!driveDeviceMatch) return true;
    const segments = driveDeviceMatch[1].split(/[\\/]+/);
    if (segments.includes("..")) return true;
    const resolvedInner = path.resolve(/* turbopackIgnore: true */ driveDeviceMatch[1]);
    return /^[\\/]{2}/.test(resolvedInner);
  }
  const resolved = path.resolve(/* turbopackIgnore: true */ stripWin32DevicePrefix(trimmed));
  return /^[\\/]{2}/.test(resolved);
}

export function escapeWindowsTerminalArg(value: string): string {
  if (/[\u0000\r\n]/.test(value)) {
    throw new Error("Windows Terminal argument contains control characters");
  }
  return value.replace(/;/g, "\\;");
}

