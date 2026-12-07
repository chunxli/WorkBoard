import * as childProcess from "node:child_process";
import { CopilotClient, RuntimeConnection } from "@github/copilot-sdk";
import { resolveCopilotCliExecutable } from "@/lib/copilot-cli-executable";
import { stopCopilotProcess } from "@/lib/copilot-process";
import { buildCopilotEnvironment } from "@/lib/copilot-runner";
import { buildModelCatalog, type AccountModel, type CopilotModelCatalog } from "@/lib/copilot-model-catalog";

type CopilotModelsGlobalState = {
  supportedModels: string[] | null;
  cached: { catalog: CopilotModelCatalog; expiresAt: number } | null;
  pending: Promise<CopilotModelCatalog> | null;
  stdioRpcPreferredExecutable: string | null;
};

const globalForCopilotModels = globalThis as unknown as {
  workboardCopilotModelsState?: CopilotModelsGlobalState;
};

const moduleLocalTestState: CopilotModelsGlobalState = {
  supportedModels: null,
  cached: null,
  pending: null,
  stdioRpcPreferredExecutable: null,
};

function getModelsState(): CopilotModelsGlobalState {
  if (process.env.NODE_ENV === "test") {
    return moduleLocalTestState;
  }
  if (!globalForCopilotModels.workboardCopilotModelsState) {
    globalForCopilotModels.workboardCopilotModelsState = {
      supportedModels: null,
      cached: null,
      pending: null,
      stdioRpcPreferredExecutable: null,
    };
  }
  return globalForCopilotModels.workboardCopilotModelsState;
}

const MAX_STDIO_RPC_BUFFER_BYTES = 4 * 1024 * 1024;

async function readSupportedModels(): Promise<string[]> {
  const state = getModelsState();
  if (state.supportedModels) return state.supportedModels;
  const output = await new Promise<string>((resolve, reject) => {
    childProcess.execFile(resolveCopilotCliExecutable(), ["help", "config"], {
      windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 1024 * 1024,
      env: buildCopilotEnvironment(),
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
  const section = output.split(/`model`:/)[1]?.split(/`\w+`:/)[0] ?? "";
  const models = [...new Set([...section.matchAll(/"([^"]+)"/g)].map((match) => match[1]))];
  if (models.length === 0) throw new Error("The native CLI returned no supported model IDs.");
  state.supportedModels = models;
  return models;
}

function readAccountModelsViaStdioRpc(): Promise<AccountModel[]> {
  if (typeof childProcess.spawn !== "function") {
    return Promise.reject(new Error("Stdio RPC model lookup is unavailable."));
  }
  return new Promise<AccountModel[]>((resolve, reject) => {
    const child = childProcess.spawn(
      resolveCopilotCliExecutable(),
      ["--headless", "--stdio", "--no-auto-update", "--log-level", "error"],
      {
        cwd: process.cwd(),
        env: buildCopilotEnvironment(),
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    let settled = false;
    let buffer = Buffer.alloc(0);
    const finish = (err: Error | null, models?: AccountModel[]) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* ignore */ }
      void stopCopilotProcess(child).catch(() => {
        try { child.kill(); } catch { /* ignore */ }
      });
      if (err) reject(err);
      else resolve(models ?? []);
    };
    const timer = setTimeout(() => finish(new Error("Account model RPC verification timed out.")), 15_000);

    child.once("error", (error) => finish(error instanceof Error ? error : new Error(String(error))));
    child.stdin.on("error", (error) => finish(error instanceof Error ? error : new Error(String(error))));
    child.once("close", () => finish(new Error("Copilot CLI exited before returning account models.")));
    child.stdout.on("data", (chunk: Buffer) => {
      if (buffer.length + chunk.length > MAX_STDIO_RPC_BUFFER_BYTES) {
        finish(new Error("Copilot CLI model RPC output exceeded size limit."));
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const headerEnd = buffer.indexOf("\r\n\r\n");
        if (headerEnd < 0) break;
        const header = buffer.subarray(0, headerEnd).toString("ascii");
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          finish(new Error("Invalid JSON-RPC header from Copilot CLI."));
          return;
        }
        const length = Number(match[1]);
        if (length > MAX_STDIO_RPC_BUFFER_BYTES) {
          finish(new Error("Copilot CLI model RPC response exceeded size limit."));
          return;
        }
        if (buffer.length < headerEnd + 4 + length) break;
        const body = buffer.subarray(headerEnd + 4, headerEnd + 4 + length).toString("utf8");
        buffer = buffer.subarray(headerEnd + 4 + length);
        try {
          const parsed = JSON.parse(body) as {
            id?: unknown;
            error?: { message?: string };
            result?: { models?: AccountModel[] } | AccountModel[];
          };
          if (parsed.id !== 1) continue;
          if (parsed.error) {
            finish(new Error(parsed.error.message ?? "models.list RPC failed."));
            return;
          }
          const rawModels = Array.isArray(parsed.result)
            ? parsed.result
            : Array.isArray(parsed.result?.models)
              ? parsed.result.models
              : [];
          if (rawModels.filter((model) => model.id !== "auto").length === 0) {
            finish(new Error("The account returned no verifiable model catalog."));
            return;
          }
          finish(null, rawModels);
          return;
        } catch (parseErr) {
          finish(parseErr instanceof Error ? parseErr : new Error("Invalid JSON-RPC payload from Copilot CLI."));
          return;
        }
      }
    });

    const payload = Buffer.from(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "models.list", params: {} }),
      "utf8",
    );
    try {
      child.stdin.write(`Content-Length: ${payload.length}\r\n\r\n`);
      child.stdin.write(payload);
    } catch (writeErr) {
      finish(writeErr instanceof Error ? writeErr : new Error(String(writeErr)));
    }
  });
}

async function readAccountModels(): Promise<AccountModel[]> {
  const state = getModelsState();
  const executable = resolveCopilotCliExecutable();
  if (
    state.stdioRpcPreferredExecutable === executable &&
    typeof childProcess.spawn === "function"
  ) {
    return readAccountModelsViaStdioRpc();
  }
  const client = new CopilotClient({
    mode: "copilot-cli",
    connection: RuntimeConnection.forStdio({ path: executable }),
    env: buildCopilotEnvironment(), workingDirectory: process.cwd(), logLevel: "error",
  });
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let protocolMismatch = false;
  try {
    const models = await Promise.race([
      (async () => { await client.start(); return client.listModels(); })(),
      new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error("Account model verification timed out.")), 20000);
      }),
    ]);
    if (models.filter((model) => model.id !== "auto").length === 0) {
      throw new Error("The account returned no verifiable model catalog.");
    }
    return models as AccountModel[];
  } catch (error) {
    if (error instanceof Error && /protocol version mismatch/i.test(error.message)) {
      protocolMismatch = true;
      state.stdioRpcPreferredExecutable = executable;
    } else {
      throw error;
    }
  } finally {
    clearTimeout(deadline);
    let cleanupDeadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const errors = await Promise.race([
        client.stop(),
        new Promise<never>((_, reject) => {
          cleanupDeadline = setTimeout(() => reject(new Error("Model metadata shutdown timed out.")), 5000);
        }),
      ]);
      if (errors.length) throw new AggregateError(errors, "The model metadata runtime could not be stopped.");
    } catch (error) {
      try { await client.forceStop(); }
      catch (forcedError) { throw new AggregateError([error, forcedError], "Model metadata cleanup failed."); }
      if (!protocolMismatch) throw error;
    } finally { clearTimeout(cleanupDeadline); }
  }
  return readAccountModelsViaStdioRpc();
}

