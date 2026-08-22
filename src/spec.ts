import type { ProbedFile, ProbedStream } from "./types";
import { TARGET_SPEC, CODEC_EFFICIENCY_FACTORS } from "./config";
import { match } from "ts-pattern";

// ===============================================
// TYPES
// ===============================================

type VideoProbe = {
    av1: boolean;
    sdr: boolean;
    overBudget: boolean; // true if br > 2500k
};

type AudioLayout = "stereo" | "5.1" | "other";

type LanguageAudioProbe =
    | { present: false }
    // streamIndex is the raw ffprobe stream index (not the output a:N
    // index) — required for -map, since language alone doesn't tell
    // ffmpeg which input stream to pull from when there are several.
    | { present: true; opus: boolean; layout: AudioLayout; streamIndex: number };

type ContainerProbe = {
    isWebm: boolean;
    hasIncompatibleStreams: boolean;
};

export type FullProbe = {
    video: VideoProbe;
    audio: {
        en: LanguageAudioProbe;
        ja: LanguageAudioProbe;
    };
    container: ContainerProbe;
};

// A single actionable step in the pipeline.
// `kind` lets you group/order steps later (e.g. all video steps before audio steps).
export type PipelineStep = {
    kind: "video" | "audio-en" | "audio-ja" | "container";
    description: string;
    args: () => string[];
    // Pre-`-i` flags (hwaccel/device setup) — only the video step ever sets
    // this. SDR re-encode, HDR re-encode, and a plain stream copy each need
    // a genuinely different hwaccel setup (see planVideo), so this can't be
    // a single fixed set of global flags in encode.ts anymore.
    globalArgs?: () => string[];
};

// ===============================================
// VIDEO PLANNER
// ===============================================

const VIDEO_ENCODE_BASE_ARGS = [
    "-c:v", "av1_nvenc", "-level", "4", "-preset", "p7", "-tune", "hq", "-rc", "vbr", "-cq", "22",
];

const RATE_CONTROL_TAIL_ARGS = ["-rc-lookahead", "120", "-spatial-aq", "1", "-temporal-aq", "1", "-multipass", "fullres"];

// No GPU decode/filter work happens on a pure stream copy, so no hwaccel
// setup is needed at all.
const COPY_GLOBAL_ARGS: string[] = [];

// SDR re-encode: plain CUDA hwaccel, matches cmds.js's fullEncodeSDRSurround/Stereo.
const SDR_REENCODE_GLOBAL_ARGS = ["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"];

// HDR re-encode: needs a Vulkan device for libplacebo's tonemapping filter —
// `-hwaccel_output_format cuda` is dropped here and `-strict unofficial` is
// added instead. Validated against cmds.js's fullEncodeHDRSurround/Stereo,
// which are commands Jordan has run successfully on real HDR content.
const HDR_REENCODE_GLOBAL_ARGS = [
    "-init_hw_device", "vulkan=vk,disable_multiplane=1",
    "-filter_hw_device", "vk",
    "-hwaccel", "cuda",
    "-strict", "unofficial",
];

const HDR_COLOR_TAG_ARGS = ["-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709"];

/**
 * SDR re-encode: scale_cuda with `format` omitted, so it passes through the
 * source's native CUDA pixel format (nv12/p010le) rather than forcing one —
 * this is the fix from the earlier jformat debugging session that avoids
 * ffmpeg inserting `auto_scale` and breaking the CPU<->CUDA surface bridging.
 * Matches cmds.js's fullEncodeSDRSurround/Stereo exactly.
 */
function buildSdrReencodeArgs(targetBitrateKbps: number): string[] {
    const maxrateKbps = targetBitrateKbps + 1000;
    return [
        "-map", "0:v:0",
        "-vf", "scale_cuda=w=min(iw\\,1920):h=-2:force_original_aspect_ratio=decrease",
        ...VIDEO_ENCODE_BASE_ARGS,
        "-b:v", `${targetBitrateKbps}k`,
        "-maxrate", `${maxrateKbps}k`,
        ...RATE_CONTROL_TAIL_ARGS,
    ];
}

/**
 * HDR→SDR tone-map + re-encode. Uses libplacebo over a Vulkan device, NOT
 * tonemap_cuda/scale_cuda — an earlier tonemap_cuda-based attempt here was
 * never validated and turned out to be the wrong approach entirely. This
 * matches cmds.js's fullEncodeHDRSurround/Stereo, which Jordan has
 * confirmed working against real HDR content on his hardware.
 */
