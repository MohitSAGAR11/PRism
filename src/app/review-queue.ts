/**
 * In-process scheduling for webhook reviews. Two rules:
 *
 * 1. One review per pull request. A new push while a review of the previous
 *    push is queued or running aborts that one: its result would be posted on
 *    an outdated commit. (The Action gets this from `concurrency:
 *    cancel-in-progress`; a server has to do it itself.)
 * 2. At most `maxConcurrent` reviews at once. A big org pushing ten PRs at once
 *    should queue, not fire ten model pipelines and hit provider rate limits.
 *
 * It is in memory: a restart drops queued reviews. The next push reviews again,
 * which is the accepted trade-off for not running a job queue (see the guide's
 * "Known limits").
 */
export type Task = (signal: AbortSignal) => Promise<void>;

export class ReviewQueue {
  private readonly active = new Map<string, AbortController>();
  private readonly waiting: Array<() => void> = [];
  private running = 0;

  constructor(private readonly maxConcurrent: number) {}

  /** Queue `task` under `key` (e.g. "owner/repo#12"), superseding any earlier one. */
  enqueue(key: string, task: Task): Promise<void> {
    this.active.get(key)?.abort(new Error("superseded by a newer push"));
    const controller = new AbortController();
    this.active.set(key, controller);

    return this.withSlot(async () => {
      try {
        if (!controller.signal.aborted) await task(controller.signal);
      } finally {
        if (this.active.get(key) === controller) this.active.delete(key);
      }
    });
  }

  get runningCount(): number {
    return this.running;
  }

  get queuedCount(): number {
    return this.waiting.length;
  }

  private async withSlot(fn: () => Promise<void>): Promise<void> {
    if (this.running < this.maxConcurrent) {
      this.running += 1;
    } else {
      // The slot is handed over directly by `release`, so `running` never dips
      // and a new caller cannot slip in between.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    try {
      await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }
}