async function loadModelCatalog(): Promise<CopilotModelCatalog> {
  const state = getModelsState();
  const [supported, account] = await Promise.allSettled([readSupportedModels(), readAccountModels()]);
  if (supported.status === "rejected") console.error("[Work Board] CLI model support lookup failed.");
  if (account.status === "rejected") console.error("[Work Board] Account model availability verification failed.");
  const ids = [...new Set([
    ...(supported.status === "fulfilled" ? supported.value : []),
    ...(state.cached?.catalog.modelOptions.map((model) => model.id) ?? []),
  ])];
  const catalog = buildModelCatalog(ids, account.status === "fulfilled" ? account.value : null);
  if (!catalog.verified) catalog.error = "Could not verify account model availability. Existing choices are unverified; retry before relying on them.";
  if (supported.status === "rejected") catalog.warning = "The CLI support list could not be read; only account or previously known models are shown.";
  return catalog;
}

export async function getCopilotModelCatalog(refresh = false): Promise<CopilotModelCatalog> {
  const state = getModelsState();
  if (!refresh && state.cached && state.cached.expiresAt > Date.now()) return state.cached.catalog;
  if (state.pending) return state.pending;
  state.pending = loadModelCatalog().then((catalog) => {
    if (catalog.verified) state.cached = { catalog, expiresAt: Date.now() + 60000 };
    else if (state.cached) state.cached.expiresAt = 0;
    return catalog;
  }).finally(() => { state.pending = null; });
  return state.pending;
}

export function getCachedCopilotModelCatalog(): CopilotModelCatalog | null {
  const state = getModelsState();
  return state.cached && state.cached.catalog.verified && state.cached.expiresAt > Date.now()
    ? state.cached.catalog
    : null;
}

export async function getSupportedModels(): Promise<string[]> {
  return (await getCopilotModelCatalog()).models;
}
