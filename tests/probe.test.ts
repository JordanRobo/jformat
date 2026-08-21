import { describe, test, expect } from "bun:test";
import { parseFfprobeOutput, probeFile } from "../src/probe";

/**
 * Fixtures are hand-built to look like real `ffprobe -show_format
 * -show_streams -print_format json` output, trimmed to the fields
 * parseFfprobeOutput actually reads. Adjust/replace with a real dump
 * (`ffprobe -v quiet -print_format json -show_format -show_streams
 * <file> > fixture.json`) from your own library if these drift from
 * what your ffmpeg build actually emits.
 */

const SDR_H264_STEREO_ONLY = JSON.stringify({
    format: {
        filename: "/media/movies/Example (2020)/Example (2020).mkv",
        format_name: "matroska,webm",
        bit_rate: "8500000",
    },
    streams: [
        {
            index: 0,
            codec_type: "video",
            codec_name: "h264",
            bit_rate: "8000000",
            color_transfer: "bt709",
        },
        {
            index: 1,
            codec_type: "audio",
            codec_name: "aac",
            channels: 2,
            channel_layout: "stereo",
            tags: { language: "eng" },
        },
    ],
});

const AV1_OPUS_STEREO_AND_51 = JSON.stringify({
    format: {
        filename: "/media/movies/Compliant (2021)/Compliant (2021).webm",
        format_name: "matroska,webm",
        bit_rate: "2600000",
    },
    streams: [
        {
            index: 0,
            codec_type: "video",
            codec_name: "av1",
            bit_rate: "2200000",
            color_transfer: "bt709",
        },
        {
            index: 1,
            codec_type: "audio",
            codec_name: "opus",
            channels: 2,
            channel_layout: "stereo",
            tags: { language: "eng" },
        },
        {
            index: 2,
            codec_type: "audio",
            codec_name: "opus",
            channels: 6,
            channel_layout: "5.1",
            tags: { language: "eng" },
        },
    ],
});

// Video stream has no per-stream bit_rate — some encoders/muxers omit it —
// so parseFfprobeOutput should fall back to format.bit_rate.
const MISSING_VIDEO_STREAM_BITRATE = JSON.stringify({
    format: {
        filename: "/media/movies/NoStreamBitrate (2019)/NoStreamBitrate (2019).mkv",
        format_name: "matroska,webm",
        bit_rate: "5000000",
    },
    streams: [
        {
            index: 0,
            codec_type: "video",
            codec_name: "hevc",
            color_transfer: "bt709",
        },
        {
            index: 1,
            codec_type: "audio",
            codec_name: "eac3",
            channels: 6,
            channel_layout: "5.1",
            tags: { language: "eng" },
        },
    ],
});

// Neither per-stream nor format bit_rate present at all.
const NO_BITRATE_ANYWHERE = JSON.stringify({
    format: {
        filename: "/media/movies/NoBitrate (2018)/NoBitrate (2018).mkv",
        format_name: "matroska,webm",
    },
    streams: [
        { index: 0, codec_type: "video", codec_name: "h264" },
        { index: 1, codec_type: "audio", codec_name: "aac", channels: 2, channel_layout: "stereo" },
    ],
});

// No language tag, no channels/channel_layout — e.g. a subtitle stream, or
// an audio stream ffprobe couldn't classify.
const STREAM_MISSING_OPTIONAL_FIELDS = JSON.stringify({
    format: {
        filename: "/media/movies/Sparse (2022)/Sparse (2022).mkv",
        format_name: "matroska,webm",
        bit_rate: "3000000",
    },
    streams: [
        { index: 0, codec_type: "video", codec_name: "av1", bit_rate: "2800000" },
        { index: 1, codec_type: "subtitle", codec_name: "subrip" },
    ],
});

// No streams array at all.
const NO_STREAMS = JSON.stringify({
    format: {
        filename: "/media/movies/Empty (2017)/Empty (2017).mkv",
        format_name: "matroska,webm",
        bit_rate: "1000000",
    },
});

