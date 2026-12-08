import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import path from "node:path";
import { v5 as uuidV5 } from "uuid";
import type { Prisma, Run } from "@/generated/prisma/client";
import { getCaseIqInstallation, getCaseIqPromptPowerShell } from "@/lib/caseiq-installation";
import { isCaseIqAuthenticationCommand } from "@/lib/caseiq-options";
import { copilotSessionHasHistory } from "@/lib/copilot-session-compat";
import { isNativeCopilotRunActive } from "@/lib/copilot-runner";
import { jobQueue } from "@/lib/job-queue";
import { nativeSessionBindingHome, readNativeSessionBindingSync } from "@/lib/native-session-bindings";
import { prisma } from "@/lib/prisma";
import { findActiveRunConflicts } from "@/lib/run-access";
import { getWorkRunArtifactPaths } from "@/lib/run-artifacts";
import { RunStartInProgressError, withRunStartLock } from "@/lib/run-start-lock";
import { getTerminalSessionActivity } from "@/lib/terminal-resume";
import { readWorkPrompt } from "@/lib/work-files";
import { parseWorkAttachments, readInitialWorkAttachments, resolveWorkAttachments, WorkAttachmentError } from "@/lib/work-attachments";
import type { WorkAttachment } from "@/lib/work-attachment-types";
import { executeWorkRun, resolveFollowUpExecutionSettings } from "@/lib/work-executor";
import type { SessionExecutionOverrides } from "@/lib/session-execution-settings";
import {
  getWorkRunQueueKey, getWorkQueueBlockedReason, orderPendingWorkRuns, QUEUED_FOLLOW_UP_MODE,
} from "@/lib/work-run-queue";
import {
  assertPairedInputDirectory,
  matchesPairedWorkspace,
  provisionMultiSessionWorkspaces,
  provisionPairedWorkspaces,
  verifySessionSlotWorkspaces,
  workSessionSlotWorkspacePath,
  WorkPairError,
} from "@/lib/work-pair-directories";
import {
  buildMultiSessionSlots,
  findWorkSessionSlotByKey,
  findWorkSessionSlotBySessionId,
  resolveWorkSessionSlots,
  type PairedWorkFollowUp,
  type ResolvedWorkSessionSlot,
  type WorkSessionStartSpec,
} from "@/lib/work-session-pair";

type OwnedWork = Prisma.WorkGetPayload<{ include: { sessionPair: true; sessionSlots: true } }>;

export class PairedAdmissionRejectedError extends WorkPairError {}

async function ownedLocalWork(userId: string, workId: string) {
  const work = await prisma.work.findFirst({
    where: { userId, id: workId },
    include: { sessionPair: true, sessionSlots: { orderBy: { position: "asc" } } },
  });
  if (!work) throw new WorkPairError("Work not found.", 404);
  if (work.hostname !== hostname()) throw new WorkPairError("Open this Work on its verified owning Windows host.");
  return work;
}

function assertSlotRun(work: OwnedWork, run: Run) {
  if (
    run.workId !== work.id ||
    run.taskId !== null ||
    run.experimentVariantId !== null ||
    !["WORK", "FOLLOW_UP", "TERMINAL_RESUME"].includes(run.trigger) ||
    run.hostname !== hostname() ||
    !matchesPairedWorkspace(work, run)
  ) {
    throw new WorkPairError("A Run does not match its saved Session. No Session was sent a message.");
  }
}

function receipt(work: OwnedWork, runs: Run[]) {
  const isLegacyPair = Boolean(work.sessionPair && (!work.sessionSlots || work.sessionSlots.length === 0));
  return {
    runs: runs.map((run) => {
      const slot = findWorkSessionSlotBySessionId(work, run.copilotSessionId);
      if (!slot) throw new WorkPairError("A Run is outside this Work's saved Sessions.");
      return {
        lane: slot.engine,
        ...(isLegacyPair ? {} : { slotKey: slot.slotKey, label: slot.label }),
        runId: run.id,
        sessionId: slot.sessionId,
        queued: run.concurrencyMode === QUEUED_FOLLOW_UP_MODE,
      };
    }),
  };
}

