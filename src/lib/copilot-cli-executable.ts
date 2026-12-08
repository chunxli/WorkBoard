import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const MAX_WRAPPER_FILE_BYTES = 64 * 1024;
const MAX_WRAPPER_HOPS = 4;
const WINDOWS_EXECUTABLE_RE = /\.(exe|com)$/i;
const WINDOWS_WRAPPER_RE = /\.(cmd|bat|ps1)$/i;
const JS_ENTRYPOINT_RE = /\.(js|mjs|cjs)$/i;
const WINDOWS_NON_WRAPPER_EXT_RE = /\.(lnk|dll|pdb|json|txt|md)$/i;

function isVsCodeCopilotShim(candidate: string): boolean {
  const normalized = candidate.replaceAll("\\", "/").toLowerCase();
  return /\/bin\/copilot-shim\/copilot(?:\.exe)?$/.test(normalized);
}

function getWindowsPlatformPackageNames(arch: string): string[] {
  return arch === "arm64"
    ? ["copilot-win32-arm64", "copilot-win32-x64"]
    : ["copilot-win32-x64"];
}

function isExistingRegularFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function canonicalizeExistingFile(filePath: string): string | null {
  if (!isExistingRegularFile(filePath)) return null;
  try {
    return fs.realpathSync(filePath);
  } catch {
    return filePath;
  }
}

function readBoundedTextFile(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_WRAPPER_FILE_BYTES) {
      return null;
    }
    const content = fs.readFileSync(filePath, "utf8");
    if (content.includes("\0")) return null;
    return content;
  } catch {
    return null;
  }
}

function isAcceptedUnwrappedNativeBinary(
  candidate: string,
  pathApi: typeof path.win32,
): boolean {
  return (
    pathApi.isAbsolute(candidate) &&
    pathApi.basename(candidate).toLowerCase() === "copilot.exe" &&
    !isVsCodeCopilotShim(candidate)
  );
}

function findNativeCopilotBinaryNearScript(
  scriptPath: string,
  pathApi: typeof path.win32,
  arch: string,
): string | null {
  if (!isExistingRegularFile(scriptPath)) return null;
  const canonicalScript = canonicalizeExistingFile(scriptPath);
  const startDirs = Array.from(
    new Set(
      [canonicalScript ? pathApi.dirname(canonicalScript) : null, pathApi.dirname(scriptPath)]
        .filter((value): value is string => Boolean(value)),
    ),
  );
  const packageNames = getWindowsPlatformPackageNames(arch);

  for (const startDir of startDirs) {
    let currentDir = startDir;
    for (let depth = 0; depth <= 4; depth += 1) {
      for (const packageName of packageNames) {
        const probes = [
          pathApi.join(currentDir, "node_modules", "@github", packageName, "copilot.exe"),
          pathApi.join(currentDir, "@github", packageName, "copilot.exe"),
          pathApi.join(currentDir, packageName, "copilot.exe"),
        ];
        for (const probe of probes) {
          const resolved = canonicalizeExistingFile(probe);
          if (resolved && isAcceptedUnwrappedNativeBinary(resolved, pathApi)) {
            return resolved;
          }
        }
      }
      if (depth === 0) {
        const directBinary = canonicalizeExistingFile(pathApi.join(currentDir, "copilot.exe"));
        if (directBinary && isAcceptedUnwrappedNativeBinary(directBinary, pathApi)) {
          return directBinary;
        }
      }
      const parentDir = pathApi.dirname(currentDir);
      if (parentDir === currentDir) break;
      currentDir = parentDir;
    }
  }
  return null;
}

function findNativeCopilotBinaryNearWrapperDir(
  wrapperPath: string,
  pathApi: typeof path.win32,
  arch: string,
): string | null {
  const wrapperDir = pathApi.dirname(wrapperPath);
  const packageNames = getWindowsPlatformPackageNames(arch);
  const nodeModulesRoots = [
    pathApi.join(wrapperDir, "node_modules"),
    pathApi.join(wrapperDir, "node_modules", "@github", "copilot", "node_modules"),
    pathApi.join(wrapperDir, "..", "node_modules"),
    pathApi.join(wrapperDir, "..", "lib", "node_modules"),
    pathApi.join(wrapperDir, "..", "Data", "global", "node_modules"),
    pathApi.join(wrapperDir, "..", "install", "global", "node_modules"),
  ];

  for (const root of nodeModulesRoots) {
    for (const packageName of packageNames) {
      const probe = pathApi.join(root, "@github", packageName, "copilot.exe");
      const resolved = canonicalizeExistingFile(probe);
      if (resolved && isAcceptedUnwrappedNativeBinary(resolved, pathApi)) {
        return resolved;
      }
    }
  }
  return null;
}

