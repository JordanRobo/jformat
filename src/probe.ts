import type { ProbedFile, ProbedStream } from "./types";
import { $ } from "bun";

/**
 * Runs `ffprobe` on the given file and returns normalized stream/format
 * info. This is the source of truth for stream indices — the webhook's
 * mediainfo_* summary fields must NOT be used for -map decisions, only for
 * coarse anime/not-anime routing.
 */
export async function probeFile(filepath: string): Promise<ProbedFile> {
    const raw = await $`ffprobe -v quiet -print_format json -show_format -show_streams ${filepath}`.text();
    return parseFfprobeOutput(raw);
}

/**
 * Pure parsing function, split out from probeFile so it's testable without
 * spawning a process. Takes raw ffprobe JSON stdout, returns ProbedFile.
 */
export function parseFfprobeOutput(raw: string): ProbedFile {
    const parsed = JSON.parse(raw);

    const streams: ProbedStream[] = (parsed?.streams ?? []).map((s: any) => ({
        index: s.index,
        codecType: s.codec_type,
        codecName: s.codec_name,
        language: s.tags?.language || undefined,
        channels: s.channels ?? undefined,
        channelLayout: s.channel_layout || undefined,
    }));

    const rawVideoStream = (parsed?.streams ?? []).find((s: any) => s.codec_type === "video");
    const bitrateBps = Number(rawVideoStream?.bit_rate ?? parsed?.format?.bit_rate);

    return {
        path: parsed?.format?.filename,
        formatName: parsed?.format?.format_name,
        bitrateKbps: Number.isFinite(bitrateBps) ? bitrateBps / 1000 : 0,
        streams,
        colorTransfer: rawVideoStream?.color_transfer,
    };
}