function enqueue(runs: Run[]) {
  for (const run of runs) jobQueue.enqueue(getWorkRunQueueKey(run), () => executeWorkRun(run.id));
}

function slotRunData(options: {
  work: OwnedWork;
  slot: ResolvedWorkSessionSlot;
  id: string;
  prompt: string;
  attachments: WorkAttachment[];
  parent?: Run;
  queue?: boolean;
  useSlotConfig?: boolean;
  executionOverrides?: SessionExecutionOverrides;
}): Prisma.RunCreateManyInput {
  const { work, slot, id, prompt, attachments, parent, queue, useSlotConfig, executionOverrides } = options;
  const executionPath = workSessionSlotWorkspacePath(work.directoryPath, slot);
  const settingsSource = useSlotConfig
    ? {
        agent: slot.agent,
        model: slot.model,
        fallbackModel: slot.fallbackModel,
        contextTier: slot.contextTier,
        reasoningEffort: slot.reasoningEffort,
        permissionMode: slot.permissionMode,
        outputFormat: slot.outputFormat,
        timeoutSeconds: slot.timeoutSeconds,
      }
    : work;
  const settings = resolveFollowUpExecutionSettings(settingsSource, parent ?? null, executionOverrides);
  return {
    ...settings,
    id,
    workId: work.id,
    hostname: hostname(),
    status: "PENDING",
    engine: slot.engine,
    providerId: slot.engine === "CASEIQ" ? "caseiq" : null,
    permissionMode: slot.engine === "CASEIQ" ? "default" : settings.permissionMode,
    outputFormat: slot.engine === "CASEIQ" ? "json" : parent?.outputFormat ?? settingsSource.outputFormat,
    trigger: parent ? "FOLLOW_UP" : "WORK",
    promptSnapshot: prompt,
    executionPath,
    outputDir: getWorkRunArtifactPaths(executionPath, id).outputDirectory,
    copilotSessionId: slot.sessionId,
    attachmentsJson: attachments.length ? JSON.stringify(attachments) : null,
    resumedFromRunId: parent?.id ?? null,
    concurrencyMode: queue ? QUEUED_FOLLOW_UP_MODE : parent ? "FOLLOW_UP_RESUME" : "DIRECT",
  };
}

