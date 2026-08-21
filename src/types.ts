// ── Webhook payload ──

export type MediaSource = "sonarr" | "radarr";

// Exact JSON body POSTed by sonarr-notify.sh / radarr-notify.sh to
// POST /import. All fields are raw strings straight out of the shell
// heredoc — genres/tags are '|'-delimited, audio_languages/subtitles are
// space/slash-delimited summaries. Radarr omits series_type; Sonarr omits
// original_language — both are optional here for that reason.
export interface RawWebhookPayload {
    app: MediaSource;
    path: string;
    series_type?: string; // Sonarr only — "Anime" | "Daily" | "Standard"
    original_language?: string; // Radarr only, ISO 639-2 (e.g. "jpn")
    tags: string;
    genres: string;
    audio_languages: string;
    subtitles: string;
}

// Normalized domain form, produced by parseSonarrRadarrEnv from a
// RawWebhookPayload.
export interface WebhookPayload {
    path: string;
    source: MediaSource;
    seriesType?: "Anime" | "Daily" | "Standard"; // Sonarr only
    originalLanguage?: string; // Radarr only, ISO 639-2 (e.g. "jpn")
    genres: string[]; // split from '|'-delimited raw field
    tags: string[]; // includes "keep-multi" override tag when present
    audioLanguages: string[]; // SUMMARY ONLY — not stream indices, do not map from this
    subtitles: string[]; // same caveat as audioLanguages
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

// ── Spec compliance ──

export type ComplianceCheck =
    | "videoCodec"
    | "audioCodec"
    | "container"
    | "dynamicRange"
    | "audioChannels"
    | "bitrate";

export type AudioChannelGap = "none" | "missingStereo" | "missing51" | "missingBoth";

export interface ComplianceResult {
    compliant: boolean;
    failedChecks: ComplianceCheck[];
    targetBitrateKbps: number;
    audioChannelGap: AudioChannelGap;
}

export type ProcessingTier = "none" | "remux" | "audioReencode" | "fullReencode";

// ── Track selection ──

export interface TrackSelection {
    keepAudioLanguages: string[];
    keepSubtitles: boolean;
    keepSubtitleLanguages: string[];
    keepAllTracks: boolean; // set when "keep-multi" tag present — skips stripping entirely
}
