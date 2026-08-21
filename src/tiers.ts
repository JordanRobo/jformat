import type { ComplianceCheck, ComplianceResult, ProcessingTier } from "./types";

// Any failure in these forces a full GPU re-encode — they're all properties
// of the video stream itself (codec, dynamic range, bitrate), which can
// only be fixed by actually re-encoding the video, not by remuxing or
// touching audio tracks.
const VIDEO_STREAM_CHECKS: ComplianceCheck[] = ["videoCodec", "dynamicRange", "bitrate"];

// Audio-only properties — fixable by an audio-only re-encode (no NVENC
// needed, video stream is left as a stream copy).
const AUDIO_ONLY_CHECKS: ComplianceCheck[] = ["audioCodec", "audioChannels"];

/**
 * Picks the cheapest tier that fixes whatever's non-compliant:
 *
 *   1. none            — fully compliant already
 *   2. fullReencode     — ANY of videoCodec/dynamicRange/bitrate failed.
 *                         These are video-stream properties, so they take
 *                         precedence over everything else regardless of
 *                         what else also failed.
 *   3. audioReencode     — no video-stream failures, but audioCodec and/or
 *                          audioChannels failed. Handles all three
 *                          audioChannelGap cases via encode.ts.
 *   4. remux               — only `container` failed (stream copy into WebM).
 */
export function determineTier(compliance: ComplianceResult): ProcessingTier {
    if (compliance.compliant) return "none";

    const failed = new Set(compliance.failedChecks);

    if (VIDEO_STREAM_CHECKS.some((check) => failed.has(check))) {
        return "fullReencode";
    }

    if (AUDIO_ONLY_CHECKS.some((check) => failed.has(check))) {
        return "audioReencode";
    }

    // Only "container" left as a possible failure at this point.
    return "remux";
}