function extractWrapperTargets(
  wrapperPath: string,
  content: string,
  pathApi: typeof path.win32,
): string[] {
  const wrapperDir = pathApi.dirname(wrapperPath);
  const targets: string[] = [];
  const seen = new Set<string>();
  const pushResolved = (resolved: string) => {
    const normalized = pathApi.normalize(resolved);
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      targets.push(normalized);
    }
  };
  const addRelativeTarget = (rawTarget: string | undefined) => {
    const trimmed = rawTarget?.trim();
    if (!trimmed) return;
    pushResolved(pathApi.resolve(wrapperDir, trimmed.replace(/^[\\/]+/, "")));
  };
  const addAbsoluteOrRelativeTarget = (rawTarget: string | undefined) => {
    const trimmed = rawTarget?.trim();
    if (!trimmed) return;
    if (/^[A-Za-z]:[\\/]/.test(trimmed)) {
      pushResolved(trimmed);
    } else {
      pushResolved(pathApi.resolve(wrapperDir, trimmed.replace(/^[\\/]+/, "")));
    }
  };

  if (WINDOWS_WRAPPER_RE.test(wrapperPath)) {
    const shimPath = wrapperPath.replace(WINDOWS_WRAPPER_RE, ".shim");
    const shimContent = readBoundedTextFile(shimPath);
    if (shimContent) {
      const shimMatch = /^\s*path\s*=\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\r\n]+?))\s*$/im.exec(
        shimContent,
      );
      addAbsoluteOrRelativeTarget(shimMatch?.[1] ?? shimMatch?.[2] ?? shimMatch?.[3]);
    }
  }

  const relativePatterns = [
    /["'](?:%dp0%|%~dp0|\$\{?(?:basedir|PSScriptRoot)\}?)([\\/]?[^"'\r\n]+?\.(?:js|mjs|cjs|cmd|bat|ps1|exe))["']/gi,
    /(?:^|[\s&|])(?:%dp0%|%~dp0|\$\{?(?:basedir|PSScriptRoot)\}?)([\\/]?[^\s"'&|<>\r\n]+?\.(?:js|mjs|cjs|cmd|bat|ps1|exe))/gi,
  ];
  for (const pattern of relativePatterns) {
    for (const match of content.matchAll(pattern)) {
      addRelativeTarget(match[1]);
    }
  }

  const absolutePatterns = [
    /["']([A-Za-z]:[\\/][^"'\r\n]+?\.(?:js|mjs|cjs|cmd|bat|ps1|exe))["']/gi,
    /(?:^|[\s&|])([A-Za-z]:[\\/][^\s"'&|<>\r\n]+?\.(?:js|mjs|cjs|cmd|bat|exe))/gi,
  ];
  for (const pattern of absolutePatterns) {
    for (const match of content.matchAll(pattern)) {
      addAbsoluteOrRelativeTarget(match[1]);
    }
  }

  return targets;
}

function unwrapWindowsWrapper(
  wrapperPath: string,
  pathApi: typeof path.win32,
  arch: string,
  visited = new Set<string>(),
  depth = 0,
): string | null {
  if (depth > MAX_WRAPPER_HOPS) return null;
  const key = wrapperPath.toLowerCase();
  if (visited.has(key)) return null;
  visited.add(key);

  const content = readBoundedTextFile(wrapperPath);
  if (content !== null) {
    for (const target of extractWrapperTargets(wrapperPath, content, pathApi)) {
      if (WINDOWS_EXECUTABLE_RE.test(target)) {
        if (isAcceptedUnwrappedNativeBinary(target, pathApi)) {
          const resolved = canonicalizeExistingFile(target);
          if (resolved && isAcceptedUnwrappedNativeBinary(resolved, pathApi)) {
            return resolved;
          }
        }
        continue;
      }
      if (JS_ENTRYPOINT_RE.test(target)) {
        const nativeFromScript = findNativeCopilotBinaryNearScript(target, pathApi, arch);
        if (nativeFromScript) return nativeFromScript;
        continue;
      }
      if (WINDOWS_WRAPPER_RE.test(target)) {
        const chained = unwrapWindowsWrapper(target, pathApi, arch, visited, depth + 1);
        if (chained) return chained;
      }
    }
  }

  if (isExistingRegularFile(wrapperPath)) {
    return findNativeCopilotBinaryNearWrapperDir(wrapperPath, pathApi, arch);
  }
  return null;
}

function resolveConfiguredCopilotCliExecutable(isWindows: boolean): string | null {
  const configured = process.env.WORKBOARD_COPILOT_CLI_PATH?.trim();
  if (!configured) return null;
  const pathApi = isWindows ? path.win32 : path.posix;
  if (!pathApi.isAbsolute(configured)) {
    throw new Error(
      `WORKBOARD_COPILOT_CLI_PATH must be an absolute path to the Copilot CLI executable: ${configured}`,
    );
  }
  if (!isExistingRegularFile(configured)) {
    throw new Error(
      `WORKBOARD_COPILOT_CLI_PATH does not point to an existing file: ${configured}`,
    );
  }
  if (!isWindows) {
    return configured;
  }
  if (WINDOWS_EXECUTABLE_RE.test(configured)) {
    return configured;
  }
  const unwrapped = unwrapWindowsWrapper(configured, path.win32, process.arch);
  if (unwrapped) return unwrapped;
  throw new Error(
    `WORKBOARD_COPILOT_CLI_PATH points to a Windows wrapper without a native copilot.exe binary: ${configured}`,
  );
}

function resolveWindowsCopilotCliExecutable(): string {
  const pathApi = path.win32;
  const system32 = pathApi.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  const resolver = pathApi.join(system32, "where.exe");
  const result = execFileSync(resolver, ["copilot"], {
    cwd: system32,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const candidates = result
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .filter(Boolean);

  let vsCodeShimCandidate: string | null = null;
  let sawUnresolvedWrapper = false;

  for (const candidate of candidates) {
    if (!pathApi.isAbsolute(candidate)) continue;
    if (isVsCodeCopilotShim(candidate)) {
      if (!vsCodeShimCandidate && WINDOWS_EXECUTABLE_RE.test(candidate)) {
        vsCodeShimCandidate = candidate;
      }
      continue;
    }
    if (WINDOWS_EXECUTABLE_RE.test(candidate)) {
      return candidate;
    }
    if (WINDOWS_NON_WRAPPER_EXT_RE.test(candidate)) {
      continue;
    }
    if (WINDOWS_WRAPPER_RE.test(candidate) || pathApi.extname(candidate) === "") {
      const unwrapped = unwrapWindowsWrapper(candidate, pathApi, process.arch);
      if (unwrapped) return unwrapped;
      sawUnresolvedWrapper = true;
    }
  }

  if (vsCodeShimCandidate && !sawUnresolvedWrapper) {
    return vsCodeShimCandidate;
  }

  if (sawUnresolvedWrapper) {
    throw new Error(
      "Copilot CLI has no directly spawnable executable on PATH (found only shell wrappers without a native copilot.exe); reinstall @github/copilot with its Windows binary package (@github/copilot-win32-x64 / @github/copilot-win32-arm64), install via `winget install GitHub.Copilot`, or set WORKBOARD_COPILOT_CLI_PATH.",
    );
  }
  throw new Error(
    "Copilot CLI has no directly spawnable executable on PATH; install the CLI executable rather than a shell wrapper.",
  );
}

function resolvePosixCopilotCliExecutable(): string {
  const result = execFileSync("which", ["copilot"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    windowsHide: true,
  });
  const candidates = result
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .filter(Boolean);
  const first = candidates[0];
  if (!first) {
    throw new Error(
      "Copilot CLI has no directly spawnable executable on PATH; install the CLI executable rather than a shell wrapper.",
    );
  }
  if (!isVsCodeCopilotShim(first)) {
    return first;
  }

  try {
    const allResult = execFileSync("which", ["-a", "copilot"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const nonShim = allResult
      .split(/\r?\n/)
      .map((candidate) => candidate.trim())
      .find((candidate) => Boolean(candidate) && !isVsCodeCopilotShim(candidate));
    if (nonShim) return nonShim;
  } catch {
    // Fall back to the VS Code shim if `which -a` is unavailable.
  }

  return first;
}

export function resolveCopilotCliExecutable(): string {
  const isWindows = process.platform === "win32";
  const configured = resolveConfiguredCopilotCliExecutable(isWindows);
  if (configured) return configured;
  return isWindows
    ? resolveWindowsCopilotCliExecutable()
    : resolvePosixCopilotCliExecutable();
}

