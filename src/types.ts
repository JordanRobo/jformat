// ── Webhook payload ──

export type MediaSource = "sonarr" | "radarr";

// Minimal shape we read out of Sonarr/Radarr's native Webhook connection
// body (Settings > Connect > Webhook, not Custom Script). Both apps send
// much more than this (movie/series metadata, release info, quality,
// etc.) but nothing downstream of server.ts ever needs anything beyond
// which event fired and where the resulting file landed — everything
// else the pipeline needs (codecs, languages, subtitle streams) comes
// from ffprobe, never from Sonarr/Radarr's own metadata.
export interface RadarrWebhookBody {
	eventType: string; // "Download" on import; also "Grab", "Test", "Rename", etc.
	movieFile?: { path: string };
}

export interface SonarrWebhookBody {
	eventType: string; // "Download" on import; also "Grab", "Test", "Rename", etc.
	episodeFile?: { path: string };
}

export interface WebhookPayload {
	path: string;
	source: MediaSource;
}

// ── ffprobe output, normalized ──

export interface ProbedStream {
	index: number;
	codecType: "video" | "audio" | "subtitle";
	codecName: string;
	language?: string;
	channels?: number; // audio only
	channelLayout?: string; // e.g. "stereo", "5.1"
}

export interface ProbedFile {
	path: string;
	formatName: string;
	bitrateKbps: number; // overall stream bitrate
	streams: ProbedStream[];
	colorTransfer?: string; // used for SDR/HDR detection
}
