import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { resolveCopilotCliExecutable } from "@/lib/copilot-cli-executable";
import { buildMinimalGitEnvironment, resolveGitExecutable } from "@/lib/git-env";
import { CaseIqIntegrationError } from "@/lib/caseiq-errors";
import {
  CASEIQ_WEB_LIMITATION,
  caseIqHostInstallationSchema,
  type CaseIqHostInstallationStatus,
  type CaseIqStatus,
} from "@/lib/caseiq-options";
import {
  getCaseIqStateRoot,
  isDisallowedUncPath,
  isProtectedHostSecretPath,
  stripWin32DevicePrefix,
} from "@/lib/native-runtime-paths";
import { nativeBindingCompatibilityKey, type NativeInstallationIdentity } from "@/lib/native-session-identity";

const executeFile = promisify(execFile);
const registrationSchema = z.object({
  root: z.string().min(1),
  launcherSha256: z.unknown().optional(),
  sourceCommit: z.unknown().optional(),
  nativeVersion: z.unknown().optional(),
}).strict().transform(({ root }) => ({ root }));

export type CaseIqRegistration = z.infer<typeof registrationSchema>;

class CaseIqRegistrationError extends CaseIqIntegrationError {
  constructor(message: string, readonly configured: boolean, cause?: unknown) {
    super(message);
    if (cause !== undefined) this.cause = cause;
  }
}

export interface CaseIqInstallation extends NativeInstallationIdentity {
  root: string;
  sourceBranch?: string | null;
  sourceDirty?: boolean;
  packs: { id: string; name: string }[];
}

export function assertCaseIqCheckout(commit: string): void {
  if (!/^[a-f0-9]{40,64}$/.test(commit)) {
    throw new CaseIqIntegrationError("The CaseIQ source revision could not be recorded. Check read access to its Git metadata; WorkBoard does not modify that repository.");
  }
}

export function verifyCaseIqCli(versionText: string, helpText: string): string {
  const version = /GitHub Copilot CLI (\d+)\.(\d+)\.(\d+)/.exec(versionText);
  const required = ["--interactive", "--session-id", "--resume", "--plugin-dir", "--additional-mcp-config",
    "--allow-tool", "--disable-mcp-server", "--secret-env-vars", "--no-auto-update"];
  if (!version || required.some((flag) => !helpText.includes(flag))) {
    throw new CaseIqIntegrationError("The installed Copilot CLI lacks a verified CaseIQ prompt/resume interface. Revalidate CLI compatibility before starting a Run.");
  }
  return `${version[1]}.${version[2]}.${version[3]}`;
}

export async function readOptionalCaseIqText(file: string): Promise<string | null> {
  try { return await readFile(/* turbopackIgnore: true */ file, "utf8"); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

export function getCaseIqRegistrationFilePath(): string {
  return path.join(/* turbopackIgnore: true */ process.cwd(), "data", "caseiq", "installation.json");
}

export async function readCaseIqRegistration(): Promise<CaseIqRegistration> {
  const root = process.env.WORKBOARD_CASEIQ_ROOT?.trim();
  let value: unknown;
  if (root) {
    value = { root };
  } else {
    let content: string | null;
    try {
      content = await readOptionalCaseIqText(getCaseIqRegistrationFilePath());
    } catch (error) {
      throw new CaseIqRegistrationError("CaseIQ host registration could not be read. Check host configuration and server logs.", true, error);
    }
    if (content === null) {
      throw new CaseIqRegistrationError("Configure the trusted CaseIQ installation on this WorkBoard host (Settings → CaseIQ installation).", false);
    }
    try { value = JSON.parse(content.replace(/^\uFEFF/, "")); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new CaseIqRegistrationError("CaseIQ host registration contains invalid JSON. Correct it outside WorkBoard before retrying.", true);
    }
  }
  const registration = registrationSchema.safeParse(value);
  if (!registration.success) {
    throw new CaseIqRegistrationError("CaseIQ host registration is invalid. Check its installation root and supported fields; see the integration guide.", true);
  }
  if (!path.isAbsolute(registration.data.root) || registration.data.root.includes("\0")) {
    throw new CaseIqRegistrationError("The configured CaseIQ root must be an absolute path without null characters.", true);
  }
  return registration.data;
}

async function command(name: string): Promise<string | null> {
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  try {
    const result = await executeFile(path.join(system32, "where.exe"), [name], {
      cwd: system32,
      windowsHide: true,
      timeout: 10_000,
    });
    return result.stdout.trim().split(/\r?\n/).find((line) => path.isAbsolute(line.trim()))?.trim() || null;
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === 1 || error.code === "ENOENT")) return null;
    throw error;
  }
}

