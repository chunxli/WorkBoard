import { createHash, randomUUID } from "node:crypto";
import { appendFile, copyFile, lstat, open, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isProtectedHostSecretPath, stripWin32DevicePrefix } from "@/lib/native-runtime-paths";
import { redactSensitiveToolOutput, serializeRedactedSessionEvent } from "@/lib/secret-redaction";
import { assertNotSymlinkFile, ensureSafeWorkboardDirectory } from "@/lib/workboard-acl";
import type { WorkAttachment } from "@/lib/work-attachment-types";

const RUN_LOG_TAIL_BYTES = 512 * 1024;
const RUN_DIFF_PREVIEW_BYTES = 512 * 1024;
const RUN_LOG_TRUNCATED_MESSAGE =
  "[Earlier output omitted. Download stdout.log for the complete output.]";
const RUN_DIFF_TRUNCATED_MESSAGE =
  "[Diff preview truncated. Download diff.patch for the complete diff.]";

const globalForRunArtifacts = globalThis as unknown as {
  runFinalizationQueues?: Map<string, Promise<unknown>>;
  steeringArtifactQueues?: Map<string, Promise<unknown>>;
};
const runFinalizationQueues =
  globalForRunArtifacts.runFinalizationQueues ?? new Map<string, Promise<unknown>>();
globalForRunArtifacts.runFinalizationQueues = runFinalizationQueues;
const steeringArtifactQueues =
  globalForRunArtifacts.steeringArtifactQueues ?? new Map<string, Promise<unknown>>();
globalForRunArtifacts.steeringArtifactQueues = steeringArtifactQueues;

export interface RunArtifactPaths {
  outputDirectory: string;
  result: string;
  transcript: string;
  diff: string;
  snapshot: string;
  stdout: string;
  stderr: string;
  steering: string;
}

export interface RunArtifactDigest {
  byteSize: number;
  sha256: string;
}

export interface FinalRunArtifactDigests {
  snapshot: RunArtifactDigest;
  result: RunArtifactDigest;
}

function artifactDigest(content: string | Buffer): RunArtifactDigest {
  return { byteSize: Buffer.byteLength(content), sha256: createHash("sha256").update(content).digest("hex") };
}

export interface WorkRunSteeringArtifact {
  id: string;
  requestId: string;
  sessionId: string;
  content: string;
  attachments?: WorkAttachment[];
  transportMessageId: string | null;
  acceptedAt: string;
}

export interface CaseIqRunVersion {
  attemptId: string;
  sourceCommit: string | null;
  sourceBranch: string | null;
  sourceDirty: boolean | null;
  launcherSha256: string;
  nativeVersion: string;
}

export interface WorkRunSnapshot {
  schemaVersion: 1;
  runId: string;
  workId: string | null;
  workName: string;
  promptFileName: string | null;
  prompt: string;
  promptHash: string;
  attachments?: WorkAttachment[];
  engine: "CLI" | "SDK" | "CASEIQ";
  providerId?: string | null;
  caseIqVersions?: CaseIqRunVersion[];
  sessionId: string;
  executionPath: string;
  concurrencyMode: string;
  trigger?: string;
  resumedFromRunId?: string | null;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  errorMessage: string | null;
  artifactWarnings?: string[];
  gitBeforeTree: string | null;
  gitAfterTree: string | null;
  sourceAfterCaptured?: boolean;
  experimentVariantId?: string | null;
  skillName?: string | null;
  skillHash?: string | null;
  skillInvocationMode?: "EXPLICIT" | "AUTO" | null;
  agent?: string | null;
  model?: string | null;
  fallbackModel?: string | null;
  contextTier?: string | null;
  reasoningEffort?: string | null;
  permissionMode?: string | null;
  outputFormat?: string | null;
  timeoutSeconds?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  reasoningTokens?: number | null;
  modelsUsed?: string | null;
  sessionEventCursorStart?: number;
  sessionEventCursorEnd?: number;
  taskId?: string | null;
  resourceName?: string | null;
}

