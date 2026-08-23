import type { RadarrWebhookBody, SonarrWebhookBody, WebhookPayload } from "./types";
import { logger } from "./logger";
import { enqueue } from "./queue";

const RADARR_IMPORT_PATH = "/import/radarr";
const SONARR_IMPORT_PATH = "/import/sonarr";

// Sonarr/Radarr fire this same webhook connection for several event types
// (Grab, Download, Rename, Test, HealthIssue, ...), not just imports.
// "Download" is what they call the on-import event — everything else is
// silently ignored (200, not an error) rather than treated as malformed.
const IMPORT_EVENT_TYPE = "Download";

/**
 * Returns null (not a throw) for any event that isn't a real import, or
 * that's missing the file path — e.g. Sonarr/Radarr's "Test" button in the
 * Connect settings UI sends a payload with no movieFile/episodeFile at
 * all. A null return means "ignore this, it's not an error."
 */
export function parseRadarrWebhook(raw: RadarrWebhookBody): WebhookPayload | null {
	if (raw?.eventType !== IMPORT_EVENT_TYPE) return null;
	if (!raw.movieFile?.path) return null;
	return { path: raw.movieFile.path, source: "radarr" };
}

export function parseSonarrWebhook(raw: SonarrWebhookBody): WebhookPayload | null {
	if (raw?.eventType !== IMPORT_EVENT_TYPE) return null;
	if (!raw.episodeFile?.path) return null;
	return { path: raw.episodeFile.path, source: "sonarr" };
}

/**
 * Handles POST /import/radarr and POST /import/sonarr — Sonarr/Radarr's
 * native Webhook connection type (Settings > Connect > Add > Webhook),
 * not a Custom Script. Responds 200 immediately and processes the file
 * asynchronously via the queue; encoding can take a while (GPU re-encode
 * of a full movie) and there's no reason to make Sonarr/Radarr's webhook
 * call wait on that.
 */
export async function handleWebhook(req: Request): Promise<Response> {
	const url = new URL(req.url);
	if (req.method !== "POST") {
		return new Response("not found", { status: 404 });
	}

	let source: "radarr" | "sonarr";
	if (url.pathname === RADARR_IMPORT_PATH) {
		source = "radarr";
	} else if (url.pathname === SONARR_IMPORT_PATH) {
		source = "sonarr";
	} else {
		return new Response("not found", { status: 404 });
	}

	let raw: RadarrWebhookBody | SonarrWebhookBody;
	try {
		raw = (await req.json()) as RadarrWebhookBody | SonarrWebhookBody;
	} catch (err) {
		logger.error("failed to parse webhook body", { error: String(err) });
		return new Response("invalid json", { status: 400 });
	}

	const payload = source === "radarr" ? parseRadarrWebhook(raw as RadarrWebhookBody) : parseSonarrWebhook(raw as SonarrWebhookBody);

	if (!payload) {
		logger.info("ignoring non-import webhook event", { source, eventType: raw?.eventType });
		return new Response("ignored", { status: 200 });
	}

	logger.info("received import webhook", { path: payload.path, source: payload.source });
	enqueue(payload.path, payload);

	return new Response("queued", { status: 200 });
}

/**
 * Starts the Bun HTTP server that Sonarr/Radarr's native Webhook
 * connections POST to.
 */
export function startServer(port: number): void {
	Bun.serve({
		port,
		fetch: handleWebhook,
	});
	logger.info("webhook listener ready", {
		port,
		routes: [`POST ${RADARR_IMPORT_PATH}`, `POST ${SONARR_IMPORT_PATH}`],
	});
}