export async function getCaseIqPromptPowerShell(): Promise<string> {
  if (process.platform !== "win32") {
    throw new CaseIqIntegrationError("CaseIQ integration requires a Windows execution host.");
  }
  const executable = await command("pwsh.exe");
  if (!executable) {
    throw new CaseIqIntegrationError("PowerShell 7 (pwsh.exe) is required for CaseIQ web execution. Prepare it on the host; Windows PowerShell 5.1 cannot reliably read CaseIQ's generated long paths.");
  }
  let version: string;
  try {
    const result = await executeFile(executable, [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()",
    ], { windowsHide: true, timeout: 10_000 });
    version = result.stdout.trim();
  } catch (error) {
    console.error("[CaseIQ] PowerShell host verification failed.", error);
    throw new CaseIqIntegrationError("The CaseIQ PowerShell host could not be verified. Check the host installation and server diagnostics.");
  }
  const match = /^(\d+)\.\d+\.\d+(?:[-+][a-z0-9._-]+)?$/i.exec(version);
  if (!match || Number(match[1]) < 7) {
    throw new CaseIqIntegrationError("CaseIQ web execution requires PowerShell 7 or newer; the resolved host is incompatible.");
  }
  return executable;
}

async function requirePlainCaseIqDirectory(directory: string): Promise<void> {
  const entry = await lstat(/* turbopackIgnore: true */ directory);
  if (!entry.isDirectory() || entry.isSymbolicLink()) {
    throw new CaseIqIntegrationError("CaseIQ plugin and support-pack directories must be regular directories, not symbolic links or junctions. Revalidate the installation outside WorkBoard.");
  }
}

let committedPackIndex: { key: string; ids: Promise<readonly string[]> } | null = null;

async function committedPackIds(root: string, sourceCommit: string): Promise<readonly string[]> {
  const resolvedRoot = path.resolve(root);
  const key = `${process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot}\0${sourceCommit}`;
  let entry = committedPackIndex;
  if (!entry || entry.key !== key) {
    const ids = executeFile(
      resolveGitExecutable(),
      ["-c", "core.fsmonitor=false", "-C", root, "--no-pager", "ls-tree", "-r", "-z", "--name-only", sourceCommit, "--", "support-packs"],
      {
        env: buildMinimalGitEnvironment(),
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 8 * 1024 * 1024,
      },
    ).then(({ stdout }) => Object.freeze(stdout.split("\0").flatMap((file) => {
      const match = /^support-packs\/([a-z0-9][a-z0-9._-]{0,99})\/pack\.yaml$/.exec(file);
      return match ? [match[1]] : [];
    })));
    entry = { key, ids };
    committedPackIndex = entry;
  }
  try { return await entry.ids; }
  catch (error) {
    if (committedPackIndex === entry) committedPackIndex = null;
    throw error;
  }
}