export async function assertSafeRunFilePath(
  filePath: string,
  options: { workDirectory?: string | null; executionPath?: string | null; isWorkRun: boolean },
): Promise<string> {
  const resolvedTarget = path.resolve(/* turbopackIgnore: true */ stripWin32DevicePrefix(filePath));
  const candidateRoots = options.isWorkRun
    ? [options.workDirectory, options.executionPath]
        .filter((item): item is string => Boolean(item && item.trim()))
        .map((item) => path.resolve(/* turbopackIgnore: true */ stripWin32DevicePrefix(item)))
    : [
        path.join(/* turbopackIgnore: true */ process.cwd(), "data", "run-artifacts"),
        path.join(/* turbopackIgnore: true */ process.cwd(), "data", "runs"),
        ...(options.executionPath ? [path.resolve(/* turbopackIgnore: true */ stripWin32DevicePrefix(options.executionPath))] : []),
      ];

  const normalize = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const matchedRoot = candidateRoots.find((root) => {
    const rel = path.relative(normalize(root), normalize(resolvedTarget));
    return rel !== "" && !rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel);
  });
  if (!matchedRoot) {
    throw new Error("Run artifact path is outside its owning directory");
  }

  const rootStat = await lstat(/* turbopackIgnore: true */ matchedRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error("Run root directory is redirected");
  }

  const relativeParts = path.relative(matchedRoot, resolvedTarget).split(path.sep).filter(Boolean);
  let cursor = matchedRoot;
  for (const part of relativeParts) {
    cursor = path.join(cursor, part);
    const info = await lstat(/* turbopackIgnore: true */ cursor);
    if (info.isSymbolicLink()) {
      throw new Error("Redirected Run artifact is not permitted");
    }
  }

  const [realRoot, realFile] = await Promise.all([
    realpath(/* turbopackIgnore: true */ matchedRoot),
    realpath(/* turbopackIgnore: true */ resolvedTarget),
  ]);
  const realRel = path.relative(normalize(realRoot), normalize(realFile));
  if (!realRel || realRel.startsWith(`..${path.sep}`) || realRel === ".." || path.isAbsolute(realRel)) {
    throw new Error("Run artifact escaped its owning directory");
  }
  if (options.isWorkRun && isProtectedHostSecretPath(realFile)) {
    throw new Error("Protected host files cannot be read as Run artifacts");
  }
  return realFile;
}

export async function readRunLogTail(
  filePath: string,
  maxBytes = RUN_LOG_TAIL_BYTES
): Promise<string> {
  const file = await open(filePath, "r");
  try {
    const fileInfo = await file.stat();
    const length = Math.min(fileInfo.size, maxBytes);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, fileInfo.size - length);
    if (fileInfo.size <= maxBytes) return buffer.toString("utf8");

    const firstNewline = buffer.indexOf(0x0a);
    const completeTail = firstNewline >= 0 && firstNewline < buffer.length - 1
      ? buffer.subarray(firstNewline + 1).toString("utf8")
      : "";
    return `${RUN_LOG_TRUNCATED_MESSAGE}\n${completeTail}`;
  } finally {
    await file.close();
  }
}

export async function readRunDiffPreview(
  filePath: string,
  maxBytes = RUN_DIFF_PREVIEW_BYTES
): Promise<string> {
  const file = await open(filePath, "r");
  try {
    const fileInfo = await file.stat();
    const length = Math.min(fileInfo.size, maxBytes);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, 0);
    if (fileInfo.size <= maxBytes) return buffer.toString("utf8");

    const lastNewline = buffer.lastIndexOf(0x0a);
    const completePreview = lastNewline >= 0
      ? buffer.subarray(0, lastNewline + 1).toString("utf8")
      : buffer.toString("utf8");
    return `${completePreview}${RUN_DIFF_TRUNCATED_MESSAGE}\n`;
  } finally {
    await file.close();
  }
}

