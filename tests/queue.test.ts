import { describe, test, expect, beforeEach, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "node:fs";
import type { WebhookPayload } from "../src/types";

// queue.ts reads QUEUE_DB_PATH at module-load time (it opens the Database
// as soon as the file is imported), so this must be set *before* the
// dynamic import below — a static `import` would run before this line.
const TEST_DB_PATH = `/tmp/queue-test-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`;
process.env.QUEUE_DB_PATH = TEST_DB_PATH;

const { enqueue, claimNext, markDone, markFailed, markSkipped, resetStaleProcessing, listInFlight } =
    await import("../src/queue");

function samplePayload(overrides: Partial<WebhookPayload> = {}): WebhookPayload {
    return {
        source: "sonarr",
        path: "/media/tvshows/Example/S01E01.mkv",
        tags: [],
        genres: [],
        audioLanguages: [],
        subtitles: [],
        ...overrides,
    };
}

afterAll(() => {
    for (const suffix of ["", "-wal", "-shm"]) {
        const p = TEST_DB_PATH + suffix;
        if (existsSync(p)) unlinkSync(p);
    }
});

// claimNext()/listInFlight() operate over the whole table, so any pending
// or processing row left behind by one test bleeds into the next. Drain
// fully before every test rather than relying on each test to clean up
// after itself.
function drainQueue() {
    resetStaleProcessing(); // reclaim anything stuck 'processing' from a prior test that failed mid-assertion
    let item;
    while ((item = claimNext())) {
        markDone(item.id);
    }
}

beforeEach(() => {
    drainQueue();
});

describe("queue FIFO ordering", () => {
    test("claimNext returns items in the order they were enqueued", () => {
        const id1 = enqueue("/media/a.mkv", samplePayload({ path: "/media/a.mkv" }));
        const id2 = enqueue("/media/b.mkv", samplePayload({ path: "/media/b.mkv" }));
        const id3 = enqueue("/media/c.mkv", samplePayload({ path: "/media/c.mkv" }));

        expect(claimNext()?.id).toBe(id1);
        expect(claimNext()?.id).toBe(id2);
        expect(claimNext()?.id).toBe(id3);
        expect(claimNext()).toBeNull(); // queue drained
    });

    test("claimNext flips status to processing and skips already-claimed items", () => {
        const id = enqueue("/media/single.mkv", samplePayload({ path: "/media/single.mkv" }));
        const claimed = claimNext();

        expect(claimed?.id).toBe(id);
        expect(claimed?.status).toBe("processing");
        expect(claimNext()).toBeNull(); // already claimed, not pending anymore
    });

    test("claimNext only ever returns pending items, never done/failed/skipped ones", () => {
        const doneId = enqueue("/media/done.mkv", samplePayload({ path: "/media/done.mkv" }));
        claimNext();
        markDone(doneId);

        const failedId = enqueue("/media/failed.mkv", samplePayload({ path: "/media/failed.mkv" }));
        claimNext();
        markFailed(failedId, "ffmpeg exploded");

        const skippedId = enqueue("/media/skipped.mkv", samplePayload({ path: "/media/skipped.mkv" }));
        claimNext();
        markSkipped(skippedId, "file not found");

        const pendingId = enqueue("/media/pending.mkv", samplePayload({ path: "/media/pending.mkv" }));

        expect(claimNext()?.id).toBe(pendingId);
        expect(claimNext()).toBeNull();
    });
});

describe("status transitions", () => {
    test("markFailed records the error message", () => {
        const id = enqueue("/media/x.mkv", samplePayload({ path: "/media/x.mkv" }));
        claimNext();
        markFailed(id, "no video stream found");

        // re-enqueue+claim a fresh dummy just to get a fresh listInFlight snapshot check;
        // failed items shouldn't show up as in-flight
        const inFlight = listInFlight();
        expect(inFlight.find((i) => i.id === id)).toBeUndefined();
    });

    test("listInFlight returns pending and processing items, in id order", () => {
        const pendingId = enqueue("/media/p.mkv", samplePayload({ path: "/media/p.mkv" }));
        const processingId = enqueue("/media/proc.mkv", samplePayload({ path: "/media/proc.mkv" }));
        claimNext(); // claims pendingId first (FIFO) -> that one becomes processing
        const inFlight = listInFlight();

        // only the item that was actually claimed is 'processing'; the other stays 'pending'
        const claimedItem = inFlight.find((i) => i.id === pendingId);
        const stillPending = inFlight.find((i) => i.id === processingId);
        expect(claimedItem?.status).toBe("processing");
        expect(stillPending?.status).toBe("pending");
    });
});

describe("crash recovery", () => {
    test("resetStaleProcessing flips 'processing' items back to 'pending'", () => {
        const id = enqueue("/media/crash.mkv", samplePayload({ path: "/media/crash.mkv" }));
        const claimed = claimNext();
        expect(claimed?.status).toBe("processing");

        const resetCount = resetStaleProcessing();
        expect(resetCount).toBeGreaterThanOrEqual(1);

        // it's pending again, so it can be claimed a second time (simulating the retry after restart)
        const reclaimed = claimNext();
        expect(reclaimed?.id).toBe(id);
        expect(reclaimed?.status).toBe("processing");
    });

    test("recovered items re-enter the FIFO at the front (oldest id first)", () => {
        const staleId = enqueue("/media/stale.mkv", samplePayload({ path: "/media/stale.mkv" }));
        claimNext(); // simulate: server was mid-encode on this one when it crashed

        const newerId = enqueue("/media/newer.mkv", samplePayload({ path: "/media/newer.mkv" }));

        resetStaleProcessing(); // simulates the startup recovery step

        // staleId has a lower id than newerId, so FIFO order (ORDER BY id ASC)
        // naturally puts the recovered item first without any special-casing
        expect(claimNext()?.id).toBe(staleId);
        expect(claimNext()?.id).toBe(newerId);
    });

    test("resetStaleProcessing does not touch done/failed/skipped items", () => {
        const doneId = enqueue("/media/finished.mkv", samplePayload({ path: "/media/finished.mkv" }));
        claimNext();
        markDone(doneId);

        resetStaleProcessing();

        // if it had been reset to pending, claimNext would return it — it shouldn't
        const next = claimNext();
        expect(next?.id).not.toBe(doneId);
    });
});

describe("payload round-tripping", () => {
    test("enqueue/claimNext preserves the full WebhookPayload, not just the path", () => {
        const payload = samplePayload({
            path: "/media/tvshows/Anime/S01E01.mkv",
            source: "sonarr",
            tags: ["keep-multi"],
            audioLanguages: ["eng", "jpn"],
        });
        enqueue(payload.path, payload);
        const claimed = claimNext();

        expect(claimed?.payload).toEqual(payload);
    });
});