function buildHdrReencodeArgs(targetBitrateKbps: number): string[] {
    const maxrateKbps = targetBitrateKbps + 1000;
    const filter =
        "hwupload=derive_device=vulkan,libplacebo=tonemapping=hable:peak_detect=true:gamut_mode=perceptual:colorspace=bt709:color_primaries=bt709:color_trc=bt709:format=yuv420p10le:w=min(iw\\,1920):h=-2,hwdownload,format=yuv420p10le";

    return [
        "-map", "0:v:0",
        "-vf", filter,
        "-c:v", "av1_nvenc", "-level", "4",
        "-pix_fmt", "yuv420p10le",
        "-preset", "p7", "-tune", "hq", "-rc", "vbr", "-cq", "22",
        "-b:v", `${targetBitrateKbps}k`,
        "-maxrate", `${maxrateKbps}k`,
        ...RATE_CONTROL_TAIL_ARGS,
        ...HDR_COLOR_TAG_ARGS,
    ];
}

function planVideo(probe: VideoProbe, targetBitrateKbps: number): PipelineStep {
    return match(probe)
        .with({ av1: true, sdr: true, overBudget: false }, (): PipelineStep => ({
            kind: "video",
            description: "No-op: already AV1/SDR/within bitrate — stream copy",
            args: () => ["-map", "0:v:0", "-c:v", "copy"],
            globalArgs: () => COPY_GLOBAL_ARGS,
        }))
        .with({ av1: true, sdr: true, overBudget: true }, (): PipelineStep => ({
            kind: "video",
            description: "Re-encode AV1→AV1: same codec, cap bitrate to target",
            args: () => buildSdrReencodeArgs(targetBitrateKbps),
            globalArgs: () => SDR_REENCODE_GLOBAL_ARGS,
        }))
        .with({ av1: true, sdr: false, overBudget: false }, (): PipelineStep => ({
            kind: "video",
            description: "Tone-map HDR→SDR (libplacebo/Vulkan), re-encode AV1",
            args: () => buildHdrReencodeArgs(targetBitrateKbps),
            globalArgs: () => HDR_REENCODE_GLOBAL_ARGS,
        }))
        .with({ av1: true, sdr: false, overBudget: true }, (): PipelineStep => ({
            kind: "video",
            description: "Tone-map HDR→SDR (libplacebo/Vulkan), re-encode AV1, cap bitrate to target",
            args: () => buildHdrReencodeArgs(targetBitrateKbps),
            globalArgs: () => HDR_REENCODE_GLOBAL_ARGS,
        }))
        .with({ av1: false, sdr: true, overBudget: false }, (): PipelineStep => ({
            kind: "video",
            description: "Transcode to AV1 (SDR source, bitrate already within cap)",
            args: () => buildSdrReencodeArgs(targetBitrateKbps),
            globalArgs: () => SDR_REENCODE_GLOBAL_ARGS,
        }))
        .with({ av1: false, sdr: true, overBudget: true }, (): PipelineStep => ({
            kind: "video",
            description: "Transcode to AV1, cap bitrate to target",
            args: () => buildSdrReencodeArgs(targetBitrateKbps),
            globalArgs: () => SDR_REENCODE_GLOBAL_ARGS,
        }))
        .with({ av1: false, sdr: false, overBudget: false }, (): PipelineStep => ({
            kind: "video",
            description: "Transcode to AV1, tone-map HDR→SDR (libplacebo/Vulkan)",
            args: () => buildHdrReencodeArgs(targetBitrateKbps),
            globalArgs: () => HDR_REENCODE_GLOBAL_ARGS,
        }))
        .with({ av1: false, sdr: false, overBudget: true }, (): PipelineStep => ({
            kind: "video",
            description: "Transcode to AV1, tone-map HDR→SDR (libplacebo/Vulkan), cap bitrate to target",
            args: () => buildHdrReencodeArgs(targetBitrateKbps),
            globalArgs: () => HDR_REENCODE_GLOBAL_ARGS,
        }))
        .exhaustive();
}

// ===============================================
// AUDIO PLANNER (per language)
// ===============================================