async function writeAtomic(filePath: string, content: string): Promise<void> {
  await ensureSafeWorkboardDirectory(path.dirname(filePath));
  await assertNotSymlinkFile(filePath);
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(temporaryPath, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
  try {
    await rename(temporaryPath, filePath);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function writeRunSnapshot(filePath: string, snapshot: WorkRunSnapshot): Promise<void> {
  await writeAtomic(filePath, `${JSON.stringify(snapshot, null, 2)}\n`);
}

export function getWorkRunArtifactPaths(workDirectory: string, runId: string): RunArtifactPaths {
  return getRunArtifactPaths(path.join(workDirectory, ".workboard", "outputs", runId));
}

export function getAutomationRunArtifactPaths(runId: string): RunArtifactPaths {
  return getRunArtifactPaths(
    path.join(/* turbopackIgnore: true */ process.cwd(), "data", "run-artifacts", runId)
  );
}

function getRunArtifactPaths(outputDirectory: string): RunArtifactPaths {
  return {
    outputDirectory,
    result: path.join(outputDirectory, "result.md"),
    transcript: path.join(outputDirectory, "transcript.jsonl"),
    diff: path.join(outputDirectory, "diff.patch"),
    snapshot: path.join(outputDirectory, "run.json"),
    stdout: path.join(outputDirectory, "stdout.log"),
    stderr: path.join(outputDirectory, "stderr.log"),
    steering: path.join(outputDirectory, "steering.jsonl"),
  };
}

export async function appendWorkRunSteeringArtifact(
  paths: RunArtifactPaths,
  message: WorkRunSteeringArtifact
): Promise<void> {
  const previous = steeringArtifactQueues.get(paths.steering) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    await ensureSafeWorkboardDirectory(paths.outputDirectory);
    await assertNotSymlinkFile(paths.steering);
    const existing = await readFile(paths.steering, "utf8").catch(() => "");
    if (existing.split(/\r?\n/).some((line) => {
      if (!line) return false;
      try {
        return (JSON.parse(line) as { id?: unknown }).id === message.id;
      } catch {
        return false;
      }
    })) return;
    await appendFile(paths.steering, `${JSON.stringify(message)}\n`, { encoding: "utf8", mode: 0o600 });
  });
  steeringArtifactQueues.set(paths.steering, operation);
  try {
    await operation;
  } finally {
    if (steeringArtifactQueues.get(paths.steering) === operation) {
      steeringArtifactQueues.delete(paths.steering);
    }
  }
}

export async function prepareWorkRunArtifacts(
  workDirectory: string,
  runId: string,
  snapshot: WorkRunSnapshot
): Promise<RunArtifactPaths> {
  const paths = getWorkRunArtifactPaths(workDirectory, runId);
  await prepareRunArtifacts(paths, snapshot);
  return paths;
}

export async function prepareRunArtifacts(
  paths: RunArtifactPaths,
  snapshot: WorkRunSnapshot
): Promise<void> {
  await ensureSafeWorkboardDirectory(paths.outputDirectory);
  await Promise.all([
    assertNotSymlinkFile(paths.stdout),
    assertNotSymlinkFile(paths.stderr),
    assertNotSymlinkFile(paths.transcript),
    assertNotSymlinkFile(paths.diff),
    assertNotSymlinkFile(paths.snapshot),
  ]);
  await Promise.all([
    writeFile(paths.stdout, "", { encoding: "utf8", mode: 0o600 }),
    writeFile(paths.stderr, "", { encoding: "utf8", mode: 0o600 }),
    writeFile(paths.transcript, "", { encoding: "utf8", mode: 0o600 }),
    writeFile(paths.diff, "", { encoding: "utf8", mode: 0o600 }),
    writeRunSnapshot(paths.snapshot, snapshot),
  ]);
}

export async function finalizeWorkRunArtifacts(options: {
  paths: RunArtifactPaths;
  snapshot: WorkRunSnapshot;
  finalOutput: string | null;
  diff: string;
  seal?: (digests: FinalRunArtifactDigests) => Promise<void>;
}): Promise<void> {
  const { paths } = options;
  const snapshot: WorkRunSnapshot = options.snapshot.errorMessage
    ? { ...options.snapshot, errorMessage: redactSensitiveToolOutput(options.snapshot.errorMessage) }
    : options.snapshot;
  const scrubbedFinalOutput = options.finalOutput ? redactSensitiveToolOutput(options.finalOutput) : null;
  const result = scrubbedFinalOutput?.trim()
    ? `${scrubbedFinalOutput.trim()}\n`
    : snapshot.status === "UNKNOWN"
      ? `# Terminal state unknown\n\n${snapshot.errorMessage ?? "The Terminal state could not be confirmed."}\n`
    : snapshot.errorMessage
      ? `# Run failed\n\n${snapshot.errorMessage}\n`
      : `# Run finished\n\nNo final assistant response was captured.\n`;

  const diffWrite = writeAtomic(paths.diff, options.diff);
  const transcriptWrite = (async () => {
    await ensureSafeWorkboardDirectory(paths.outputDirectory);
    await assertNotSymlinkFile(paths.stdout);
    await assertNotSymlinkFile(paths.transcript);
    await copyFile(paths.stdout, paths.transcript);
  })();
  if (options.seal) {
    const [diff, transcript] = await Promise.allSettled([diffWrite, transcriptWrite]);
    const warnings = [...(snapshot.artifactWarnings ?? [])];
    for (const [write, message] of [
      [diff, "Workspace diff could not be saved."],
      [transcript, "Transcript could not be saved; see stdout.log for the original output."],
    ] as const) {
      if (write.status === "rejected") {
        warnings.push(message);
        console.warn("[Work Board] " + message, snapshot.runId, write.reason instanceof Error ? write.reason.name : write.reason);
      }
    }
    const terminalSnapshot = warnings.length ? { ...snapshot, artifactWarnings: warnings } : snapshot;
    const snapshotContent = `${JSON.stringify(terminalSnapshot, null, 2)}\n`;
    await options.seal({ snapshot: artifactDigest(snapshotContent), result: artifactDigest(result) });
    await writeAtomic(paths.result, result);
    // The verified terminal snapshot is the commit point for the required artifacts.
    await writeAtomic(paths.snapshot, snapshotContent);
    return;
  }
  await Promise.all([
    writeAtomic(paths.result, result),
    diffWrite,
    transcriptWrite.catch(() => writeAtomic(paths.transcript, "")),
    writeRunSnapshot(paths.snapshot, snapshot),
  ]);
}

export async function readVerifiedRunArtifact(filePath: string, expected: RunArtifactDigest): Promise<string> {
  const entry = await lstat(/* turbopackIgnore: true */ filePath);
  if (!entry.isFile() || entry.size !== expected.byteSize) throw new Error("Run artifact size does not match its completion receipt.");
  const file = await open(/* turbopackIgnore: true */ filePath, "r");
  try {
    const buffer = Buffer.alloc(expected.byteSize);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== buffer.length || (await file.stat()).size !== expected.byteSize || artifactDigest(buffer).sha256 !== expected.sha256) {
      throw new Error("Run artifact checksum does not match its completion receipt.");
    }
    return buffer.toString("utf8");
  } finally { await file.close(); }
}

