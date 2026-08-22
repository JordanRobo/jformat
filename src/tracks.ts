import type { ProbedFile, ProbedStream } from "./types";

/**
 * Codec names ffprobe reports for text-based subtitle formats that ffmpeg
 * can losslessly convert to SRT via `-c:s srt`. PGS (`hdmv_pgs_subtitle`)
 * and other image-based subtitle formats are NOT included here — there's
 * no text to extract, only a subtitle picture per frame — so they're
 * skipped entirely per the track-selection rule.
 */
const TEXT_SUBTITLE_CODECS = new Set(["subrip", "srt", "ass", "ssa"]);

export interface SubtitleExtraction {
	streamIndex: number;
}

/**
 * Picks the English text-based subtitle stream (if any) to extract into a
 * sidecar .en.srt file. Only ffprobe's authoritative stream data is used
 * here — never the webhook payload's `subtitles` summary field, for the
 * same reason audio stream mapping never uses `audio_languages`.
 *
 * Rule: English only, text-based codecs only (SRT/ASS/SSA — PGS and other
 * image-based subtitle streams are skipped, they can't convert to text).
 * If more than one qualifying stream exists, the lowest-index one wins;
 * ffprobe doesn't give a reliable "forced"/"default" signal to prefer
 * from, and lowest-index is simple, deterministic, and matches how these
 * are usually authored (main subtitle track first).
 */
export function resolveSubtitleExtraction(probed: ProbedFile): SubtitleExtraction | null {
	const candidates = probed.streams.filter(
		(s): s is ProbedStream =>
			s.codecType === "subtitle" &&
			s.language === "eng" &&
			TEXT_SUBTITLE_CODECS.has(s.codecName.toLowerCase()),
	);

	if (candidates.length === 0) return null;

	const chosen = candidates.reduce((a, b) => (a.index < b.index ? a : b));
	return { streamIndex: chosen.index };
}
