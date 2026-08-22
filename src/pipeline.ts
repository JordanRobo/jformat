import { rename, unlink } from "node:fs/promises";
import { basename } from "node:path";
import type { WebhookPayload } from "./types";
import { probeFile } from "./probe";
import { buildFullProbe, buildPipeline, flattenPipelineArgs, flattenGlobalArgs, computeTargetBitrateKbps } from "./spec";
import { resolveSubtitleExtraction } from "./tracks";
import { runEncode, runSubtitleExtraction } from "./encode";
import { logger } from "./logger";

/**
 * Same directory/basename as input, extension swapped to .webm.
 * e.g. backups/media/movies/Foo (2020)/Foo (2020).mkv
 *   →  backups/media/movies/Foo (2020)/Foo (2020).webm
 */
export function computeOutputPath(inputPath: string): string {
	const lastDot = inputPath.lastIndexOf(".");
	const base = lastDot === -1 ? inputPath : inputPath.slice(0, lastDot);
	return `${base}.webm`;
}

/**
 * ffmpeg's -metadata title isn't carried anywhere in the webhook payload
 * (Sonarr/Radarr's custom-script env vars give us path/tags/genres/etc,
 * not a clean title) — derive it from the filename, which Sonarr/Radarr
 * both name descriptively (e.g. "Foo (2020).mkv", "Show - S01E01 - Ep.mkv").
 *
 * TODO: revisit if this is too crude for TV episode filenames — may want
 * to keep the season/episode part rather than just the basename.
 */
export function deriveTitleFromPath(inputPath: string): string {
	const name = basename(inputPath);
	const lastDot = name.lastIndexOf(".");
	return lastDot === -1 ? name : name.slice(0, lastDot);
}

/**
 * Same directory/basename as the final .webm output, with a `.en.srt`
 * extension — e.g. Foo (2020).webm → Foo (2020).en.srt. This is the
 * naming convention Jellyfin's external-subtitle auto-pickup expects
 * (matching basename + language code, next to the video file).
 */
export function computeSidecarSubtitlePath(finalPath: string): string {
	const lastDot = finalPath.lastIndexOf(".");
	const base = lastDot === -1 ? finalPath : finalPath.slice(0, lastDot);
	return `${base}.en.srt`;
}

/**
 * Encode-in-place: once the encoded file is at `outputPath`, remove the raw
 * source if it's a different file, so only the final encoded file remains
 * in the directory before the next rsync tick. No-op if source and output
 * already resolve to the same path (nothing to clean up).
 *
 * Note (Sonarr/Radarr-side, not fixable here): their DB still points at the
 * original filename. If this rename/delete changes the extension, their
 * own disk-scan tasks may flag the item as missing — mitigate by disabling
 * that scan or unmonitoring the item after import.
 */
export async function replaceSourceWithOutput(sourcePath: string, outputPath: string): Promise<void> {
	if (sourcePath === outputPath) return;
	await unlink(sourcePath);
	logger.info("removed raw source after successful encode", { sourcePath, outputPath });
}

/**
 * End-to-end handling of a single imported file. Probes the file, builds a
 * per-category plan (video/audio-en/audio-ja/container — see spec.ts) that
 * handles whatever specific combination of non-compliance this file has,
 * flattens it into one ffmpeg invocation, encodes to a `<final>.tmp` path
 * first (ffmpeg can't safely read and write the same file, and it keeps a
 * half-written file from ever being picked up by rsync), then atomically
 * renames into place and removes the raw source.
 *
 * Unlike the old fixed-tier system, there's currently no "fully compliant,
 * skip encoding entirely" fast path — track selection (dropping audio
 * languages we don't want) generally still requires a remux even when
 * codecs already match, so plan steps end up all-copy rather than the file
 * being skipped outright. A no-op-detection + hardlink shortcut would be a
 * reasonable future optimization if re-encoding already-compliant files
 * turns out to be a meaningful chunk of load.
 *
 * On ffmpeg failure: processFile throws (after cleaning up the temp file,
 * leaving the raw source untouched) so callers — specifically worker.ts —
 * can tell a failed encode apart from a successful one.
 */
export async function processFile(payload: WebhookPayload): Promise<void> {
	const probed = await probeFile(payload.path);
	const fullProbe = buildFullProbe(probed);

	const videoStream = probed.streams.find((s) => s.codecType === "video");
	const targetBitrateKbps = computeTargetBitrateKbps(probed.bitrateKbps, videoStream?.codecName ?? "");

	const plan = buildPipeline(fullProbe, targetBitrateKbps);
	const planArgs = flattenPipelineArgs(plan);
	const globalArgs = flattenGlobalArgs(plan);

	const finalPath = computeOutputPath(payload.path);
	const tempPath = `${finalPath}.tmp`;
	const title = deriveTitleFromPath(payload.path);
	const comment = fullProbe.video.sdr ? "AV1 encode - 1080p Full HD" : "AV1 encode - 1080p Full HD (HDR→SDR tone-mapped)";

	const result = await runEncode(payload.path, tempPath, globalArgs, planArgs, title, comment);

	if (!result.success) {
		logger.error("ffmpeg failed, leaving source untouched", { path: payload.path, stderr: result.stderr });
		await unlink(tempPath).catch(() => { });
		throw new Error(`ffmpeg failed for ${payload.path}: ${result.stderr.slice(0, 500)}`);
	}

	await rename(tempPath, finalPath);

	// Subtitle extraction is a second, independent ffmpeg call reading the
	// ORIGINAL source (subtitles are never -map'd into the .webm — see
	// spec.ts's planContainer). It MUST run before replaceSourceWithOutput
	// deletes payload.path below. A failure here is logged and swallowed,
	// not thrown: the main encode already succeeded and is safely in
	// place, and a missing sidecar is a far smaller loss than treating the
	// whole item as failed over it.
	const subtitleSelection = resolveSubtitleExtraction(probed);
	if (subtitleSelection) {
		const srtPath = computeSidecarSubtitlePath(finalPath);
		const subResult = await runSubtitleExtraction(payload.path, subtitleSelection.streamIndex, srtPath);
		if (subResult.success) {
			logger.info("subtitle sidecar extracted", { path: payload.path, srtPath });
		} else {
			logger.warn("subtitle extraction failed, continuing without sidecar", {
				path: payload.path,
				stderr: subResult.stderr,
			});
		}
	}

	await replaceSourceWithOutput(payload.path, finalPath);
	logger.info("encode complete", {
		path: payload.path,
		finalPath,
		steps: plan.map((s) => s.description),
	});
}
