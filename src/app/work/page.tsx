import os from "node:os";
import path from "node:path";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getSessionUserId } from "@/lib/session";
import WorkBoard from "@/components/WorkBoard";
import LegacyMigrationPanel from "@/components/LegacyMigrationPanel";
import { canonicalizeWorkPath } from "@/lib/work-files";
import { getUserExecutionDefaults } from "@/lib/user-execution-defaults";
import { localTerminalAvailable } from "@/lib/local-terminal-policy";
import { getRunStatusSnapshot } from "@/lib/run-status";
import { pendingRunTitle } from "@/lib/work-run-status";
import { isTerminalResumeReady } from "@/lib/terminal-resume";
import { isTerminalRunTrigger } from "@/lib/terminal-run";
import { reconcileMissingWorkDirectories } from "@/lib/work-directory-reconciler";

export default async function WorkBoardPage() {
  const userId = await getSessionUserId();
  if (!userId) redirect("/api/auth/signin");

  await reconcileMissingWorkDirectories(userId);
  const [works, resources, savedShortcuts, legacyTaskCount, executionDefaults] = await Promise.all([
    prisma.work.findMany({
      where: { userId },
      orderBy: [{ position: "asc" }, { updatedAt: "desc" }],
      include: {
        sessionPair: { select: { workId: true } },
        sessionSlots: {
          orderBy: { position: "asc" },
          select: { engine: true, model: true },
        },
        _count: { select: { tasks: true } },
        runs: {
          where: { experimentVariantId: null },
          orderBy: { createdAt: "desc" },
          take: 5,
          select: {
            id: true,
            taskId: true,
            status: true,
            trigger: true,
            copilotSessionId: true,
            hostname: true,
            createdAt: true,
            terminalLaunches: { select: { id: true, errorMessage: true }, take: 1 },
            resumedRuns: { select: { id: true }, take: 1 },
            model: true,
            modelsUsed: true,
            inputTokens: true,
            outputTokens: true,
            cacheReadTokens: true,
            cacheWriteTokens: true,
            reasoningTokens: true,
          },
        },
      },
    }),
    prisma.repo.findMany({
      where: { userId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, location: true },
    }),
    prisma.workPathShortcut.findMany({
      where: { userId },
      orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    }),
    prisma.task.count({ where: { workId: null, repo: { userId } } }),
    getUserExecutionDefaults(userId),
  ]);

  const home = os.homedir();
  const requestHeaders = await headers();
  const requestHost = requestHeaders.get("host") ?? "";
  const canUseLocalActions = localTerminalAvailable(
    requestHost,
    process.env,
    requestHeaders.get("x-forwarded-host"),
  );
  const localHostname = os.hostname();
  const workSummaries = await Promise.all(works.map(async (work) => {
    const slots = work.sessionSlots ?? [];
    const isMultiSession = Boolean(work.sessionPair || slots.length > 0);
    const activeRun = work.runs.find((candidate) => candidate.status === "RUNNING" || candidate.status === "PENDING") ?? null;
    const latestRun = activeRun ?? work.runs[0] ?? null;
    let modelsUsed: string[] = [];
    try {
      const parsed = latestRun?.modelsUsed ? JSON.parse(latestRun.modelsUsed) : [];
      if (Array.isArray(parsed)) {
        modelsUsed = parsed.filter((model): model is string => typeof model === "string");
      }
    } catch {
      modelsUsed = [];
    }
    const slotModels = slots
      .map((slot) => slot.model)
      .filter((model): model is string => Boolean(model));
    const latestModels = slotModels.length > 0
      ? [...new Set(slotModels)]
      : modelsUsed.length > 0
        ? modelsUsed
        : latestRun?.model
          ? [latestRun.model]
          : work.model
            ? [work.model]
            : [];
    let sessionSummaryLabel: string | undefined;
    if (slots.length > 0) {
      const cliCount = slots.filter((slot) => slot.engine === "CLI").length;
      const caseIqCount = slots.filter((slot) => slot.engine === "CASEIQ").length;
      const breakdown = [
        cliCount > 0 ? `${cliCount} CLI` : "",
        caseIqCount > 0 ? `${caseIqCount} CaseIQ` : "",
      ].filter(Boolean).join(" + ");
      sessionSummaryLabel = `${slots.length} Sessions (${breakdown})`;
    } else if (work.sessionPair) {
      sessionSummaryLabel = "Copilot CLI + CaseIQ";
    }
    const latestTokenUsage = latestRun && (
      latestRun.inputTokens !== null || latestRun.outputTokens !== null
    ) ? {
        inputTokens: latestRun.inputTokens ?? 0,
        outputTokens: latestRun.outputTokens ?? 0,
        cacheReadTokens: latestRun.cacheReadTokens ?? 0,
        cacheWriteTokens: latestRun.cacheWriteTokens ?? 0,
        reasoningTokens: latestRun.reasoningTokens ?? 0,
      } : null;
    const runIsActive = latestRun?.status === "PENDING" || latestRun?.status === "RUNNING";
    const runState = latestRun ? await getRunStatusSnapshot(latestRun) : null;
    let terminalResumeState: "ready" | "active" | "unavailable" = "unavailable";
    if (
      !isMultiSession && latestRun?.copilotSessionId &&
      canUseLocalActions &&
      (!latestRun.hostname || latestRun.hostname === localHostname) &&
      work.status !== "ARCHIVED"
    ) {
      if (runIsActive && isTerminalRunTrigger(latestRun.trigger)) {
        if (runState?.terminalActive === true) terminalResumeState = "active";
        else if (runState?.terminalActive === false) terminalResumeState = "ready";
      } else if (!runIsActive && await isTerminalResumeReady({
        id: latestRun.id,
        taskId: latestRun.taskId,
        status: latestRun.status,
        work: { directoryPath: work.directoryPath, sessionPair: work.sessionPair },
      })) {
        terminalResumeState = "ready";
      }
    }
    return {
      id: work.id,
      name: work.name,
      directoryPath: work.directoryPath,
      promptFileName: work.promptFileName,
      status: work.status,
      defaultEngine: work.defaultEngine,
      paired: isMultiSession,
      sessionSummaryLabel,
      updatedAt: work.updatedAt.toISOString(),
      updatedAtLabel: work.updatedAt.toLocaleString("zh-CN", { hour12: false }),
      automationCount: work._count.tasks,
      latestRunStatus: runState?.displayStatus ?? null,
      latestRunPendingLabel: runState?.displayStatus === "PENDING" ? pendingRunTitle(runState.preparation) : undefined,
      latestRunStatusError: runState?.observationError ?? null,
      latestRunId: latestRun?.id ?? null,
      latestModels,
      latestTokenUsage,
      terminalResumeState,
    };
  }));
  const shortcuts = [
    ...savedShortcuts.map((shortcut) => ({
      id: shortcut.id,
      label: shortcut.label,
      path: shortcut.rootPath,
      builtIn: false,
    })),
    { id: "built-in-home", label: "Home", path: home, builtIn: true },
    {
      id: "built-in-desktop",
      label: "Desktop",
      path: path.join(home, "Desktop"),
      builtIn: true,
    },
  ].filter(
    (shortcut, index, all) =>
      all.findIndex(
        (candidate) => canonicalizeWorkPath(candidate.path) === canonicalizeWorkPath(shortcut.path)
      ) === index
  );

  return (
    <div className="space-y-6">
      <LegacyMigrationPanel count={legacyTaskCount} />
      <WorkBoard
        userId={userId}
        works={workSummaries}
        resources={resources}
        shortcuts={shortcuts}
        executionDefaults={executionDefaults}
        canOpenExplorer={canUseLocalActions}
      />
    </div>
  );
}