export async function readCaseIqPackCatalog(root: string, sourceCommit: string): Promise<CaseIqInstallation["packs"]> {
  if (!/^[a-f0-9]{40,64}$/.test(sourceCommit)) {
    throw new CaseIqIntegrationError("CaseIQ support packs require a readable source revision.");
  }
  const packsRoot = path.join(/* turbopackIgnore: true */ root, "support-packs");
  await requirePlainCaseIqDirectory(packsRoot);
  const packs: CaseIqInstallation["packs"] = [];
  for (const id of await committedPackIds(root, sourceCommit)) {
    await requirePlainCaseIqDirectory(path.join(packsRoot, id));
    const manifestPath = path.join(packsRoot, id, "pack.yaml");
    const manifest = await lstat(/* turbopackIgnore: true */ manifestPath);
    if (!manifest.isFile() || manifest.isSymbolicLink()) {
      throw new CaseIqIntegrationError("A committed CaseIQ pack manifest is not a regular file. Revalidate the installation outside WorkBoard.");
    }
    const parsed = z.object({ metadata: z.object({ id: z.string(), name: z.string().optional() }) })
      .parse(parseYaml(await readFile(/* turbopackIgnore: true */ manifestPath, "utf8")));
    if (parsed.metadata.id !== id) {
      throw new CaseIqIntegrationError("CaseIQ pack metadata is inconsistent; repair it outside WorkBoard.");
    }
    packs.push({ id, name: parsed.metadata.name ?? id });
  }
  return packs.sort((left, right) => left.name.localeCompare(right.name));
}

export async function getCaseIqInstallation(): Promise<CaseIqInstallation> {
  if (process.platform !== "win32") throw new CaseIqIntegrationError("CaseIQ integration requires a Windows execution host.");
  return inspectCaseIqInstallation(await readCaseIqRegistration());
}

export async function getCaseIqInstallationPaths(): Promise<Pick<NativeInstallationIdentity, "launcherPath" | "nativeExecutable">> {
  const registration = await readCaseIqRegistration();
  const registeredRoot = registration.root;
  const root = await realpath(/* turbopackIgnore: true */ registeredRoot);
  return { launcherPath: path.join(root, "caseiq.ps1"), nativeExecutable: resolveCopilotCliExecutable() };
}

async function inspectCaseIqInstallation(registration: CaseIqRegistration): Promise<CaseIqInstallation> {
  const registeredRoot = registration.root;
  const canonicalRoot = await realpath(/* turbopackIgnore: true */ registeredRoot);
  const launcherPath = path.join(canonicalRoot, "caseiq.ps1");
  const source = await readFile(/* turbopackIgnore: true */ launcherPath);
  const launcherSha256 = createHash("sha256").update(source).digest("hex");
  const git = async (...args: string[]) => (await executeFile(
    resolveGitExecutable(),
    ["-c", "core.fsmonitor=false", "-C", canonicalRoot, ...args],
    {
      env: buildMinimalGitEnvironment(),
      windowsHide: true,
      timeout: 10_000,
    },
  )).stdout.trim();
  const [commit, branch, dirty] = await Promise.all([
    git("rev-parse", "HEAD"), git("branch", "--show-current"), git("status", "--porcelain", "--untracked-files=no"),
  ]);
  assertCaseIqCheckout(commit);
  const nativeExecutable = resolveCopilotCliExecutable();
  const [version, help] = await Promise.all([
    executeFile(nativeExecutable, ["--no-auto-update", "--version"], { windowsHide: true, timeout: 10_000 }),
    executeFile(nativeExecutable, ["--no-auto-update", "--help"], { windowsHide: true, timeout: 10_000 }),
  ]);
  const nativeVersion = verifyCaseIqCli(version.stdout, help.stdout);
  if (!await command("gh.exe")) {
    throw new CaseIqIntegrationError("GitHub CLI is required by the original CaseIQ launcher. Prepare it on the execution host, then retry.");
  }
  await Promise.all(["runtime", "telemetry"].map((directory) =>
    requirePlainCaseIqDirectory(path.join(canonicalRoot, directory))));
  const packs = await readCaseIqPackCatalog(canonicalRoot, commit);
  if (!packs.some((pack) => pack.id === "platform")) {
    throw new CaseIqIntegrationError("The committed CaseIQ platform support pack is unavailable. Revalidate the installation outside WorkBoard.");
  }
  return {
    root: canonicalRoot, launcherPath, launcherSha256, nativeExecutable, sourceCommit: commit, nativeVersion,
    sourceBranch: branch || null, sourceDirty: Boolean(dirty),
    packs,
  };
}

let pendingStatus: Promise<CaseIqStatus> | null = null;

