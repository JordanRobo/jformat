import type { ProbedFile, ProbedStream, ComplianceResult, AudioChannelGap } from "./types";
import { match, Pattern } from "ts-pattern";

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
    | { present: true; opus: boolean; layout: AudioLayout };

type ContainerProbe = {
    isWebm: boolean;
    hasIncompatibleStreams: boolean;
};

type FullProbe = {
    video: VideoProbe;
    audio: {
        en: LanguageAudioProbe;
        ja: LanguageAudioProbe;
    };
    container: ContainerProbe;
};

// A single actionable step in the pipeline.
// `kind` lets you group/order steps later (e.g. all video steps before audio steps).
// `args` is where you'll build the actual ffmpeg arguments once the functions exist.
type PipelineStep = {
    kind: "video" | "audio-en" | "audio-ja" | "container";
    description: string;
    args: () => string[]; // TODO: implement per-step
};

// ===============================================
// VIDEO PLANNER
// ===============================================

function planVideo(probe: VideoProbe): PipelineStep {
    return match(probe)
        .with({ av1: true, sdr: true, overBudget: false }, (): PipelineStep => ({
            kind: "video",
            description: "No-op: already AV1/SDR/within bitrate — copy or skip",
            args: () => { throw new Error("TODO: implement copyVideo()"); },
        }))
        .with({ av1: true, sdr: true, overBudget: true }, (): PipelineStep => ({
            kind: "video",
            description: "Re-encode AV1→AV1: same codec, cap bitrate to 2500k",
            args: () => { throw new Error("TODO: implement reencodeAv1CapBitrate()"); },
        }))
        .with({ av1: true, sdr: false, overBudget: false }, (): PipelineStep => ({
            kind: "video",
            description: "Tone-map HDR→SDR, re-encode AV1 (bitrate already within cap)",
            args: () => { throw new Error("TODO: implement toneMapReencodeAv1()"); },
        }))
        .with({ av1: true, sdr: false, overBudget: true }, (): PipelineStep => ({
            kind: "video",
            description: "Tone-map HDR→SDR, re-encode AV1, cap bitrate to 2500k",
            args: () => { throw new Error("TODO: implement toneMapReencodeAv1CapBitrate()"); },
        }))
        .with({ av1: false, sdr: true, overBudget: false }, (): PipelineStep => ({
            kind: "video",
            description: "Transcode to AV1 (SDR source, bitrate already within cap)",
            args: () => { throw new Error("TODO: implement transcodeToAv1()"); },
        }))
        .with({ av1: false, sdr: true, overBudget: true }, (): PipelineStep => ({
            kind: "video",
            description: "Transcode to AV1, cap bitrate to 2500k",
            args: () => { throw new Error("TODO: implement transcodeToAv1CapBitrate()"); },
        }))
        .with({ av1: false, sdr: false, overBudget: false }, (): PipelineStep => ({
            kind: "video",
            description: "Transcode to AV1, tone-map HDR→SDR (bitrate already within cap)",
            args: () => { throw new Error("TODO: implement transcodeToAv1ToneMap()"); },
        }))
        .with({ av1: false, sdr: false, overBudget: true }, (): PipelineStep => ({
            kind: "video",
            description: "Transcode to AV1, tone-map HDR→SDR, cap bitrate to 2500k",
            args: () => { throw new Error("TODO: implement transcodeToAv1ToneMapCapBitrate()"); },
        }))
        .exhaustive();
}

// ===============================================
// AUDIO PLANNER (per language)
// ===============================================

function planLanguageAudio(
    probe: LanguageAudioProbe,
    lang: "en" | "ja"
): PipelineStep {
    const kind = lang === "en" ? "audio-en" : "audio-ja";

    return match(probe)
        .with({ present: false }, (): PipelineStep => ({
            kind,
            description: `${lang}: no track present — skip or flag for fallback`,
            args: () => { throw new Error("TODO: implement handleMissingLanguage()"); },
        }))
        .with({ present: true, opus: true, layout: "stereo" }, (): PipelineStep => ({
            kind,
            description: `${lang}: already Opus stereo — copy`,
            args: () => { throw new Error("TODO: implement copyAudioTrack()"); },
        }))
        .with({ present: true, opus: true, layout: "5.1" }, (): PipelineStep => ({
            kind,
            description: `${lang}: already Opus 5.1 — copy (optionally also downmix a stereo copy)`,
            args: () => { throw new Error("TODO: implement copyAudioTrackWithOptionalDownmix()"); },
        }))
        .with({ present: true, opus: true, layout: "other" }, (): PipelineStep => ({
            kind,
            description: `${lang}: already Opus but non-standard layout — remap/downmix before finalizing`,
            args: () => { throw new Error("TODO: implement remapNonStandardOpusLayout()"); },
        }))
        .with({ present: true, opus: false, layout: "stereo" }, (): PipelineStep => ({
            kind,
            description: `${lang}: re-encode to Opus stereo`,
            args: () => { throw new Error("TODO: implement encodeOpusStereo()"); },
        }))
        .with({ present: true, opus: false, layout: "5.1" }, (): PipelineStep => ({
            kind,
            description: `${lang}: re-encode to Opus 5.1 (optionally also downmix a stereo copy)`,
            args: () => { throw new Error("TODO: implement encodeOpus51WithOptionalDownmix()"); },
        }))
        .with({ present: true, opus: false, layout: "other" }, (): PipelineStep => ({
            kind,
            description: `${lang}: non-standard layout — remap/downmix, then re-encode to Opus`,
            args: () => { throw new Error("TODO: implement remapAndEncodeOpus()"); },
        }))
        .exhaustive();
}

