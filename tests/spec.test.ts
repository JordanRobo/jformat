import { describe, test, expect } from "bun:test";
import { parseFfprobeOutput } from "../src/probe";
import { buildFullProbe, buildPipeline, flattenPipelineArgs, computeTargetBitrateKbps } from "../src/spec";

// ── fixtures ──
// Built the same way tests/probe.test.ts does: hand-written ffprobe-shaped
// JSON run through the real parser, so these exercise buildFullProbe
// against actually-shaped ProbedFile data, not hand-rolled shortcuts.

function ffprobeJson(opts: {
    formatName: string;
    videoCodec: string;
    colorTransfer?: string;
    videoBitRate?: string;
    audio: Array<{ codec: string; lang: string; channels: number; layout: string }>;
    extraStreams?: any[];
}): string {
    return JSON.stringify({
        format: {
            filename: "/media/movies/Example (2020)/Example (2020).mkv",
            format_name: opts.formatName,
            bit_rate: "9999999", // deliberately different from video bit_rate, to confirm video's own is preferred
        },
        streams: [
            {
                index: 0,
                codec_type: "video",
                codec_name: opts.videoCodec,
                bit_rate: opts.videoBitRate,
                color_transfer: opts.colorTransfer,
            },
            ...opts.audio.map((a, i) => ({
                index: i + 1,
                codec_type: "audio",
                codec_name: a.codec,
                channels: a.channels,
                channel_layout: a.layout,
                tags: { language: a.lang },
            })),
            ...(opts.extraStreams ?? []),
        ],
    });
}

const COMPLIANT_AV1_SDR_DUAL_LANG = ffprobeJson({
    formatName: "matroska,webm",
    videoCodec: "av1",
    colorTransfer: "bt709",
    videoBitRate: "2000000", // 2000 kbps, under the 2500k ceiling
    audio: [
        { codec: "opus", lang: "eng", channels: 6, layout: "5.1" },
        { codec: "opus", lang: "jpn", channels: 2, layout: "stereo" },
    ],
});

const HDR_H264_OVER_BUDGET_ENG_ONLY = ffprobeJson({
    formatName: "matroska,webm",
    videoCodec: "h264",
    colorTransfer: "smpte2084", // HDR10 PQ
    videoBitRate: "9000000", // 9000 kbps, over the 2500k ceiling
    audio: [{ codec: "aac", lang: "eng", channels: 2, layout: "stereo" }],
});

const HLG_AV1_NO_TARGET_LANGUAGE = ffprobeJson({
    formatName: "matroska,webm",
    videoCodec: "av1",
    colorTransfer: "arib-std-b67", // HLG
    videoBitRate: "2000000",
    audio: [{ codec: "aac", lang: "fra", channels: 2, layout: "stereo" }],
});

const WITH_SUBTITLE_STREAM = ffprobeJson({
    formatName: "matroska,webm",
    videoCodec: "av1",
    colorTransfer: "bt709",
    videoBitRate: "2000000",
    audio: [{ codec: "opus", lang: "eng", channels: 2, layout: "stereo" }],
    extraStreams: [{ index: 9, codec_type: "subtitle", codec_name: "subrip", tags: { language: "eng" } }],
});

// ── computeTargetBitrateKbps ──

describe("computeTargetBitrateKbps", () => {
    test("applies the codec efficiency factor and rounds", () => {
        // h264 factor is 0.45 per config.ts
        expect(computeTargetBitrateKbps(4000, "h264")).toBe(1800);
    });

    test("caps at the bitrate ceiling regardless of source bitrate", () => {
        // av1 factor is 1.0, so 10000 * 1.0 would exceed the 2500k ceiling
        expect(computeTargetBitrateKbps(10000, "av1")).toBe(2500);
    });

    test("floors at the configured minimum for very low source bitrates", () => {
        expect(computeTargetBitrateKbps(100, "h264")).toBeGreaterThanOrEqual(400);
    });

    test("falls back to a 1.0 factor for an unrecognized codec", () => {
        // unknown codec + moderate bitrate should behave like av1 (no discount)
        expect(computeTargetBitrateKbps(2000, "mpeg2video")).toBe(2000);
    });

    test("is case-insensitive on codec name", () => {
        expect(computeTargetBitrateKbps(4000, "H264")).toBe(computeTargetBitrateKbps(4000, "h264"));
    });
});

// ── buildFullProbe ──

describe("buildFullProbe", () => {
    test("detects a fully compliant AV1/SDR/dual-language file correctly", () => {
        const probed = parseFfprobeOutput(COMPLIANT_AV1_SDR_DUAL_LANG);
        const full = buildFullProbe(probed);

        expect(full.video).toEqual({ av1: true, sdr: true, overBudget: false });
        expect(full.audio.en).toEqual({ present: true, opus: true, layout: "5.1", streamIndex: 1 });
        expect(full.audio.ja).toEqual({ present: true, opus: true, layout: "stereo", streamIndex: 2 });
        expect(full.container.isWebm).toBe(true);
    });

    test("detects HDR (PQ) as non-SDR, H.264 as non-AV1, and over-budget bitrate", () => {
        const probed = parseFfprobeOutput(HDR_H264_OVER_BUDGET_ENG_ONLY);
        const full = buildFullProbe(probed);

        expect(full.video).toEqual({ av1: false, sdr: false, overBudget: true });
    });

    test("detects HLG as HDR too, not just PQ", () => {
        const probed = parseFfprobeOutput(HLG_AV1_NO_TARGET_LANGUAGE);
        const full = buildFullProbe(probed);

        expect(full.video.sdr).toBe(false);
    });

    test("reports present:false for a language with no matching audio stream", () => {
        const probed = parseFfprobeOutput(HLG_AV1_NO_TARGET_LANGUAGE); // only fra audio
        const full = buildFullProbe(probed);

        expect(full.audio.en).toEqual({ present: false });
        expect(full.audio.ja).toEqual({ present: false });
    });

    test("flags hasIncompatibleStreams when a subtitle stream is present", () => {
        const probed = parseFfprobeOutput(WITH_SUBTITLE_STREAM);
        const full = buildFullProbe(probed);

        expect(full.container.hasIncompatibleStreams).toBe(true);
    });

    test("throws if there's no video stream at all", () => {
        const probed = parseFfprobeOutput(
            JSON.stringify({
                format: { filename: "/x.mkv", format_name: "matroska,webm", bit_rate: "1000" },
                streams: [{ index: 0, codec_type: "audio", codec_name: "aac", channels: 2, tags: { language: "eng" } }],
            }),
        );
        expect(() => buildFullProbe(probed)).toThrow();
    });
});