export async function checkpointRunHistory(options: {
  paths: RunArtifactPaths;
  snapshot: WorkRunSnapshot;
  events: unknown[];
  output: string | null;
}): Promise<void> {
  const history = options.events.map((event) => serializeRedactedSessionEvent(event)).join("\n");
  const content = history ? `${history}\n` : "";
  await writeAtomic(options.paths.stdout, content);
  await writeAtomic(options.paths.transcript, content);
  const scrubbedOutput = options.output ? redactSensitiveToolOutput(options.output) : null;
  await writeAtomic(options.paths.result, scrubbedOutput ? `${scrubbedOutput.trim()}\n` : "");
  await writeAtomic(options.paths.snapshot, `${JSON.stringify(options.snapshot, null, 2)}\n`);
}

export async function describeRunArtifact(filePath: string): Promise<{
  path: string;
  byteSize: number;
  sha256: string;
}> {
  const [content, fileInfo] = await Promise.all([readFile(filePath), stat(filePath)]);
  return {
    path: filePath,
    byteSize: fileInfo.size,
    sha256: createHash("sha256").update(content).digest("hex"),
  };
}

export async function readWorkRunSnapshot(snapshotPath: string): Promise<WorkRunSnapshot> {
  return JSON.parse(await readFile(snapshotPath, "utf8")) as WorkRunSnapshot;
}

export async function serializeRunFinalization<T>(
  runId: string,
  action: () => Promise<T>
): Promise<T> {
  const previous = runFinalizationQueues.get(runId) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(action);
  runFinalizationQueues.set(runId, operation);
  try {
    return await operation;
  } finally {
    if (runFinalizationQueues.get(runId) === operation) runFinalizationQueues.delete(runId);
  }
}