// ===============================================
// CONTAINER PLANNER
// ===============================================

function planContainer(probe: ContainerProbe): PipelineStep {
    return match(probe)
        .with({ isWebm: true, hasIncompatibleStreams: false }, (): PipelineStep => ({
            kind: "container",
            description: "Already webm, no incompatible streams — no remux needed",
            args: () => { throw new Error("TODO: implement noopContainer()"); },
        }))
        .with({ isWebm: true, hasIncompatibleStreams: true }, (): PipelineStep => ({
            kind: "container",
            description: "Already webm, but has incompatible streams — strip them via explicit mapping",
            args: () => { throw new Error("TODO: implement stripIncompatibleStreams()"); },
        }))
        .with({ isWebm: false, hasIncompatibleStreams: false }, (): PipelineStep => ({
            kind: "container",
            description: "Not webm, no incompatible streams — straightforward remux/transcode into webm",
            args: () => { throw new Error("TODO: implement remuxToWebm()"); },
        }))
        .with({ isWebm: false, hasIncompatibleStreams: true }, (): PipelineStep => ({
            kind: "container",
            description: "Not webm, has incompatible streams — remux/transcode into webm with explicit stream mapping to drop them",
            args: () => { throw new Error("TODO: implement remuxToWebmStripStreams()"); },
        }))
        .exhaustive();
}

// ===============================================
// PIPELINE ORCHESTRATOR
// ===============================================

function buildPipeline(probe: FullProbe): PipelineStep[] {
    const steps: PipelineStep[] = [
        planVideo(probe.video),
        planLanguageAudio(probe.audio.en, "en"),
        planLanguageAudio(probe.audio.ja, "ja"),
        planContainer(probe.container),
    ];

    return steps;
}

// ===============================================
// EXAMPLE USAGE
// ===============================================

const exampleProbe: FullProbe = {
    video: { av1: false, sdr: true, overBudget: true },
    audio: {
        en: { present: true, opus: false, layout: "5.1" },
        ja: { present: true, opus: true, layout: "stereo" },
    },
    container: { isWebm: false, hasIncompatibleStreams: true },
};

const plan = buildPipeline(exampleProbe);

plan.forEach((step) => {
    console.log(`[${step.kind}] ${step.description}`);
});

// Later, once args() is implemented per step, you'd do something like:
// const allArgs = plan.flatMap((step) => step.args());
// then merge into a single ffmpeg invocation (-i input, ...allArgs, output.webm)

/**
 * target_bitrate = min(ceiling, round(source_bitrate * efficiency_factor)),
 * floored at bitrateFloorKbps. Looks up the efficiency factor from
 * CODEC_EFFICIENCY_FACTORS by source codec name (falls back to 1.0 —
 * i.e. ceiling-only — for unrecognized codecs).
 *
 * TODO: implement.
 */
export function computeTargetBitrateKbps(sourceBitrateKbps: number, sourceCodec: string): number {
    throw new Error("not implemented");
}

/**
 * Inspects audio streams for presence of a stereo track and a 5.1 track.
 * Spec requires BOTH to be present, not either/or.
 *
 * TODO: implement — classify by channels/channelLayout (2ch stereo vs
 * 6ch 5.1), return which combination is missing.
 */
export function checkAudioChannels(streams: ProbedStream[]): AudioChannelGap {
    throw new Error("not implemented");
}

/**
 * Runs all six compliance checks (videoCodec, audioCodec, container,
 * dynamicRange, audioChannels, bitrate) against a probed file and returns
 * which ones failed, plus the computed target bitrate and channel gap for
 * downstream tier/encode decisions.
 *
 * Bitrate check: pass if within TARGET_SPEC.bitrateToleranceRatio of
 * computeTargetBitrateKbps(...), not literal equality to the ceiling.
 *
 * TODO: implement.
 */
export function checkCompliance(probed: ProbedFile): ComplianceResult {
    throw new Error("not implemented");
}