// ── buildPipeline / flattenPipelineArgs ──
// These assert on the *behavior* of the generated ffmpeg args (which flags
// appear, in what combination) rather than exact string equality, so they
// stay meaningful if flag ordering shifts slightly.

describe("buildPipeline + flattenPipelineArgs", () => {
    test("fully compliant file: video is a stream copy, both languages copy their matching layout", () => {
        const probed = parseFfprobeOutput(COMPLIANT_AV1_SDR_DUAL_LANG);
        const full = buildFullProbe(probed);
        const target = computeTargetBitrateKbps(probed.bitrateKbps, "av1");
        const plan = buildPipeline(full, target);
        const args = flattenPipelineArgs(plan).join(" ");

        expect(args).toContain("-c:v copy");
        expect(args).not.toContain("av1_nvenc"); // no video re-encode needed
        // en source is 5.1 opus: a:1 (the 5.1 slot) copies straight through;
        // a:0 (stereo) still needs a downmix re-encode — see the dedicated
        // "dual-language output assigns..." test below for the full picture.
        expect(args).toContain("-c:a:1 copy");
    });

    test("non-compliant video (HDR, wrong codec, over budget) triggers a full re-encode with tone-mapping and the capped target bitrate", () => {
        const probed = parseFfprobeOutput(HDR_H264_OVER_BUDGET_ENG_ONLY);
        const full = buildFullProbe(probed);
        const target = computeTargetBitrateKbps(probed.bitrateKbps, "h264");
        const plan = buildPipeline(full, target);
        const args = flattenPipelineArgs(plan);

        expect(args).toContain("av1_nvenc");
        expect(args.join(" ")).toContain("tonemap_cuda=tonemap=hable:desat=0"); // present because sdr:false
        expect(args.join(" ")).toContain(`-b:v ${target}k`);
        expect(target).toBe(2500); // over-budget h264 source clamped to the ceiling
    });

    test("missing language produces no args for that language and no output slots are wasted", () => {
        const probed = parseFfprobeOutput(HLG_AV1_NO_TARGET_LANGUAGE); // only fra audio, no eng/jpn
        const full = buildFullProbe(probed);
        const target = computeTargetBitrateKbps(probed.bitrateKbps, "av1");
        const plan = buildPipeline(full, target);

        const enStep = plan.find((s) => s.kind === "audio-en")!;
        const jaStep = plan.find((s) => s.kind === "audio-ja")!;
        expect(enStep.args()).toEqual([]);
        expect(jaStep.args()).toEqual([]);
    });

    test("dual-language output assigns non-overlapping a:N indices in en-then-ja order", () => {
        const probed = parseFfprobeOutput(COMPLIANT_AV1_SDR_DUAL_LANG);
        const full = buildFullProbe(probed);
        const target = computeTargetBitrateKbps(probed.bitrateKbps, "av1");
        const plan = buildPipeline(full, target);

        const enArgs = plan.find((s) => s.kind === "audio-en")!.args().join(" ");
        const jaArgs = plan.find((s) => s.kind === "audio-ja")!.args().join(" ");

        // en (5.1 source) occupies a:0 (stereo downmix, re-encoded) + a:1 (5.1, copied)
        expect(enArgs).toContain("-c:a:0 libopus");
        expect(enArgs).toContain("-c:a:1 copy");
        // ja (stereo source) occupies a:2 (stereo, copied) + a:3 (5.1 upmix, re-encoded)
        expect(jaArgs).toContain("-c:a:2 copy");
        expect(jaArgs).toContain("-c:a:3 libopus");
    });

    test("a source stream already matching opus+layout is copied, not re-encoded, for that specific slot", () => {
        const probed = parseFfprobeOutput(COMPLIANT_AV1_SDR_DUAL_LANG);
        const full = buildFullProbe(probed);
        const target = computeTargetBitrateKbps(probed.bitrateKbps, "av1");
        const plan = buildPipeline(full, target);

        const jaArgs = plan.find((s) => s.kind === "audio-ja")!.args().join(" ");
        // ja source is opus stereo — the stereo slot (a:2) should be a straight copy
        expect(jaArgs).toContain("-c:a:2 copy");
        expect(jaArgs).not.toContain("-b:a:2");
    });

    test("container step never emits args, since explicit -map already excludes unwanted streams", () => {
        const probed = parseFfprobeOutput(WITH_SUBTITLE_STREAM);
        const full = buildFullProbe(probed);
        const target = computeTargetBitrateKbps(probed.bitrateKbps, "av1");
        const plan = buildPipeline(full, target);

        const containerStep = plan.find((s) => s.kind === "container")!;
        expect(containerStep.args()).toEqual([]);
    });
});
