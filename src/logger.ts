type Level = "info" | "warn" | "error" | "debug";

function log(level: Level, msg: string, meta?: Record<string, unknown>): void {
    const line = `[${new Date().toISOString()}] [${level.toUpperCase()}] ${msg}`;
    const out = meta ? `${line} ${JSON.stringify(meta)}` : line;
    if (level === "error") console.error(out);
    else console.log(out);
}

export const logger = {
    info: (msg: string, meta?: Record<string, unknown>) => log("info", msg, meta),
    warn: (msg: string, meta?: Record<string, unknown>) => log("warn", msg, meta),
    error: (msg: string, meta?: Record<string, unknown>) => log("error", msg, meta),
    debug: (msg: string, meta?: Record<string, unknown>) => log("debug", msg, meta),
};