/**
 * Always produces BOTH a stereo and a 5.1 Opus output track for a present
 * language, mapping the same source stream twice. Whichever target layout
 * already matches the source (opus + exact channel layout) gets a literal
 * `-c:a copy`; the other gets a fresh Opus encode with the right -ac to
 * downmix/upmix it. If neither matches (wrong codec and/or non-standard
 * layout), both targets are re-encoded from the same source stream.
 */
function buildAudioTrackArgs(
    sourceStreamIndex: number,
    outputBaseIndex: number,
    langTag: "eng" | "jpn",
    sourceOpus: boolean,
    sourceLayout: AudioLayout,
): string[] {
    const surroundIndex = outputBaseIndex + 1;
    const canCopyStereo = sourceOpus && sourceLayout === "stereo";
    const canCopySurround = sourceOpus && sourceLayout === "5.1";

    return [
        "-map", `0:${sourceStreamIndex}`,
        `-c:a:${outputBaseIndex}`, canCopyStereo ? "copy" : "libopus",
        ...(canCopyStereo ? [] : [`-b:a:${outputBaseIndex}`, "160k", `-ac:a:${outputBaseIndex}`, "2"]),
        `-metadata:s:a:${outputBaseIndex}`, "title=Stereo",
        `-metadata:s:a:${outputBaseIndex}`, `language=${langTag}`,

        "-map", `0:${sourceStreamIndex}`,
        `-c:a:${surroundIndex}`, canCopySurround ? "copy" : "libopus",
        ...(canCopySurround ? [] : [`-b:a:${surroundIndex}`, "256k", `-ac:a:${surroundIndex}`, "6"]),
        `-metadata:s:a:${surroundIndex}`, "title=5.1 Surround",
        `-metadata:s:a:${surroundIndex}`, `language=${langTag}`,
    ];
}

/**
 * `outputBaseIndex` is the a:N index this language's STEREO track lands on
 * in the final output (its 5.1 track always follows immediately after, at
 * outputBaseIndex + 1). Caller (buildPipeline) is responsible for handing
 * out non-overlapping base indices across en/ja in the same order their
 * -map calls will appear in the assembled command.
 *
 * "present: false" → empty args (no fallback): per the current
 * track-selection rule, a missing language is simply not included in the
 * output, it doesn't get substituted with anything else.
 */
function planLanguageAudio(probe: LanguageAudioProbe, lang: "en" | "ja", outputBaseIndex: number): PipelineStep {
    const kind = lang === "en" ? "audio-en" : "audio-ja";
    const langTag: "eng" | "jpn" = lang === "en" ? "eng" : "jpn";

    return match(probe)
        .with({ present: false }, (): PipelineStep => ({
            kind,
            description: `${lang}: no track present — skip (no fallback)`,
            args: () => [],
        }))
        .with({ present: true, opus: true, layout: "stereo" }, (m): PipelineStep => ({
            kind,
            description: `${lang}: source is Opus stereo — copy stereo, encode a 5.1 upmix`,
            args: () => buildAudioTrackArgs(m.streamIndex, outputBaseIndex, langTag, m.opus, m.layout),
        }))
        .with({ present: true, opus: true, layout: "5.1" }, (m): PipelineStep => ({
            kind,
            description: `${lang}: source is Opus 5.1 — copy 5.1, encode a stereo downmix`,
            args: () => buildAudioTrackArgs(m.streamIndex, outputBaseIndex, langTag, m.opus, m.layout),
        }))
        .with({ present: true, opus: true, layout: "other" }, (m): PipelineStep => ({
            kind,
            description: `${lang}: source is Opus but non-standard layout — encode both stereo and 5.1`,
            args: () => buildAudioTrackArgs(m.streamIndex, outputBaseIndex, langTag, m.opus, m.layout),
        }))
        .with({ present: true, opus: false, layout: "stereo" }, (m): PipelineStep => ({
            kind,
            description: `${lang}: encode to Opus stereo, plus a 5.1 upmix`,
            args: () => buildAudioTrackArgs(m.streamIndex, outputBaseIndex, langTag, m.opus, m.layout),
        }))
        .with({ present: true, opus: false, layout: "5.1" }, (m): PipelineStep => ({
            kind,
            description: `${lang}: encode to Opus 5.1, plus a stereo downmix`,
            args: () => buildAudioTrackArgs(m.streamIndex, outputBaseIndex, langTag, m.opus, m.layout),
        }))
        .with({ present: true, opus: false, layout: "other" }, (m): PipelineStep => ({
            kind,
            description: `${lang}: non-standard layout — encode both stereo and 5.1 from source`,
            args: () => buildAudioTrackArgs(m.streamIndex, outputBaseIndex, langTag, m.opus, m.layout),
        }))
        .exhaustive();
}