export function getCaseIqStatus(): Promise<CaseIqStatus> {
  if (!pendingStatus) pendingStatus = readCaseIqStatus().finally(() => { pendingStatus = null; });
  return pendingStatus;
}

async function readCaseIqStatus(): Promise<CaseIqStatus> {
  const webExecution = { supported: true, reason: CASEIQ_WEB_LIMITATION, fallback: "none" as const };
  let registration: CaseIqRegistration | null = null;
  try {
    registration = await readCaseIqRegistration();
    if (process.platform !== "win32") throw new CaseIqIntegrationError("CaseIQ integration requires a Windows execution host.");
    const installation = await inspectCaseIqInstallation(registration);
    try {
      await getCaseIqPromptPowerShell();
    } catch (error) {
      if (!(error instanceof CaseIqIntegrationError)) throw error;
      webExecution.supported = false;
      webExecution.reason = error.message;
    }
    const prefix = path.join(getCaseIqStateRoot(), "packages");
    const scope = await command("conductor-scope-assist") ?? await command("scope-assist");
    const localScope = await readOptionalCaseIqText(path.join(prefix, "conductor-scope-assist.cmd")) ??
      await readOptionalCaseIqText(path.join(prefix, "scope-assist.cmd"));
    return {
      configured: true, launchable: true, reason: null, sourceCommit: installation.sourceCommit,
      compatibilityKey: nativeBindingCompatibilityKey(installation),
      packs: installation.packs,
      warnings: [
        ...(!webExecution.supported ? [webExecution.reason] : []),
        ...(scope || localScope !== null ? [] : ["Scope Assist was not detected. The original launcher may need dependency/package authentication setup; a web Run reports preparation failures instead of opening Terminal."]),
        "SafeWright is optional for browser workflows; a missing global command is not a launch blocker.",
        "CaseIQ keeps its native plugins, permissions and telemetry. WorkBoard does not grant unrestricted CLI access or answer authentication/approval prompts.",
      ],
      webExecution,
    };
  } catch (error) {
    if (error instanceof CaseIqRegistrationError && error.cause !== undefined) {
      console.error("[CaseIQ] Host registration could not be read.", error.cause);
    } else if (!(error instanceof CaseIqIntegrationError)) {
      console.error("[CaseIQ] Readiness probe failed.", error);
    }
    return {
      configured: registration !== null || error instanceof CaseIqRegistrationError && error.configured,
      launchable: false, reason: process.platform !== "win32" ? "CaseIQ integration requires a Windows execution host."
        : error instanceof CaseIqIntegrationError ? error.message : "CaseIQ installation could not be verified. Check host configuration and server logs.",
      sourceCommit: null, compatibilityKey: null, packs: [], warnings: [], webExecution,
    };
  }
}

export function resetCaseIqInstallationCache(): void {
  committedPackIndex = null;
  pendingStatus = null;
}

async function detectRegistrationSource(): Promise<"env" | "file" | "none"> {
  if (process.env.WORKBOARD_CASEIQ_ROOT?.trim()) return "env";
  try {
    await lstat(/* turbopackIgnore: true */ getCaseIqRegistrationFilePath());
    return "file";
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "none";
    return "file";
  }
}

async function ensurePlainDataDirectory(directory: string): Promise<void> {
  const existing = await lstat(/* turbopackIgnore: true */ directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new CaseIqIntegrationError("Refusing redirected WorkBoard data directory.", 403);
    }
    return;
  }
  await mkdir(/* turbopackIgnore: true */ directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const created = await lstat(/* turbopackIgnore: true */ directory);
  if (created.isSymbolicLink() || !created.isDirectory()) {
    throw new CaseIqIntegrationError("Refusing redirected WorkBoard data directory.", 403);
  }
}

