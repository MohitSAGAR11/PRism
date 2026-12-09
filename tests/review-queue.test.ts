import { describe, expect, it } from "vitest";
import { ReviewQueue } from "../src/app/review-queue.js";

/** A promise you resolve from outside, to hold a task "running". */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("ReviewQueue", () => {
  it("never runs more than maxConcurrent tasks at once", async () => {
    const queue = new ReviewQueue(2);
    let running = 0;
    let peak = 0;
    const gates = [gate(), gate(), gate(), gate()];
    const done = gates.map((g, i) =>
      queue.enqueue(`pr-${i}`, async () => {
        running += 1;
        peak = Math.max(peak, running);
        await g.opened;
        running -= 1;
      }),
    );
    await tick();
    expect(queue.runningCount).toBe(2);
    expect(queue.queuedCount).toBe(2);
    gates.forEach((g) => g.open());
    await Promise.all(done);
    expect(peak).toBe(2);
    expect(queue.runningCount).toBe(0);
  });

  it("aborts the running review of a PR when a newer push arrives", async () => {
    const queue = new ReviewQueue(2);
    const first = gate();
    let firstSignal: AbortSignal | undefined;
    const a = queue.enqueue("o/r#1", async (signal) => {
      firstSignal = signal;
      await first.opened;
    });
    await tick();
    const b = queue.enqueue("o/r#1", async () => {});
    expect(firstSignal?.aborted).toBe(true);
    first.open();
    await Promise.all([a, b]);
  });

  it("skips a queued review that was superseded before it started", async () => {
    const queue = new ReviewQueue(1);
    const blocker = gate();
    const ran: string[] = [];
    const p1 = queue.enqueue("other", async () => {
      await blocker.opened;
    });
    const p2 = queue.enqueue("o/r#2", async () => {
      ran.push("old");
    });
    const p3 = queue.enqueue("o/r#2", async () => {
      ran.push("new");
    });
    blocker.open();
    await Promise.all([p1, p2, p3]);
    expect(ran).toEqual(["new"]);
  });

  it("releases the slot when a task throws", async () => {
    const queue = new ReviewQueue(1);
    await expect(queue.enqueue("x", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    let ran = false;
    await queue.enqueue("y", async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});
