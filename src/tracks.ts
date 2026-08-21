import type { WebhookPayload, ProbedFile, TrackSelection } from "./types";

/**
 * Sonarr: seriesType === "Anime".
 * Radarr: originalLanguage in ["ja", "jpn"] AND "Animation" in genres.
 *
 * TODO: implement — this is the first-pass rule from the webhook script;
 * refining edge cases (mixed-language dubs, co-productions) is fair game.
 */
export function isAnime(payload: WebhookPayload): boolean {
    throw new Error("not implemented");
}

/**
 * Resolves the webhook's coarse routing (anime vs not, keep-multi tag)
 * into a TrackSelection. Does NOT resolve to stream indices — that's
 * resolveStreamMapping's job, using the ffprobe-precise data in `probed`.
 *
 * Current first-pass rules (from the webhook's original logic):
 *   - anime            → keep Japanese audio + English subs
 *   - not anime         → keep English audio, drop subtitles
 *   - "keep-multi" tag  → keepAllTracks = true, skip stripping entirely
 *
 * TODO: implement, and consider refining: dubs, forced subtitles,
 * multiple English variants (US/UK/AU tagged separately by some releases).
 */
export function selectTracks(payload: WebhookPayload, probed: ProbedFile): TrackSelection {
    throw new Error("not implemented");
}

/**
 * Converts a TrackSelection (language-level intent) into concrete ffprobe
 * stream indices to pass to ffmpeg's -map. This is the piece that MUST use
 * `probed` (ffprobe output), not payload.audioLanguages/subtitles, since
 * those are human-readable summaries and not reliably index-mappable.
 *
 * TODO: implement.
 */
export function resolveStreamMapping(selection: TrackSelection, probed: ProbedFile): number[] {
    throw new Error("not implemented");
}
