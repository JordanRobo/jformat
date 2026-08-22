import { existsSync } from "node:fs";
import { logger } from "./logger";
import { processFile } from "./pipeline";
import {
    claimNext,
    markDone,
    markFailed,
    markSkipped,
    waitForWork,
    type QueueItem,
} from "./queue";

let running = false;

async function processItem(item: QueueItem): Promise<void> {
    // Re-check existence at claim time, not just at enqueue time — the file
    // may have been deleted, moved, or renamed by something else (or by a
    // Sonarr/Radarr re-import) while it was waiting in the queue.
    if (!existsSync(item.path)) {
        markSkipped(item.id, `file not found at claim time: ${item.path}`);
        return;
    }

    try {
        logger.info("worker.processing", { id: item.id, path: item.path });
        // Awaited deliberately — this is what makes the queue actually FIFO
        // and single-item-at-a-time. Without this, the loop would immediately
        // claim the next item while ffmpeg was still running on this one.
        await processFile(item.payload);
        markDone(item.id);
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        markFailed(item.id, message);
    }
}

/**
 * Runs forever. Call once at startup, after resetStaleProcessing() and
 * before (or concurrently with) Bun.serve — don't await it, it never
 * resolves under normal operation.
 */
export async function runWorkerLoop(): Promise<void> {
    if (running) {
        throw new Error("worker loop already running");
    }
    running = true;

    logger.info("worker.started");

    while (true) {
        const item = claimNext();

        if (!item) {
            // Nothing pending — sleep until the next enqueue() wakes us.
            // No fixed-interval polling, so pickup latency is near-zero.
            await waitForWork();
            continue;
        }

        await processItem(item);
        // Loop immediately claims the next item without waiting on the gate,
        // so a backlog drains continuously rather than one-per-signal.
    }
}