export async function getCaseIqHostInstallationSummary(options: {
  allowHostPaths?: boolean;
} = {}): Promise<CaseIqHostInstallationStatus> {
  const allowHostPaths = options.allowHostPaths === true;
  const source = await detectRegistrationSource();
  const isWindows = process.platform === "win32";
  const editableInUi = allowHostPaths && isWindows && source !== "env";

  let registration: CaseIqRegistration | null = null;
  let webExecutionSupported = false;
  let webExecutionReason: string | null = null;

  try {
    registration = await readCaseIqRegistration();
    if (!isWindows) {
      throw new CaseIqIntegrationError("CaseIQ integration requires a Windows execution host.", 400);
    }
    const installation = await inspectCaseIqInstallation(registration);
    try {
      await getCaseIqPromptPowerShell();
      webExecutionSupported = true;
      webExecutionReason = null;
    } catch (error) {
      if (!(error instanceof CaseIqIntegrationError)) throw error;
      webExecutionSupported = false;
      webExecutionReason = error.message;
    }
    const prefix = path.join(getCaseIqStateRoot(), "packages");
    const scope = await command("conductor-scope-assist") ?? await command("scope-assist");
    const localScope = await readOptionalCaseIqText(path.join(prefix, "conductor-scope-assist.cmd")) ??
      await readOptionalCaseIqText(path.join(prefix, "scope-assist.cmd"));
    const warnings = [
      ...(!webExecutionSupported && webExecutionReason ? [webExecutionReason] : []),
      ...(scope || localScope !== null
        ? []
        : ["Scope Assist was not detected globally. The original launcher may need package authentication setup on first Run."]),
    ];
    return caseIqHostInstallationSchema.parse({
      availableOnHost: allowHostPaths && isWindows,
      source,
      configured: true,
      launchable: true,
      editableInUi,
      root: allowHostPaths ? installation.root : null,
      reason: null,
      sourceCommit: installation.sourceCommit,
      sourceBranch: installation.sourceBranch ?? null,
      sourceDirty: Boolean(installation.sourceDirty),
      nativeVersion: installation.nativeVersion,
      packCount: installation.packs.length,
      webExecutionSupported,
      webExecutionReason,
      warnings,
    });
  } catch (error) {
    if (error instanceof CaseIqRegistrationError && error.cause !== undefined) {
      console.error("[CaseIQ] Host registration could not be read.", error.cause);
    } else if (!(error instanceof CaseIqIntegrationError)) {
      console.error("[CaseIQ] Installation summary probe failed.", error);
    }
    const configured = registration !== null || (error instanceof CaseIqRegistrationError && error.configured);
    const reason = !isWindows
      ? "CaseIQ integration requires a Windows execution host."
      : error instanceof CaseIqIntegrationError
        ? error.message
        : "CaseIQ installation could not be verified. Check the selected directory and prerequisites.";
    return caseIqHostInstallationSchema.parse({
      availableOnHost: allowHostPaths && isWindows,
      source,
      configured,
      launchable: false,
      editableInUi,
      root: allowHostPaths ? registration?.root ?? null : null,
      reason,
      sourceCommit: null,
      sourceBranch: null,
      sourceDirty: false,
      nativeVersion: null,
      packCount: 0,
      webExecutionSupported: false,
      webExecutionReason: null,
      warnings: [],
    });
  }
}

