import { Database } from "bun:sqlite";
import { logger } from "./logger";
import type { WebhookPayload } from "./types";

export type QueueStatus = "pending" | "processing" | "done" | "failed" | "skipped";

export interface QueueItem {
  id: number;
  path: string;
  payload: WebhookPayload;
  status: QueueStatus;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

interface QueueRow {
  id: number;
  path: string;
  payload_json: string;
  status: QueueStatus;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

// Wake-signal: resolved whenever enqueue() adds a new item, so an idle
// worker loop picks it up immediately instead of polling on a timer.
let wake: () => void = () => {};
let gate = new Promise<void>((resolve) => {
  wake = resolve;
});

/** Await this to sleep until the next enqueue (or any other signalWork() call). */
export function waitForWork(): Promise<void> {
  return gate;
}

function signalWork() {
  const resolve = wake;
  gate = new Promise<void>((r) => {
    wake = r;
  });
  resolve();
}

const DB_PATH = process.env.QUEUE_DB_PATH ?? "./queue.sqlite";

const db = new Database(DB_PATH, { create: true });
db.exec("PRAGMA journal_mode = WAL;"); // crash-safe, and readers don't block the writer

db.run(`
  CREATE TABLE IF NOT EXISTS queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    path TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    error_message TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
`);
db.run(`CREATE INDEX IF NOT EXISTS idx_queue_status_id ON queue(status, id);`);

function rowToItem(row: QueueRow): QueueItem {
  return {
    id: row.id,
    path: row.path,
    payload: JSON.parse(row.payload_json) as WebhookPayload,
    status: row.status,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Insert a new item at the back of the queue and wake the worker.
 * Returns the new row id.
 */
export function enqueue(path: string, payload: WebhookPayload): number {
  const stmt = db.prepare(
    `INSERT INTO queue (path, payload_json, status) VALUES (?, ?, 'pending')`
  );
  const result = stmt.run(path, JSON.stringify(payload));
  const id = Number(result.lastInsertRowid);

  logger.info("queue.enqueue", { id, path });
  signalWork();
  return id;
}

/**
 * Atomically claim the oldest 'pending' item, flipping it to 'processing'.
 * Returns null if the queue is empty.
 */
export function claimNext(): QueueItem | null {
  const claimed = db.transaction(() => {
    const row = db
      .query<QueueRow, []>(
        `SELECT * FROM queue WHERE status = 'pending' ORDER BY id ASC LIMIT 1`
      )
      .get();

    if (!row) return null;

    db.prepare(
      `UPDATE queue SET status = 'processing', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
    ).run(row.id);

    return { ...row, status: "processing" as QueueStatus };
  })();

  return claimed ? rowToItem(claimed) : null;
}

function setStatus(id: number, status: QueueStatus, errorMessage: string | null = null) {
  db.prepare(
    `UPDATE queue SET status = ?, error_message = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
  ).run(status, errorMessage, id);
}

export function markDone(id: number) {
  logger.info("queue.markDone", { id });
  setStatus(id, "done");
}

export function markFailed(id: number, message: string) {
  logger.error("queue.markFailed", { id, message });
  setStatus(id, "failed", message);
}

export function markSkipped(id: number, reason: string) {
  logger.warn("queue.markSkipped", { id, reason });
  setStatus(id, "skipped", reason);
}

/**
 * Crash recovery: any item still 'processing' means the server died
 * mid-encode. Reset it to 'pending' so it re-enters the FIFO — safe
 * because pipeline.processFile always writes to <final>.tmp and only
 * renames on success, so a stale/partial .tmp from the interrupted run
 * is simply overwritten by the retry.
 *
 * Resets in id order and relies on claimNext()'s ORDER BY id ASC, so
 * recovered items naturally return to the *front* of the FIFO.
 */
export function resetStaleProcessing(): number {
  const result = db
    .prepare(`UPDATE queue SET status = 'pending', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE status = 'processing'`)
    .run();
  const count = result.changes;
  if (count > 0) {
    logger.warn("queue.resetStaleProcessing", { count });
  }
  return count;
}

/** For diagnostics / a future status endpoint. */
export function listInFlight(): QueueItem[] {
  const rows = db
    .query<QueueRow, []>(
      `SELECT * FROM queue WHERE status IN ('pending', 'processing') ORDER BY id ASC`
    )
    .all();
  return rows.map(rowToItem);
}