// ===============================================
// CONTAINER PLANNER
// ===============================================

/**
 * No branch needs container-specific ffmpeg args right now: video and
 * audio steps already build an explicit -map list (video stream + only
 * the present en/ja audio streams), which excludes subtitles, attachments,
 * and data streams without any extra flags here. This stays purely for
 * description/logging until there's a real container-level decision to
 * make (e.g. explicit disposition flags, chapter handling).
 */
function planContainer(probe: ContainerProbe): PipelineStep {
    return match(probe)
        .with({ isWebm: true, hasIncompatibleStreams: false }, (): PipelineStep => ({
            kind: "container",
            description: "Already webm, no incompatible streams",
            args: () => [],
        }))
        .with({ isWebm: true, hasIncompatibleStreams: true }, (): PipelineStep => ({
            kind: "container",
            description: "Already webm; incompatible streams excluded via explicit -map",
            args: () => [],
        }))
        .with({ isWebm: false, hasIncompatibleStreams: false }, (): PipelineStep => ({
            kind: "container",
            description: "Remuxing into webm, no incompatible streams",
            args: () => [],
        }))
        .with({ isWebm: false, hasIncompatibleStreams: true }, (): PipelineStep => ({
            kind: "container",
            description: "Remuxing into webm; incompatible streams excluded via explicit -map",
            args: () => [],
        }))
        .exhaustive();
}

// ===============================================
// PIPELINE ORCHESTRATOR
// ===============================================

/**
 * Marks the very first output audio track as the player's default and every
 * other track `none` — matches cmds.js's `-disposition:a:0 default
 * -disposition:a:1 none` pattern, extended to however many tracks this
 * file ends up with (up to 4, with dual-language + stereo/5.1 pairs).
 */
function buildDispositionArgs(totalAudioTracks: number): string[] {
    if (totalAudioTracks === 0) return [];
    const args: string[] = ["-disposition:a:0", "default"];
    for (let i = 1; i < totalAudioTracks; i++) {
        args.push(`-disposition:a:${i}`, "none");
    }
    return args;
}

/**
 * Produces one PipelineStep per category. Assigns each present language's
 * output audio base index (0, 2, 4...) in en-then-ja order, matching the
 * order their -map calls end up in once flattened — this is what makes
 * ffmpeg's own a:0/a:1/a:2/a:3 numbering line up correctly. A trailing
 * disposition step marks the first resulting audio track as default.
 *
 * TODO: if neither en nor ja audio is present, the output currently ends
 * up with zero audio tracks. Decide a fallback (e.g. keep whatever
 * language IS available) rather than shipping a silent file — flagging
 * here rather than guessing, since this should be a deliberate call.
 */
export function buildPipeline(probe: FullProbe, targetBitrateKbps: number): PipelineStep[] {
    let nextAudioOutputIndex = 0;

    const videoStep = planVideo(probe.video, targetBitrateKbps);

    const enStep = planLanguageAudio(probe.audio.en, "en", nextAudioOutputIndex);
    if (probe.audio.en.present) nextAudioOutputIndex += 2;

    const jaStep = planLanguageAudio(probe.audio.ja, "ja", nextAudioOutputIndex);
    if (probe.audio.ja.present) nextAudioOutputIndex += 2;

    const containerStep = planContainer(probe.container);

    const totalAudioTracks = nextAudioOutputIndex;
    const dispositionStep: PipelineStep = {
        kind: "container",
        description:
            totalAudioTracks > 0
                ? `Mark a:0 as the default audio track, ${totalAudioTracks - 1} other(s) as none`
                : "No audio tracks present — no disposition flags to set",
        args: () => buildDispositionArgs(totalAudioTracks),
    };

    return [videoStep, enStep, jaStep, containerStep, dispositionStep];
}

/** Concatenates every step's args in order — this is the full instruction set for one ffmpeg invocation. */
export function flattenPipelineArgs(steps: PipelineStep[]): string[] {
    return steps.flatMap((step) => step.args());
}