export async function saveCaseIqHostRegistration(rawRoot: string): Promise<CaseIqHostInstallationStatus> {
  if (process.platform !== "win32") {
    throw new CaseIqIntegrationError("CaseIQ integration requires a Windows execution host.", 400);
  }
  if (process.env.WORKBOARD_CASEIQ_ROOT?.trim()) {
    throw new CaseIqIntegrationError(
      "CaseIQ root is currently controlled by the WORKBOARD_CASEIQ_ROOT environment variable. Clear or update WORKBOARD_CASEIQ_ROOT in .env to manage it from Settings.",
      409,
    );
  }
  const trimmed = rawRoot.trim();
  if (!trimmed || trimmed.length > 1000 || /[\u0000\r\n]/.test(trimmed) || !path.isAbsolute(trimmed)) {
    throw new CaseIqIntegrationError("Enter an absolute local path to your CaseIQ Git repository root.", 400);
  }
  if (isDisallowedUncPath(trimmed)) {
    throw new CaseIqIntegrationError("UNC network paths cannot be used for the local CaseIQ installation.", 400);
  }
  const normalized = stripWin32DevicePrefix(trimmed);
  if (isDisallowedUncPath(normalized) || isProtectedHostSecretPath(normalized)) {
    throw new CaseIqIntegrationError("The selected path cannot be used as a CaseIQ installation root.", 400);
  }

  let dirStat;
  try {
    dirStat = await lstat(/* turbopackIgnore: true */ normalized);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new CaseIqIntegrationError("The specified CaseIQ directory does not exist on this host.", 400);
    }
    throw new CaseIqIntegrationError("The specified CaseIQ directory could not be accessed.", 400);
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new CaseIqIntegrationError("CaseIQ installation root must be a regular directory, not a symbolic link or file.", 400);
  }

  const canonicalRoot = await realpath(/* turbopackIgnore: true */ normalized);
  if (isDisallowedUncPath(canonicalRoot) || isProtectedHostSecretPath(canonicalRoot)) {
    throw new CaseIqIntegrationError("The resolved CaseIQ path is not permitted.", 400);
  }

  let launcherStat;
  try {
    launcherStat = await lstat(/* turbopackIgnore: true */ path.join(canonicalRoot, "caseiq.ps1"));
  } catch {
    throw new CaseIqIntegrationError(
      "Selected folder does not contain caseiq.ps1. Choose the root directory of your local CaseIQ Git repository.",
      400,
    );
  }
  if (launcherStat.isSymbolicLink() || !launcherStat.isFile()) {
    throw new CaseIqIntegrationError("caseiq.ps1 must be a regular file inside the CaseIQ repository root.", 400);
  }

  // Verify the entire CaseIQ checkout, packs, gh CLI, and Copilot CLI before persisting.
  try {
    await inspectCaseIqInstallation({ root: canonicalRoot });
  } catch (error) {
    if (error instanceof CaseIqIntegrationError) {
      throw new CaseIqIntegrationError(error.message, 400);
    }
    throw new CaseIqIntegrationError(
      "The selected directory could not be verified as a valid CaseIQ Git installation (check Git metadata, caseiq.ps1, and support-packs/platform/pack.yaml).",
      400,
    );
  }

  const regFile = getCaseIqRegistrationFilePath();
  const dataRoot = path.join(/* turbopackIgnore: true */ process.cwd(), "data");
  const caseIqDataDir = path.dirname(regFile);
  await ensurePlainDataDirectory(dataRoot);
  await ensurePlainDataDirectory(caseIqDataDir);

  const existingFile = await lstat(/* turbopackIgnore: true */ regFile).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existingFile && (existingFile.isSymbolicLink() || !existingFile.isFile())) {
    throw new CaseIqIntegrationError("Refusing redirected CaseIQ registration file.", 403);
  }

  const tempFile = `${regFile}.${randomUUID()}.tmp`;
  await writeFile(/* turbopackIgnore: true */ tempFile, `${JSON.stringify({ root: canonicalRoot }, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
  try {
    await rename(/* turbopackIgnore: true */ tempFile, /* turbopackIgnore: true */ regFile);
  } catch (error) {
    await rm(/* turbopackIgnore: true */ tempFile, { force: true }).catch(() => {});
    throw error;
  }

  resetCaseIqInstallationCache();
  return getCaseIqHostInstallationSummary({ allowHostPaths: true });
}

export async function clearCaseIqHostRegistration(): Promise<CaseIqHostInstallationStatus> {
  if (process.env.WORKBOARD_CASEIQ_ROOT?.trim()) {
    throw new CaseIqIntegrationError(
      "CaseIQ root is currently controlled by the WORKBOARD_CASEIQ_ROOT environment variable. Clear it in .env instead.",
      409,
    );
  }
  const regFile = getCaseIqRegistrationFilePath();
  const existing = await lstat(/* turbopackIgnore: true */ regFile).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (existing) {
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new CaseIqIntegrationError("Refusing redirected CaseIQ registration file.", 403);
    }
    await rm(/* turbopackIgnore: true */ regFile);
  }
  resetCaseIqInstallationCache();
  return getCaseIqHostInstallationSummary({ allowHostPaths: true });
}
