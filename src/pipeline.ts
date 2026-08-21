import { rename, unlink } from "node:fs/promises";
import { basename } from "node:path";
import type { FfmpegResult } from "./encode";
import type { WebhookPayload } from "./types";
import { probeFile } from "./probe";
import { checkCompliance } from "./spec";
import { determineTier } from "./tiers";
import { selectTracks } from "./tracks";
import { runRemuxTier, runAudioReencodeTier, runFullReencodeTier } from "./encode";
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
 * End-to-end handling of a single imported file. Always encodes to a
 * `<final>.tmp` path first (ffmpeg can't safely read and write the same
 * file, and it keeps a half-written file from ever being picked up by
 * rsync), then atomically renames into place, then removes the raw source.
 *
 * On ffmpeg failure: temp file is cleaned up, raw source is left untouched
 * so nothing is lost and Sonarr/Radarr's import record stays valid.
 */
export async function processFile(payload: WebhookPayload): Promise<void> {
    const probed = await probeFile(payload.path);
    const compliance = checkCompliance(probed);
    const tier = determineTier(compliance);

    if (tier === "none") {
        logger.info("already compliant, skipping", { path: payload.path });
        return;
    }

    const selection = selectTracks(payload, probed);
    const finalPath = computeOutputPath(payload.path);
    const tempPath = `${finalPath}.tmp`;

    let result: FfmpegResult;
    switch (tier) {
        case "remux":
            result = await runRemuxTier(payload.path, tempPath, selection, probed);
            break;
        case "audioReencode":
            result = await runAudioReencodeTier(payload.path, tempPath, selection, compliance.audioChannelGap, probed);
            break;
        case "fullReencode":
            result = await runFullReencodeTier(
                payload.path,
                tempPath,
                selection,
                compliance.targetBitrateKbps,
                probed,
                deriveTitleFromPath(payload.path),
            );
            break;
    }

    if (!result.success) {
        logger.error("ffmpeg failed, leaving source untouched", { path: payload.path, stderr: result.stderr });
        await unlink(tempPath).catch(() => { });
        return;
    }

    await rename(tempPath, finalPath);
    await replaceSourceWithOutput(payload.path, finalPath);
    logger.info("encode complete", { path: payload.path, finalPath, tier });
}