/**
 * Pulls out the video step's pre-`-i` hwaccel/device flags (only the video
 * step ever sets globalArgs). These have to be assembled separately from
 * flattenPipelineArgs's output because they belong *before* the input file
 * on the command line, not after it with everything else.
 */
export function flattenGlobalArgs(steps: PipelineStep[]): string[] {
    return steps.flatMap((step) => step.globalArgs?.() ?? []);
}

// ===============================================
// PROBE → FullProbe
// ===============================================

const HDR_COLOR_TRANSFERS = ["smpte2084", "arib-std-b67"];

function isHdrTransfer(colorTransfer?: string): boolean {
    if (!colorTransfer) return false;
    return HDR_COLOR_TRANSFERS.includes(colorTransfer.toLowerCase());
}

function classifyLayout(stream: ProbedStream): AudioLayout {
    if (stream.channels === 2) return "stereo";
    if (stream.channels === 6) return "5.1";
    return "other";
}

function probeLanguageAudio(probed: ProbedFile, langCode: "eng" | "jpn"): LanguageAudioProbe {
    const stream = probed.streams.find((s) => s.codecType === "audio" && s.language === langCode);
    if (!stream) return { present: false };
    return {
        present: true,
        opus: stream.codecName === "opus",
        layout: classifyLayout(stream),
        streamIndex: stream.index,
    };
}

function hasIncompatibleStreams(probed: ProbedFile): boolean {
    // Informational only right now — see planContainer's comment for why
    // this doesn't currently change any args() output.
    return probed.streams.some((s) => s.codecType !== "video" && s.codecType !== "audio");
}

/**
 * Converts raw ffprobe output into the FullProbe shape the planner above
 * consumes. Throws if there's no video stream at all — that's not a
 * recoverable compliance failure, it means probeFile was pointed at
 * something that isn't a video file.
 */
export function buildFullProbe(probed: ProbedFile): FullProbe {
    const videoStream = probed.streams.find((s) => s.codecType === "video");
    if (!videoStream) {
        throw new Error(`no video stream found in ${probed.path}`);
    }

    return {
        video: {
            av1: videoStream.codecName === "av1",
            sdr: !isHdrTransfer(probed.colorTransfer),
            overBudget: probed.bitrateKbps > TARGET_SPEC.bitrateCeilingKbps,
        },
        audio: {
            en: probeLanguageAudio(probed, "eng"),
            ja: probeLanguageAudio(probed, "jpn"),
        },
        container: {
            isWebm: (probed.formatName ?? "").toLowerCase().includes("webm"),
            hasIncompatibleStreams: hasIncompatibleStreams(probed),
        },
    };
}

/**
 * target_bitrate = min(ceiling, round(source_bitrate * efficiency_factor)),
 * floored at TARGET_SPEC.bitrateFloorKbps. Efficiency factor comes from
 * CODEC_EFFICIENCY_FACTORS by source codec name, falling back to 1.0
 * (ceiling-only, no efficiency credit) for unrecognized codecs.
 */
export function computeTargetBitrateKbps(sourceBitrateKbps: number, sourceCodec: string): number {
    const factor = CODEC_EFFICIENCY_FACTORS[sourceCodec.toLowerCase()] ?? 1.0;
    const scaled = Math.round(sourceBitrateKbps * factor);
    const capped = Math.min(scaled, TARGET_SPEC.bitrateCeilingKbps);
    return Math.max(capped, TARGET_SPEC.bitrateFloorKbps);
}

// ===============================================
// MANUAL TESTING — only runs via `bun run src/spec.ts` directly, never on
// import (so pipeline.ts importing this module doesn't spam stdout).
// ===============================================

if (import.meta.main) {
    const exampleProbe: FullProbe = {
        video: { av1: false, sdr: true, overBudget: true },
        audio: {
            en: { present: true, opus: false, layout: "5.1", streamIndex: 1 },
            ja: { present: true, opus: true, layout: "stereo", streamIndex: 2 },
        },
        container: { isWebm: false, hasIncompatibleStreams: true },
    };

    const targetBitrateKbps = computeTargetBitrateKbps(6000, "h264");
    const plan = buildPipeline(exampleProbe, targetBitrateKbps);

    plan.forEach((step) => {
        console.log(`[${step.kind}] ${step.description}`);
        console.log("   ", step.args().join(" "));
    });
}
