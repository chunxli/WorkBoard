import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRunEmitter, type CopilotRunEvent } from "@/lib/copilot-runner";
import { getSessionUserId } from "@/lib/session";
import { ownedRunWhere } from "@/lib/run-access";

export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const userId = await getSessionUserId();
  if (!userId) return new Response("Unauthorized", { status: 401 });

  const { id } = await params;
  const run = await prisma.run.findFirst({
    where: ownedRunWhere(userId, id),
    select: { id: true, status: true },
  });
  if (!run) return new Response("Not found", { status: 404 });

  let cleanupRef: (() => void) | null = null;
  const stream = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      let emitter = getRunEmitter(id);
      let listener: ((event: CopilotRunEvent) => void) | null = null;
      let closed = false;
      let pollInFlight = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let waitForEmitter: ReturnType<typeof setInterval> | null = null;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        _req.signal.removeEventListener("abort", cleanup);
        if (emitter && listener) {
          emitter.off("event", listener);
        }
        emitter = undefined;
        listener = null;
        if (heartbeat !== null) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        if (waitForEmitter !== null) {
          clearInterval(waitForEmitter);
          waitForEmitter = null;
        }
      };
      cleanupRef = cleanup;

      const safeEnqueue = (chunk: Uint8Array): boolean => {
        if (closed) return false;
        try {
          controller.enqueue(chunk);
          return true;
        } catch {
          cleanup();
          return false;
        }
      };

      const safeClose = () => {
        try {
          controller.close();
        } catch {
          // Stream may already be closed or cancelled.
        }
      };

      const send = (event: CopilotRunEvent) => {
        if (closed) return;
        if (!safeEnqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))) return;
        if (event.type === "exit" || event.type === "error") {
          cleanup();
          safeClose();
        }
      };

      const subscribe = () => {
        const candidate = getRunEmitter(id);
        if (!candidate) {
          if (emitter && listener) emitter.off("event", listener);
          emitter = undefined;
          listener = null;
          return;
        }
        if (candidate === emitter && listener) return;
        if (emitter && listener) emitter.off("event", listener);
        emitter = candidate;
        listener = (event: CopilotRunEvent) => send(event);
        emitter.on("event", listener);
        // Notify clients once attached to the live emitter so they can run a final catch-up sync
        // covering any output emitted between PENDING->RUNNING startup and emitter subscription.
        safeEnqueue(encoder.encode(`event: attached\ndata: {}\n\n`));
      };

      if (_req.signal.aborted) {
        cleanup();
        safeClose();
        return;
      }
      _req.signal.addEventListener("abort", cleanup);

      // SSE comment lines (ignored by EventSource) keep the connection from going idle and
      // being silently dropped by any intermediary (or the browser) between real output bursts —
      // Copilot CLI can go quiet for a while mid-run while it's "thinking" between tool calls.
      heartbeat = setInterval(() => {
        safeEnqueue(encoder.encode(`: ping\n\n`));
      }, 15000);

      subscribe();
      waitForEmitter = setInterval(() => {
        if (closed || pollInFlight) return;
        subscribe();
        if (emitter) return;
        pollInFlight = true;
        void prisma.run
          .findUnique({ where: { id }, select: { status: true } })
          .then((current) => {
            if (closed) return;
            if (current && current.status !== "PENDING" && current.status !== "RUNNING") {
              send({
                type: "exit",
                code: null,
                timedOut: current.status === "TIMED_OUT",
                cancelled: current.status === "CANCELLED",
              });
            }
          })
          .catch(() => {
            // Ignore transient DB poll errors; next tick retries.
          })
          .finally(() => {
            pollInFlight = false;
          });
      }, 750);

      if (run.status !== "PENDING" && run.status !== "RUNNING" && !emitter) {
        send({
          type: "exit",
          code: null,
          timedOut: run.status === "TIMED_OUT",
          cancelled: run.status === "CANCELLED",
        });
      }
    },
    cancel() {
      cleanupRef?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Defensive: disable any intermediary's response buffering for this streamed response.
      "X-Accel-Buffering": "no",
    },
  });
}
