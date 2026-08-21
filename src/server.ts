import type { RawWebhookPayload, WebhookPayload } from "./types";
import { logger } from "./logger";
import { enqueue } from "./queue";

const IMPORT_PATH = "/import";

/**
 * Splits a possibly-empty, delimiter-separated env-var string into a clean
 * array. Shell heredocs interpolate unset vars as "", which would otherwise
 * split() into [""] — filter that out.
 */
function splitList(raw: string, delimiter: RegExp): string[] {
    return raw
        .split(delimiter)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

/**
 * Normalizes the raw JSON body posted by sonarr-notify.sh / radarr-notify.sh
 * into the domain WebhookPayload. genres/tags are '|'-delimited; audio/
 * subtitle language summaries are space/slash-delimited (per Sonarr/Radarr's
 * mediainfo_* env vars).
 */
export function parseSonarrRadarrEnv(raw: RawWebhookPayload): WebhookPayload {
    return {
        path: raw.path,
        source: raw.app,
        seriesType: raw.series_type
            ? (raw.series_type as "Anime" | "Daily" | "Standard")
            : undefined,
        originalLanguage: raw.original_language || undefined,
        genres: splitList(raw.genres, /\|/),
        tags: splitList(raw.tags, /\|/),
        audioLanguages: splitList(raw.audio_languages, /[\s/]+/),
        subtitles: splitList(raw.subtitles, /[\s/]+/),
    };
}

/**
 * Handles POST /import from sonarr-notify.sh / radarr-notify.sh. Responds
 * 202 immediately and processes the file asynchronously — encoding can take
 * a while (GPU re-encode of a full movie), and the shell script's `curl -s`
 * call has no reason to block on that.
 */
export async function handleWebhook(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== "POST" || url.pathname !== IMPORT_PATH) {
        return new Response("not found", { status: 404 });
    }

    let raw: RawWebhookPayload;
    try {
        raw = (await req.json()) as RawWebhookPayload;
    } catch (err) {
        logger.error("failed to parse webhook body", { error: String(err) });
        return new Response("invalid json", { status: 400 });
    }

    const payload = parseSonarrRadarrEnv(raw);
    logger.info("received import webhook", { path: payload.path, source: payload.source });
    enqueue(payload.path, payload);

    return new Response("queued", { status: 200 });
}

/**
 * Starts the Bun HTTP server that Sonarr/Radarr's On Import custom scripts
 * POST to.
 */
export function startServer(port: number): void {
    Bun.serve({
        port,
        fetch: handleWebhook,
    });
    logger.info("webhook listener ready", { port, route: `POST ${IMPORT_PATH}` });
}
