import path from "node:path";

let cachedGitExecutable: string | null = null;

export function resolveGitExecutable(): string {
  if (process.platform !== "win32") return "git";
  if (cachedGitExecutable) return cachedGitExecutable;

  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const system32 = path.join(systemRoot, "System32");
  const proc = process as typeof process & {
    getBuiltinModule?: (id: string) => {
      execFileSync?: (file: string, args: string[], opts: Record<string, unknown>) => string;
      existsSync?: (p: string) => boolean;
    } | undefined;
  };
  const cp = proc.getBuiltinModule?.("node:child_process");
  const fsMod = proc.getBuiltinModule?.("node:fs");

  try {
    const out = cp?.execFileSync?.(path.join(system32, "where.exe"), ["git"], {
      cwd: system32,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const resolved = out
      ?.split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => path.isAbsolute(line) && /\.exe$/i.test(line));
    if (resolved) {
      cachedGitExecutable = resolved;
      return resolved;
    }
  } catch {
    // Fall back to standard installation directories below.
  }

  for (const candidate of [
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "cmd", "git.exe"),
    path.join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Git", "cmd", "git.exe"),
    path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Git", "cmd", "git.exe"),
  ]) {
    if (candidate && path.isAbsolute(candidate) && fsMod?.existsSync?.(candidate)) {
      cachedGitExecutable = candidate;
      return candidate;
    }
  }

  throw new Error("Git executable (git.exe) was not found on this Windows host.");
}

const ALLOWED_GIT_ENV_KEYS_LOWER = new Set([
  "path",
  "pathext",
  "systemroot",
  "windir",
  "comspec",
  "temp",
  "tmp",
  "tmpdir",
  "home",
  "userprofile",
  "homedrive",
  "homepath",
  "appdata",
  "localappdata",
  "programfiles",
  "programfiles(x86)",
  "programw6432",
  "lang",
  "lc_all",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "ssh_auth_sock",
]);