describe("parseFfprobeOutput", () => {
    test("extracts format-level fields", () => {
        const result = parseFfprobeOutput(SDR_H264_STEREO_ONLY);
        expect(result.path).toBe("/media/movies/Example (2020)/Example (2020).mkv");
        expect(result.formatName).toBe("matroska,webm");
    });

    test("maps stream fields (codecType, codecName, index, language, channels, channelLayout)", () => {
        const result = parseFfprobeOutput(AV1_OPUS_STEREO_AND_51);
        expect(result.streams).toHaveLength(3);

        const video = result.streams[0]!;
        expect(video.index).toBe(0);
        expect(video.codecType).toBe("video");
        expect(video.codecName).toBe("av1");

        const stereo = result.streams[1]!;
        expect(stereo.codecType).toBe("audio");
        expect(stereo.codecName).toBe("opus");
        expect(stereo.channels).toBe(2);
        expect(stereo.channelLayout).toBe("stereo");
        expect(stereo.language).toBe("eng");

        const surround = result.streams[2]!;
        expect(surround.channels).toBe(6);
        expect(surround.channelLayout).toBe("5.1");
    });

    test("prefers the video stream's own bit_rate over format.bit_rate", () => {
        // format.bit_rate (2600) includes both audio tracks; the video
        // stream's own bit_rate (2200) is what the target-bitrate formula
        // should actually see.
        const result = parseFfprobeOutput(AV1_OPUS_STEREO_AND_51);
        expect(result.bitrateKbps).toBe(2200);
    });

    test("falls back to format.bit_rate when the video stream has none", () => {
        const result = parseFfprobeOutput(MISSING_VIDEO_STREAM_BITRATE);
        expect(result.bitrateKbps).toBe(5000);
    });

    test("returns 0 (not NaN) when no bit_rate is present anywhere", () => {
        const result = parseFfprobeOutput(NO_BITRATE_ANYWHERE);
        expect(result.bitrateKbps).toBe(0);
        expect(Number.isNaN(result.bitrateKbps)).toBe(false);
    });

    test("extracts colorTransfer from the video stream", () => {
        const result = parseFfprobeOutput(SDR_H264_STEREO_ONLY);
        expect(result.colorTransfer).toBe("bt709");
    });

    test("leaves language/channels/channelLayout as undefined, not null, when absent", () => {
        const result = parseFfprobeOutput(STREAM_MISSING_OPTIONAL_FIELDS);
        const subtitle = result.streams.find((s) => s.codecType === "subtitle")!;
        expect(subtitle.language).toBeUndefined();
        expect(subtitle.channels).toBeUndefined();
        expect(subtitle.channelLayout).toBeUndefined();
        // Explicitly not null — matters because ProbedStream types these as
        // `T | undefined`, and callers elsewhere may use `??` rather than `||`.
        expect(subtitle.language).not.toBeNull();
    });

    test("returns an empty streams array (not undefined) when ffprobe reports none", () => {
        const result = parseFfprobeOutput(NO_STREAMS);
        expect(result.streams).toEqual([]);
    });
});

describe("probeFile (live ffprobe integration)", () => {
    // Opt-in: set PROBE_TEST_FILE to a real path on disk to exercise the
    // actual `ffprobe` spawn. Skipped by default so this suite runs
    // anywhere without a media library or ffmpeg install present.
    const testFile = process.env.PROBE_TEST_FILE;

    test.skipIf(!testFile)("probes a real file and returns a well-formed ProbedFile", async () => {
        const result = await probeFile(testFile!);
        expect(result.path).toBeTruthy();
        expect(Array.isArray(result.streams)).toBe(true);
        expect(result.streams.some((s) => s.codecType === "video")).toBe(true);
        expect(Number.isFinite(result.bitrateKbps)).toBe(true);
    });
});