export async function startPairedWork(
  userId: string,
  workId: string,
  sessions?: readonly WorkSessionStartSpec[],
) {
  return withRunStartLock([`work:${workId}`], async () => {
    const work = await ownedLocalWork(userId, workId);
    const existingSlots = resolveWorkSessionSlots(work);
    if (existingSlots) {
      const sessionIds = existingSlots.map((slot) => slot.sessionId);
      const initial = await prisma.run.findMany({
        where: { workId, trigger: "WORK", copilotSessionId: { in: sessionIds } },
      });
      if (initial.length !== existingSlots.length || new Set(initial.map((run) => run.copilotSessionId)).size !== existingSlots.length) {
        throw new WorkPairError("Original Session Runs are unavailable. No Session was restarted.");
      }
      initial.forEach((run) => assertSlotRun(work, run));
      const ordered = existingSlots.map((slot) => initial.find((run) => run.copilotSessionId === slot.sessionId)!);
      return receipt(work, ordered);
    }
    if (work.status === "ARCHIVED") throw new WorkPairError("Restore this Work before starting its Sessions.");

    if (await prisma.run.count({ where: { workId } }) || await prisma.task.count({ where: { workId } })) {
      throw new WorkPairError("Start multiple Sessions on a new Work without Runs or Automations.");
    }

    const needsCaseIq = !sessions || sessions.some((session) => session.engine === "CASEIQ");
    const installationRoot = needsCaseIq
      ? (await Promise.all([getCaseIqInstallation(), getCaseIqPromptPowerShell()]))[0].root
      : null;
    const root = work.directoryPath;
    await assertPairedInputDirectory(root, installationRoot);
    if ((await findActiveRunConflicts(userId, root, true)).length) {
      throw new WorkPairError("Wait for the Run using this Work directory to finish.");
    }
    const [attachments, savedPrompt] = await Promise.all([readInitialWorkAttachments(work), readWorkPrompt(work)]);
    const prompt = savedPrompt.content.trim() ? savedPrompt.content : attachments.length ? "Please review the attached files." : "";
    if (!prompt.trim() || (needsCaseIq && isCaseIqAuthenticationCommand(prompt))) {
      throw new WorkPairError("Enter a task Prompt or attach a file before starting Sessions.", 400);
    }

    if (sessions && sessions.length > 0) {
      const groupId = randomUUID();
      const sessionIds = sessions.map(() => randomUUID());
      const slots = buildMultiSessionSlots(sessions, groupId, sessionIds);
      const directories = await provisionMultiSessionWorkspaces(root, slots);
      let runs: Run[];
      let createdSlots: OwnedWork["sessionSlots"];
      try {
        const records = slots.map((slot) =>
          slotRunData({
            work,
            slot,
            id: randomUUID(),
            prompt,
            attachments,
            useSlotConfig: true,
          }),
        );
        const txResults = await prisma.$transaction([
          ...slots.map((slot) =>
            prisma.workSessionSlot.create({
              data: {
                workId,
                position: slot.position,
                slotKey: slot.slotKey,
                label: slot.label,
                engine: slot.engine,
                sessionId: slot.sessionId,
                resultsRoot: slot.resultsRoot,
                folderName: slot.folderName,
                agent: slot.agent,
                model: slot.model,
                fallbackModel: slot.fallbackModel,
                contextTier: slot.contextTier,
                reasoningEffort: slot.reasoningEffort,
                permissionMode: slot.permissionMode,
                outputFormat: slot.outputFormat,
                timeoutSeconds: slot.timeoutSeconds,
              },
            }),
          ),
          ...records.map((data) => prisma.run.create({ data })),
        ]);
        createdSlots = txResults.slice(0, slots.length) as OwnedWork["sessionSlots"];
        runs = txResults.slice(slots.length) as Run[];
      } catch (error) {
        await directories.discardEmpty();
        throw error;
      }
      enqueue(runs);
      return receipt({ ...work, sessionSlots: createdSlots }, runs);
    }

    const pair = { cliSessionId: randomUUID(), caseIqSessionId: randomUUID() };
    const directories = await provisionPairedWorkspaces(root, pair);
    const workWithPair: OwnedWork = { ...work, sessionPair: { workId, ...pair } };
    const legacySlots = resolveWorkSessionSlots(workWithPair)!;
    let runs: Run[];
    try {
      const records = legacySlots.map((slot) =>
        slotRunData({ work: workWithPair, slot, id: randomUUID(), prompt, attachments }),
      );
      const [, cli, caseIq] = await prisma.$transaction([
        prisma.workSessionPair.create({ data: { workId, ...pair } }),
        prisma.run.create({ data: records[0] }),
        prisma.run.create({ data: records[1] }),
      ]);
      runs = [cli, caseIq];
    } catch (error) {
      await directories.discardEmpty();
      throw error;
    }
    enqueue(runs);
    return receipt(workWithPair, runs);
  });
}

function pairedFollowUpId(workId: string, requestId: string, targetKey: string) {
  return uuidV5(JSON.stringify(["workboard-paired-follow-up", workId, requestId, targetKey]), uuidV5.URL);
}

function resolveRequestedTargets(work: OwnedWork, request: PairedWorkFollowUp) {
  return request.targets.map((target) => {
    const key = target.slotKey ?? target.lane;
    const slot = findWorkSessionSlotByKey(work, key);
    if (!slot || slot.engine !== target.lane) {
      throw new WorkPairError(`Selected Session "${key}" is not part of this Work.`);
    }
    return {
      slot,
      expectedParentRunId: target.expectedParentRunId,
      executionOverrides: target.executionOverrides,
    };
  });
}