export function buildMinimalGitEnvironment(
  overrides: Record<string, string | undefined> = {},
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const allowInsecureHttp = source.WORKBOARD_ALLOW_INSECURE_HTTP_GIT === "true";
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: source.NODE_ENV ?? "production",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: allowInsecureHttp ? "http:https:ssh" : "https:ssh",
    GIT_ADVICE: "0",
  };
  for (const [key, value] of Object.entries(source)) {
    const lower = key.toLowerCase();
    if (
      value !== undefined &&
      (ALLOWED_GIT_ENV_KEYS_LOWER.has(lower) ||
        (source.NODE_ENV === "test" && lower === "git_trace2_event"))
    ) {
      env[key] = value;
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

const DANGEROUS_REPO_LOCAL_GIT_KEYS = [
  /^filter\.(.+)\.(clean|smudge|process)$/i,
  /^diff\.(.+)\.(textconv|command)$/i,
  /^diff\.external$/i,
  /^merge\.(.+)\.driver$/i,
  /^gpg(?:\..+)?\.program$/i,
  /^core\.(sshcommand|askpass|gitproxy|pager|editor|alternaterefscommand)$/i,
  /^credential(?:\..+)?\.helper$/i,
  /^remote\.(.+)\.(uploadpack|receivepack|proxy)$/i,
  /^http(?:\..+)?\.(proxy|extraheader)$/i,
  /^protocol\.ext\.allow$/i,
];

const UNCLEARABLE_DANGEROUS_GIT_KEYS = [
  /^url\.(.+)\.(insteadof|pushinsteadof)$/i,
  /^core\.worktree$/i,
  /^extensions\.worktreeconfig$/i,
];

function canonicalizeGitConfigKey(key: string): string {
  const firstDot = key.indexOf(".");
  const lastDot = key.lastIndexOf(".");
  if (firstDot <= 0 || lastDot <= firstDot) return key.toLowerCase();
  // In Git, section (first) and variable (last) are case-insensitive, while subsection (middle) is case-sensitive.
  return `${key.slice(0, firstDot).toLowerCase()}.${key.slice(firstDot + 1, lastDot)}.${key.slice(lastDot + 1).toLowerCase()}`;
}

export function buildGitConfigEnvOverrides(entries: ReadonlyArray<readonly [string, string]>): Record<string, string> {
  const env: Record<string, string> = {
    GIT_CONFIG_COUNT: String(entries.length),
  };
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return env;
}

/**
 * Inspects repo-local `.git/config` keys (including `[include]` / `[includeIf]`, read-only)
 * and returns `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_*` / `GIT_CONFIG_VALUE_*` env overrides
 * that neutralize executable filters, helpers, proxies, and command hooks — preserving exact
 * subsection casing and `=` characters inside subsection names. Fails closed on un-clearable
 * multi-valued URL rewrite directives (`url.*.insteadOf` / `pushInsteadOf`) or config errors.
 */
export async function inspectRepoLocalGitSafetyEnv(cwd: string): Promise<Record<string, string>> {
  const proc = process as typeof process & {
    getBuiltinModule?: (id: string) => {
      spawn?: typeof import("node:child_process").spawn;
      realpathSync?: typeof import("node:fs").realpathSync;
    } | undefined;
  };
  const spawnFn = proc.getBuiltinModule?.("node:child_process")?.spawn;
  const fsModule = proc.getBuiltinModule?.("node:fs");
  const baselineEntries: Array<[string, string]> = [
    ["core.fsmonitor", "false"],
    ["core.hooksPath", process.platform === "win32" ? "NUL" : "/dev/null"],
    ["submodule.recurse", "false"],
    ["fetch.recurseSubmodules", "no"],
  ];
  if (!spawnFn) return buildGitConfigEnvOverrides(baselineEntries);
  const gitBin = resolveGitExecutable();
  const safeGitPrefix = [
    "-c", "core.fsmonitor=false",
    "-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`,
    "-c", "submodule.recurse=false",
    "-c", "fetch.recurseSubmodules=no",
  ];
  const runProbe = (args: string[]) =>
    new Promise<{ stdout: string; code: number | null; error?: Error }>((resolve) => {
      let out = "";
      const child = spawnFn(
        gitBin,
        [...safeGitPrefix, ...args],
        { cwd, env: buildMinimalGitEnvironment(), windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
      );
      child.stdout?.on("data", (d: Buffer | string) => { out += d.toString(); });
      child.on("error", (error: Error) => resolve({ stdout: "", code: null, error }));
      child.on("close", (code: number | null) => resolve({ stdout: out, code }));
    });

  // Verify the resolved Git worktree root contains cwd (prevents core.worktree host escape).
  const topLevelProbe = await runProbe(["rev-parse", "--show-toplevel"]);
  if (topLevelProbe.error || topLevelProbe.code !== 0 || !topLevelProbe.stdout.trim()) {
    throw new Error("Could not verify repository worktree boundary safely.");
  }
  const topLevelRaw = topLevelProbe.stdout.trim();
  const normalizeForCompare = (value: string) => {
    const resolved = fsModule?.realpathSync ? (() => {
      try { return fsModule.realpathSync(value); } catch { return path.resolve(value); }
    })() : path.resolve(value);
    const cleaned = resolved.replace(/[\\/]+$/, "");
    return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
  };
  const normTop = normalizeForCompare(topLevelRaw);
  const normCwd = normalizeForCompare(cwd);
  const relativeFromTop = path.relative(normTop, normCwd);
  if (
    relativeFromTop === ".." ||
    relativeFromTop.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeFromTop)
  ) {
    throw new Error("Refusing repository whose Git worktree resolves outside the workspace.");
  }

  const result = await runProbe(["config", "--local", "--includes", "--name-only", "--get-regexp", "."]);
  // Git exits 1 when no config keys match; any other non-zero exit or spawn error fails closed.
  if (result.error || (result.code !== 0 && result.code !== 1)) {
    throw new Error("Could not inspect repository-local Git configuration safely.");
  }
  const entries: Array<[string, string]> = [];
  const seen = new Set<string>();
  const clearedFilters = new Set<string>();
  for (const rawLine of result.stdout.split(/\r?\n/)) {
    const key = rawLine.trim();
    if (!key) continue;
    if (UNCLEARABLE_DANGEROUS_GIT_KEYS.some((pattern) => pattern.test(key))) {
      throw new Error(`Refusing repository with unsafe repo-local Git configuration (${key}).`);
    }
    const dedupKey = canonicalizeGitConfigKey(key);
    if (seen.has(dedupKey)) continue;
    const filterMatch = /^filter\.(.+)\.(clean|smudge|process)$/i.exec(key);
    if (filterMatch) {
      seen.add(dedupKey);
      entries.push([key, ""]);
      // Subsection names in Git are case-sensitive: do NOT lowercase filterName.
      const filterName = filterMatch[1];
      if (filterName && !clearedFilters.has(filterName)) {
        clearedFilters.add(filterName);
        entries.push([`filter.${filterName}.required`, "false"]);
      }
      continue;
    }
    if (/^protocol\.ext\.allow$/i.test(key)) {
      seen.add(dedupKey);
      entries.push([key, "never"]);
      continue;
    }
    if (DANGEROUS_REPO_LOCAL_GIT_KEYS.some((pattern) => pattern.test(key))) {
      seen.add(dedupKey);
      entries.push([key, ""]);
    }
  }
  entries.push(...baselineEntries);
  return buildGitConfigEnvOverrides(entries);
}

export async function inspectRepoLocalGitSafetyArgs(cwd: string): Promise<string[]> {
  // Retained for callers that only need verification; overrides are applied via inspectRepoLocalGitSafetyEnv.
  await inspectRepoLocalGitSafetyEnv(cwd);
  return [];
}
