import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ insights: vi.fn() }));
vi.mock("@/lib/copilot-session-insights", async (original) => ({
  ...await original<typeof import("./copilot-session-insights")>(),
  readCopilotSessionInsights: mocks.insights,
}));
import {
  cancelRun,
  getRunLogPath,
  isModelUnavailableError,
  isNativeCopilotRunActive,
  isUnsupportedContextTierError,
  isUnsupportedReasoningEffortError,
  startCopilotRun,
} from "./copilot-runner";
import * as processControl from "./copilot-process";

let root: string;
let script: string;
let runIds: string[];
let siblings: ChildProcess[];
beforeEach(async () => {
  mocks.insights.mockResolvedValue(null);
  runIds = [];
  siblings = [];
  root = await mkdtemp(path.join(tmpdir(), "workboard-native-runner-"));
  script = path.join(root, "fake-cli.mjs");
  await writeFile(script, `
import { appendFileSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
const [scenario, record, ...args] = process.argv.slice(2);
const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');
const save = extra => appendFileSync(record, JSON.stringify({ args, cwd: process.cwd(), sdkEntra: process.env.WORKBOARD_COPILOT_ENTRA_CLIENT_ID ?? null,
  entraOneAuth: process.env.COPILOT_ENTRA_ONEAUTH ?? null,
  instructions: process.env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS ?? null, ...extra }) + '\\n');
if (scenario === 'hang') {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  save({ childPid: child.pid });
  setInterval(() => {}, 1000);
} else if (scenario === 'hang-after-answer') {
  save({});
  process.stdout.write('Final text answer before exit deadlock\\n');
  process.stderr.write('Resume     copilot --resume=' + args[args.indexOf('--session-id') + 1] + '\\n');
  setInterval(() => {}, 1000);
} else if (scenario === 'hang-after-json-shutdown') {
  save({});
  emit({ type: 'assistant.message', data: { content: 'Final JSON answer before shutdown hang' } });
  emit({ type: 'session.shutdown', timestamp: new Date().toISOString(), data: {} });
  setInterval(() => {}, 1000);
} else {
  save(args.includes('-p') ? {} : { stdinPrompt: readFileSync(0, 'utf8') });
  if (scenario === 'stdin') {
    process.stdin.resume();
    process.stdin.on('end', () => emit({ type: 'assistant.message', data: { content: 'Synthetic stdin closed' } }));
  } else if (scenario === 'fallback' && args[args.indexOf('--model') + 1] === 'unavailable') {
    process.stderr.write('Error: Model "unavailable" from --model flag is not available.\\n');
    process.exitCode = 1;
  } else if (scenario === 'effort-stepdown' && args[args.indexOf('--effort') + 1] === 'max') {
    process.stderr.write('Error: Reasoning effort "max" is not supported for model "gemini-4-carbon".\\n');
    process.exitCode = 1;
  } else if (scenario === 'continue' && !args.some(arg => arg.startsWith('--resume='))) {
    emit({ type: 'tool.execution_start', data: { toolCallId: 'unfinished', toolName: 'synthetic' } });
  } else if (scenario === 'unicode') {
    const bytes = Buffer.from(JSON.stringify({ type: 'assistant.message', data: { content: 'Synthetic \\u4e2d\\u6587' } }) + '\\n');
    const split = bytes.indexOf(Buffer.from('\\u4e2d')) + 1;
    process.stdout.write(bytes.subarray(0, split));
    setTimeout(() => process.stdout.write(bytes.subarray(split)), 10);
  } else {
    if (scenario === 'auth-error') {
      emit({ type: 'tool.execution_start', data: { toolCallId: 'auth', toolName: 'protected-search' } });
      emit({ type: 'tool.execution_complete', data: { toolCallId: 'auth', success: false, error: { message: 'MCP requires authentication' } } });
    }
    emit({ type: 'assistant.message', data: { content: scenario === 'long' ? 'x'.repeat(20000) : 'Synthetic final response' } });
  }
}
`);
});
afterEach(async () => {
  for (const id of runIds) {
    await cancelRun(id);
    await rm(getRunLogPath(id), { force: true });
  }
  for (const child of siblings) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  await rm(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function options(scenario = "success") {
  const runId = randomUUID();
  runIds.push(runId);
  return {
    runId, repoPath: root, sessionId: randomUUID(), prompt: "Synthetic task",
    outputFormat: "json" as const, timeoutSeconds: 10, trackProcessStats: false,
    executable: process.execPath, executableArgs: [script, scenario, path.join(root, `${runId}.jsonl`)],
  };
}
async function records(runId: string): Promise<{ args: string[]; cwd: string; sdkEntra: string | null; entraOneAuth: string | null; instructions: string | null; childPid?: number; stdinPrompt?: string }[]> {
  return (await readFile(path.join(root, `${runId}.jsonl`), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
}

describe("native CLI process execution without SDK", () => {
  it("runs a paired CLI in its own folder and adds the common input without changing the user Prompt", async () => {
    const cwd = path.join(root, "copilot-cli");
    const instructions = path.join(root, "paired-instructions");
    await mkdir(cwd);
    vi.stubEnv("COPILOT_CUSTOM_INSTRUCTIONS_DIRS", path.join(root, "existing-instructions"));
    const input = options();
    expect(await startCopilotRun({ ...input, repoPath: cwd, pairedWorkspace: {
      inputDirectory: root, instructionDirectory: instructions,
    } })).toMatchObject({ exitCode: 0 });
    const [invocation] = await records(input.runId);
    expect(invocation.cwd).toBe(cwd);
    expect(invocation.args).toEqual(expect.arrayContaining(["--add-dir", root, "-p", input.prompt, "--session-id", input.sessionId]));
    expect(invocation.instructions?.split(path.delimiter)).toEqual([path.join(root, "existing-instructions"), instructions]);
  });

  it("uses native prompt/session/attachment flags and ignores SDK-only Entra configuration", async () => {
    vi.stubEnv("WORKBOARD_COPILOT_ENTRA_CLIENT_ID", "invalid-sdk-host-config");
    const input = options();
    const attachment = path.join(root, "evidence \u56fe.png");
    const result = await startCopilotRun({ ...input, prompt: "", attachmentPaths: [attachment] });
    expect(result).toMatchObject({ exitCode: 0, incomplete: false, cancelled: false });
    const [record] = await records(input.runId);
    expect(record.args).toEqual(expect.arrayContaining(["-p", "Please review the attached files.", "--session-id", input.sessionId, "--attachment", attachment, "--stream", "on", "--allow-all-tools"]));
    expect(record.args).not.toContain("--headless");
    expect(record.args).not.toContain("--stdio");
    expect(record.args).not.toContain("--allow-all");
    expect(record.args).toContain("GH_TOKEN,GITHUB_TOKEN,COPILOT_GITHUB_TOKEN");
    expect(record.sdkEntra).toBeNull();
    expect(record.cwd).toBe(root);
    expect(result.command).not.toContain("Please review the attached files.");
  });

  it("resumes the same native session with only the new follow-up prompt", async () => {
    const input = options();
    expect((await startCopilotRun({ ...input, resumeSession: true, prompt: "New follow-up", permissionMode: "full" })).exitCode).toBe(0);
    const [record] = await records(input.runId);
    expect(record.args).toContain(`--resume=${input.sessionId}`);
    expect(record.args).not.toContain("--session-id");
    expect(record.args).toContain("New follow-up");
    expect(record.args).toContain("--allow-all");
  });

  it.skipIf(process.platform !== "win32")("sends a long Follow Up verbatim from a text file on each model attempt", async () => {
    vi.stubEnv("TEMP", root);
    const input = options("fallback");
    const attachment = path.join(root, "reference.txt");
    await writeFile(attachment, "Synthetic attachment");
    const prompt = "Synthetic \u4e2d\u6587 \u{1f4dd} with \"quotes\" and a \\path\r\n".repeat(1500);
    const result = await startCopilotRun({
      ...input, prompt, resumeSession: true, model: "unavailable", fallbackModel: "available", attachmentPaths: [attachment],
    });
    expect(result).toMatchObject({ exitCode: 0, incomplete: false, model: "available" });
    const attempts = await records(input.runId);
    expect(attempts).toHaveLength(2);
    for (const attempt of attempts) {
      expect(attempt.stdinPrompt === prompt).toBe(true);
      expect(attempt.args).not.toContain("-p");
      expect(attempt.args).toContain(`--resume=${input.sessionId}`);
      expect(attempt.args).toContain(attachment);
    }
    expect(result.command).not.toContain("Synthetic");
    expect((await readdir(root)).some((entry) => entry.startsWith("workboard-cli-prompt-"))).toBe(false);
  });

  it.skipIf(process.platform !== "win32")("keeps a fitting Windows command inline, including when quoting pushes the next prompt over the limit", async () => {
    vi.stubEnv("COPILOT_HOME", root);
    vi.stubEnv("SUPPORTIQ_MCP_URL", undefined);
    const baseline = options();
    expect(await startCopilotRun({ ...baseline, prompt: "x" })).toMatchObject({ exitCode: 0 });
    const [record] = await records(baseline.runId);
    const tokens = [process.execPath, ...baseline.executableArgs, ...record.args];
    const simpleCommandLength = tokens.reduce((length, arg) => length + arg.length + (/[ \t]/.test(arg) ? 2 : 0), tokens.length);
    const fitting = "x".repeat(32_767 - simpleCommandLength + 1);
    const inline = options();
    expect(await startCopilotRun({ ...inline, prompt: fitting })).toMatchObject({ exitCode: 0 });
    const [inlineLaunch] = await records(inline.runId);
    expect(inlineLaunch.args[inlineLaunch.args.indexOf("-p") + 1]?.length).toBe(fitting.length);

    const quoted = `${fitting.slice(0, -2)}\\"`;
    const redirected = options();
    expect(await startCopilotRun({ ...redirected, prompt: quoted })).toMatchObject({ exitCode: 0 });
    const [redirectedLaunch] = await records(redirected.runId);
    expect(redirectedLaunch.args).not.toContain("-p");
    expect(redirectedLaunch.stdinPrompt === quoted).toBe(true);
  });

  it.skipIf(process.platform !== "win32")("reports an explicit prelaunch failure if arguments other than the Prompt still exceed the Windows limit", async () => {
    const input = options();
    const onSpawn = vi.fn();
    await expect(startCopilotRun({ ...input, attachmentPaths: ["x".repeat(33_000)], onSpawn }))
      .rejects.toThrow("Windows command line is too long even without the Prompt");
    expect(onSpawn).not.toHaveBeenCalled();
    expect(isNativeCopilotRunActive(input.runId)).toBe(false);
  });

  it("closes unused stdin rather than leaving a non-interactive process waiting for input", async () => {
    expect(await startCopilotRun(options("stdin"))).toMatchObject({ exitCode: 0, timedOut: false, incomplete: false });
  });

  it("retains attachments on model fallback but not on automatic continuation", async () => {
    const fallback = options("fallback");
    const attachment = path.join(root, "input.txt");
    expect((await startCopilotRun({ ...fallback, attachmentPaths: [attachment], model: "unavailable", fallbackModel: "available" })).exitCode).toBe(0);
    const attempts = await records(fallback.runId);
    expect(attempts).toHaveLength(2);
    expect(attempts.every((record) => record.args.includes(attachment))).toBe(true);
    const continuation = options("continue");
    expect(await startCopilotRun({ ...continuation, attachmentPaths: [attachment], maxIncompleteContinuations: 1 }))
      .toMatchObject({ exitCode: 0, incomplete: false, continuationCount: 1 });
    const continued = await records(continuation.runId);
    expect(continued).toHaveLength(2);
    expect(continued[1].args).toContain(`--resume=${continuation.sessionId}`);
    expect(continued[1].args).not.toContain("--attachment");
    expect(continued[1].args).not.toContain(continuation.prompt);
  });

  it("preserves UTF-8 output split across process chunks", async () => {
    const input = options("unicode");
    const result = await startCopilotRun(input);
    expect(result.exitCode).toBe(0);
    expect(await readFile(result.logPath, "utf8")).toContain("Synthetic \u4e2d\u6587");
    expect(await readFile(result.logPath, "utf8")).not.toContain("\uFFFD");
  });

  it("retains native MCP errors even when the CLI process exits successfully", async () => {
    const input = options("auth-error");
    const result = await startCopilotRun(input);
    expect(result.exitCode).toBe(0);
    const log = await readFile(result.logPath, "utf8");
    expect(log).toContain('"success":false');
    expect(log).toContain("MCP requires authentication");
  });

  it("preserves a full current-turn text result beyond the rolling diagnostic tail", async () => {
    const text = "x".repeat(20000);
    mocks.insights.mockResolvedValue({
      eventCount: 1, completion: {
        taskComplete: true, rootFinalOutput: text, openSubagents: [], openTools: [],
        cancelledSubagents: [], failedSubagents: [], aborted: false,
      },
    });
    const result = await startCopilotRun({ ...options("long"), outputFormat: "text" });
    expect(result).toMatchObject({ exitCode: 0, incomplete: false, finalOutput: text });
  });

  it.skipIf(process.platform !== "win32")("overrides HTTP SupportIQ MCP with the local WAM TSE bridge without disabling OneAuth", async () => {
    const withoutSiqHome = path.join(root, "home-without-siq");
    const withHttpSiqHome = path.join(root, "home-with-http-siq");
    await mkdir(withoutSiqHome, { recursive: true });
    await mkdir(withHttpSiqHome, { recursive: true });
    await writeFile(
      path.join(withoutSiqHome, "mcp-config.json"),
      JSON.stringify({ mcpServers: { workiq: { type: "http", url: "https://workiq.svc.cloud.microsoft/mcp" } } }),
      "utf8",
    );
    await writeFile(
      path.join(withHttpSiqHome, "mcp-config.json"),
      JSON.stringify({ mcpServers: { SupportIQ: { type: "http", url: "https://supportiq.example.test/v2/supportiq/mcp" } } }),
      "utf8",
    );

    vi.stubEnv("COPILOT_ENTRA_ONEAUTH", undefined);
    vi.stubEnv("SUPPORTIQ_ALLOWED_HOSTS", "supportiq.example.test");
    vi.stubEnv("SUPPORTIQ_MCP_URL", undefined);
    vi.stubEnv("COPILOT_HOME", withoutSiqHome);
    const plainInput = options();
    expect((await startCopilotRun(plainInput)).exitCode).toBe(0);
    const [plainRecord] = await records(plainInput.runId);
    expect(plainRecord.entraOneAuth).toBeNull();
    expect(plainRecord.args).not.toContain("--additional-mcp-config");

    vi.stubEnv("COPILOT_HOME", withHttpSiqHome);
    const siqInput = options();
    expect((await startCopilotRun(siqInput)).exitCode).toBe(0);
    const [siqRecord] = await records(siqInput.runId);
    expect(siqRecord.entraOneAuth).toBeNull();
    expect(siqRecord.args).toContain("--additional-mcp-config");
  });

  it("automatically steps down unsupported reasoning effort (max -> high) and retries cleanly", async () => {
    const input = {
      ...options("effort-stepdown"),
      model: "gemini-4-carbon",
      reasoningEffort: "max",
    };
    const result = await startCopilotRun(input);
    expect(result.exitCode).toBe(0);
    const runs = await records(input.runId);
    expect(runs).toHaveLength(2);
    expect(runs[0].args).toEqual(expect.arrayContaining(["--effort", "max"]));
    expect(runs[1].args).toEqual(expect.arrayContaining(["--effort", "high"]));
    const log = await readFile(result.logPath, "utf8");
    expect(log).toContain("Synthetic final response");
    expect(log).toContain('Reasoning effort "max" is not supported by "gemini-4-carbon"; retrying with "high".');

    // Also match real Copilot SDK JSON-RPC error strings without CLI "Error:" prefix
    expect(isModelUnavailableError('Request session.create failed with message: Model "nonexistent-model" is not available.')).toBe(true);
    expect(isUnsupportedReasoningEffortError('Request session.create failed with message: session construction failed: Reasoning effort is not supported when using the "auto" model.')).toBe(true);
    expect(isUnsupportedContextTierError('Request session.create failed with message: Context tier "long_context" is not supported for model "gpt-5.3-codex".')).toBe(true);
  });

  it.each(["cancel", "timeout"] as const)("terminates only the owned CLI process tree on %s", async (kind) => {
    const sibling = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    siblings.push(sibling);
    const input = options("hang");
    const execution = startCopilotRun({ ...input, timeoutSeconds: kind === "timeout" ? 1 : 15 });
    let childPid: number | undefined;
    await vi.waitFor(async () => {
      childPid = (await records(input.runId))[0].childPid;
      expect(childPid).toBeTypeOf("number");
    });
    expect(isNativeCopilotRunActive(input.runId)).toBe(true);
    if (kind === "cancel") {
      const stop = vi.spyOn(processControl, "stopCopilotProcess");
      expect(await Promise.all([cancelRun(input.runId), cancelRun(input.runId)])).toEqual([true, true]);
      expect(stop).toHaveBeenCalledOnce();
    }
    expect(await execution).toMatchObject({ timedOut: kind === "timeout", cancelled: kind === "cancel" });
    expect(isNativeCopilotRunActive(input.runId)).toBe(false);
    await vi.waitFor(() => expect(() => process.kill(childPid!, 0)).toThrow());
    expect(() => process.kill(sibling.pid!, 0)).not.toThrow();
  }, 20000);

  it.skipIf(process.platform !== "win32")("reaps a Windows process deadlocked during exit teardown while preserving its recorded exit code", async () => {
    const probe = vi
      .spyOn(processControl, "inspectWindowsProcessExitHang")
      .mockResolvedValue({ stuckInExitTeardown: true, exitCode: 0, exited: false });
    const stop = vi.spyOn(processControl, "stopCopilotProcess");
    mocks.insights.mockResolvedValue({
      eventCount: 2,
      completion: {
        taskComplete: false,
        sessionIdle: false,
        rootFinalOutput: "Final text answer before exit deadlock",
        openSubagents: [],
        openTools: [],
        cancelledSubagents: [],
        failedSubagents: [],
        aborted: false,
      },
      usage: null,
    });
    const input = options("hang-after-answer");
    const result = await startCopilotRun({
      ...input,
      outputFormat: "text",
      timeoutSeconds: 15,
      exitHangCheck: {
        pollIntervalMs: 50,
        idleBeforeProbeMs: 50,
        shutdownBannerDelayMs: 50,
        postShutdownGraceMs: 60_000,
        windowsProbeIntervalMs: 50,
        confirmDelayMs: 0,
      },
    });
    expect(probe).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledWith(expect.anything(), { exitCode: 0 });
    expect(result).toMatchObject({
      exitCode: 0,
      timedOut: false,
      cancelled: false,
      incomplete: false,
      finalOutput: "Final text answer before exit deadlock",
    });
  }, 20000);

  it("reaps a CLI process that remains alive after emitting session.shutdown", async () => {
    vi.spyOn(processControl, "inspectWindowsProcessExitHang")
      .mockResolvedValue({ stuckInExitTeardown: false, exitCode: null, exited: false });
    const stop = vi.spyOn(processControl, "stopCopilotProcess");
    const input = options("hang-after-json-shutdown");
    const result = await startCopilotRun({
      ...input,
      outputFormat: "json",
      timeoutSeconds: 15,
      exitHangCheck: {
        pollIntervalMs: 50,
        idleBeforeProbeMs: 80,
        shutdownBannerDelayMs: 50,
        postShutdownGraceMs: 100,
        windowsProbeIntervalMs: 50,
        confirmDelayMs: 0,
      },
    });
    expect(stop).toHaveBeenCalledWith(expect.anything(), { exitCode: 0 });
    expect(result).toMatchObject({
      exitCode: 0,
      timedOut: false,
      cancelled: false,
      incomplete: false,
    });
  }, 20000);

  it.skipIf(process.platform !== "win32")("inspects live and exited Windows process handles accurately", async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
    siblings.push(child);
    expect(child.pid).toBeTypeOf("number");
    const active = await processControl.inspectWindowsProcessExitHang(child.pid!, 0);
    expect(active).toEqual({ stuckInExitTeardown: false, exitCode: null, exited: false });
    await processControl.stopCopilotProcess(child, { exitCode: 0 });
    const exited = await processControl.inspectWindowsProcessExitHang(child.pid!, 0);
    expect(exited).toEqual({ stuckInExitTeardown: false, exitCode: null, exited: true });
  }, 20000);
});