async function admitPairedFollowUp(work: OwnedWork, request: PairedWorkFollowUp) {
  const { id: workId, userId, directoryPath: root } = work;
  const resolvedTargets = resolveRequestedTargets(work, request);
  const useSlotConfig = Boolean(work.sessionSlots && work.sessionSlots.length > 0);
  await verifySessionSlotWorkspaces(root, resolvedTargets.map(({ slot }) => slot));
  const active = await prisma.run.findMany({ where: { workId, status: { in: ["PENDING", "RUNNING"] } } });
  active.forEach((run) => assertSlotRun(work, run));
  const activeIds = new Set(active.map(({ id }) => id));
  const conflicts = await findActiveRunConflicts(userId, root, true);
  if (conflicts.some(({ id }) => !activeIds.has(id))) {
    throw new WorkPairError("Wait for the other Run using this Work directory to finish.");
  }
  const parents: Array<{
    slot: ResolvedWorkSessionSlot;
    parent: Run;
    queue: boolean;
    executionOverrides?: SessionExecutionOverrides;
  }> = [];
  for (const { slot, expectedParentRunId, executionOverrides } of resolvedTargets) {
    const sessionId = slot.sessionId;
    const label = slot.label;
    const laneActive = active.filter((run) => run.copilotSessionId === sessionId);
    const parent = orderPendingWorkRuns(laneActive).at(-1) ?? await prisma.run.findFirst({
      where: {
        workId,
        copilotSessionId: sessionId,
        experimentVariantId: null,
        status: { notIn: ["PENDING", "RUNNING"] },
        startedAt: { not: null },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    if (!parent || parent.id !== expectedParentRunId) {
      throw new WorkPairError(`${label}'s selected Run changed. Refresh the Conversation before sending.`);
    }
    assertSlotRun(work, parent);
    if (await prisma.run.count({ where: { copilotSessionId: sessionId, OR: [{ workId: null }, { workId: { not: workId } }] } })) {
      throw new WorkPairError(`${label}'s Session is also associated with another Work.`);
    }
    if (laneActive.length) {
      const blocked = getWorkQueueBlockedReason(laneActive, sessionId, hostname());
      if (blocked) throw new WorkPairError(`${label}: ${blocked}`);
    } else {
      const binding = readNativeSessionBindingSync(sessionId);
      if (
        (slot.engine === "CASEIQ" && (!binding || binding.userId !== userId || binding.workId !== workId ||
          !parent.executionPath || path.relative(binding.workingDirectory, parent.executionPath) !== "" || !nativeSessionBindingHome(binding))) ||
        (slot.engine === "CLI" && binding)
      ) {
        throw new WorkPairError(`${label}'s original Session binding is unavailable. No other Session was used.`);
      }
      if (!await copilotSessionHasHistory(sessionId)) {
        throw new WorkPairError(`${label} has no recorded Session to resume. Check its first Run before trying again.`);
      }
    }
    if (!laneActive.some((run) => isNativeCopilotRunActive(run.id))) {
      const activity = await getTerminalSessionActivity(sessionId, null);
      if (activity.active || activity.starting) throw new WorkPairError(`Close ${label}'s Terminal before sending.`);
    }
    parents.push({ slot, parent, queue: laneActive.length > 0, executionOverrides });
  }
  const attachments = request.attachmentIds.length
    ? await resolveWorkAttachments(work, request.requestId, request.attachmentIds, true)
    : [];
  return prisma.$transaction(
    parents.map(({ slot, parent, queue, executionOverrides }) =>
      prisma.run.create({
        data: slotRunData({
          work,
          slot,
          parent,
          queue,
          useSlotConfig,
          executionOverrides,
          id: pairedFollowUpId(workId, request.requestId, slot.slotKey),
          prompt: request.prompt,
          attachments,
        }),
      }),
    ),
  );
}

export async function sendPairedFollowUp(userId: string, workId: string, request: PairedWorkFollowUp) {
  if (isCaseIqAuthenticationCommand(request.prompt)) {
    throw new WorkPairError("Use Sign in to SupportIQ in the CaseIQ pane. The sign-in command is not sent to any Session.", 400);
  }
  return withRunStartLock([`work:${workId}`], async () => {
    const work = await ownedLocalWork(userId, workId);
    const allSlots = resolveWorkSessionSlots(work);
    if (!allSlots) throw new WorkPairError("Start multiple Sessions before using multi-session Follow Up.");
    const resolvedTargets = resolveRequestedTargets(work, request);
    const allSlotKeys = allSlots.map((slot) => slot.slotKey);
    const ids = allSlotKeys.map((key) => pairedFollowUpId(workId, request.requestId, key));
    const existing = await prisma.run.findMany({ where: { id: { in: ids } } });
    if (existing.length) {
      const parentIds = existing.map((run) => run.resumedFromRunId).filter((id): id is string => Boolean(id));
      const existingParents = parentIds.length
        ? new Map((await prisma.run.findMany({ where: { id: { in: parentIds } } })).map((parent) => [parent.id, parent]))
        : new Map<string, Run>();
      const useSlotConfig = Boolean(work.sessionSlots && work.sessionSlots.length > 0);
      if (
        existing.length !== resolvedTargets.length ||
        existing.some((run) => {
          const matched = resolvedTargets.find(({ slot }) => pairedFollowUpId(workId, request.requestId, slot.slotKey) === run.id);
          if (
            !matched ||
            run.trigger !== "FOLLOW_UP" ||
            run.copilotSessionId !== matched.slot.sessionId ||
            run.resumedFromRunId !== matched.expectedParentRunId ||
            run.promptSnapshot !== request.prompt ||
            JSON.stringify(parseWorkAttachments(run.attachmentsJson).map(({ id }) => id)) !== JSON.stringify(request.attachmentIds)
          ) {
            return true;
          }
          if (!matched.executionOverrides) return false;
          const settingsSource = useSlotConfig
            ? {
                agent: matched.slot.agent,
                model: matched.slot.model,
                fallbackModel: matched.slot.fallbackModel,
                contextTier: matched.slot.contextTier,
                reasoningEffort: matched.slot.reasoningEffort,
                permissionMode: matched.slot.permissionMode,
                outputFormat: matched.slot.outputFormat,
                timeoutSeconds: matched.slot.timeoutSeconds,
              }
            : work;
          const expectedSettings = resolveFollowUpExecutionSettings(
            settingsSource,
            run.resumedFromRunId ? existingParents.get(run.resumedFromRunId) ?? null : null,
            matched.executionOverrides,
          );
          return (
            run.model !== expectedSettings.model ||
            run.fallbackModel !== expectedSettings.fallbackModel ||
            run.agent !== expectedSettings.agent ||
            (run.status === "PENDING" && (
              run.contextTier !== expectedSettings.contextTier ||
              run.reasoningEffort !== expectedSettings.reasoningEffort
            ))
          );
        })
      ) {
        throw new WorkPairError("This request ID already refers to a different paired message.");
      }
      existing.forEach((run) => assertSlotRun(work, run));
      return receipt(work, existing);
    }

    let runs: Run[];
    try {
      if (work.status === "ARCHIVED") throw new WorkPairError("Restore this Work before sending to its Sessions.");
      runs = await withRunStartLock(
        resolvedTargets.map(({ slot }) => `session:${slot.sessionId}`),
        () => admitPairedFollowUp(work, request),
      );
    } catch (error) {
      if (error instanceof WorkPairError || error instanceof WorkAttachmentError || error instanceof RunStartInProgressError) {
        throw new PairedAdmissionRejectedError(error.message, "status" in error ? error.status : 409, { cause: error });
      }
      throw error;
    }
    enqueue(runs);
    return receipt(work, runs);
  }, { checkWorkAuthentication: false });
}
