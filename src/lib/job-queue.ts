type Job = () => Promise<void>;
type QueueEntry = { key: string; job: Job; waitForPreviousRuns: boolean };

/**
 * One Run executes per key (Automation repository or Work session).
 * Independent keys can execute in parallel up to the overall concurrency cap.
 */
export class JobQueue {
  private queue: QueueEntry[] = [];
  private activeKeys = new Set<string>();
  private heldKeys = new Map<string, number>();
  private globalRunning = 0;
  private exclusiveRunning = false;
  private readonly concurrency: number;

  constructor(concurrency: number) {
    this.concurrency = concurrency;
  }

  enqueue(key: string, job: Job, waitForPreviousRuns = false) {
    this.queue.push({ key, job, waitForPreviousRuns });
    this.drain();
  }

  /** Pause a session without spending a concurrency slot while its prior process is still being verified. */
  hold(key: string): () => void {
    this.heldKeys.set(key, (this.heldKeys.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = this.heldKeys.get(key) ?? 1;
      if (count === 1) this.heldKeys.delete(key);
      else this.heldKeys.set(key, count - 1);
      this.drain();
    };
  }

  private drain() {
    if (this.exclusiveRunning || this.globalRunning >= this.concurrency) return;

    for (let index = 0; index < this.queue.length && this.globalRunning < this.concurrency; ) {
      const entry = this.queue[index];
      if (this.heldKeys.has(entry.key)) {
        index++;
        continue;
      }

      if (entry.waitForPreviousRuns) {
        // Do not let later jobs overtake this barrier or let it start before earlier blocked jobs.
        if (index > 0 || this.globalRunning > 0) return;
        this.queue.splice(index, 1);
        this.start(entry);
        return;
      }

      if (this.activeKeys.has(entry.key)) {
        index++;
        continue;
      }

      this.queue.splice(index, 1);
      this.start(entry);
    }
  }

  private start(entry: QueueEntry) {
    this.activeKeys.add(entry.key);
    this.globalRunning++;
    this.exclusiveRunning = entry.waitForPreviousRuns;
    entry
      .job()
      .catch((err) => console.error("[job-queue] job failed:", err))
      .finally(() => {
        this.globalRunning--;
        this.activeKeys.delete(entry.key);
        if (entry.waitForPreviousRuns) this.exclusiveRunning = false;
        this.drain();
      });
  }
}

// Singleton across Next.js dev-mode hot reloads.
const globalForQueue = globalThis as unknown as { copilotJobQueue?: JobQueue };

function parseRunConcurrency(raw: string | undefined): number {
  const parsed = Number.parseInt((raw ?? "").trim(), 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 5;
}

export const jobQueue =
  globalForQueue.copilotJobQueue ?? new JobQueue(parseRunConcurrency(process.env.RUN_CONCURRENCY));

globalForQueue.copilotJobQueue = jobQueue;
