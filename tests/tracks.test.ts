import { describe, test, expect } from "bun:test";
import { resolveSubtitleExtraction } from "../src/tracks";
import type { ProbedFile, ProbedStream } from "../src/types";

function probedWithStreams(streams: ProbedStream[]): ProbedFile {
	return {
		path: "/media/movies/Example (2020)/Example (2020).mkv",
		formatName: "matroska,webm",
		bitrateKbps: 5000,
		streams,
		colorTransfer: "bt709",
	};
}

const video: ProbedStream = { index: 0, codecType: "video", codecName: "h264" };

describe("resolveSubtitleExtraction", () => {
	test("returns null when there are no subtitle streams", () => {
		expect(resolveSubtitleExtraction(probedWithStreams([video]))).toBeNull();
	});

	test("selects a text-based English subtitle stream (SRT)", () => {
		const sub: ProbedStream = { index: 1, codecType: "subtitle", codecName: "subrip", language: "eng" };
		expect(resolveSubtitleExtraction(probedWithStreams([video, sub]))).toEqual({ streamIndex: 1 });
	});

	test("selects ASS and SSA the same way as SRT", () => {
		for (const codec of ["ass", "ssa"]) {
			const sub: ProbedStream = { index: 2, codecType: "subtitle", codecName: codec, language: "eng" };
			expect(resolveSubtitleExtraction(probedWithStreams([video, sub]))).toEqual({ streamIndex: 2 });
		}
	});

	test("ignores PGS (image-based) English subtitle streams", () => {
		const pgs: ProbedStream = { index: 1, codecType: "subtitle", codecName: "hdmv_pgs_subtitle", language: "eng" };
		expect(resolveSubtitleExtraction(probedWithStreams([video, pgs]))).toBeNull();
	});

	test("ignores non-English text subtitle streams", () => {
		const fra: ProbedStream = { index: 1, codecType: "subtitle", codecName: "subrip", language: "fra" };
		expect(resolveSubtitleExtraction(probedWithStreams([video, fra]))).toBeNull();
	});

	test("skips a PGS English stream in favor of a text-based English stream, regardless of order", () => {
		const pgs: ProbedStream = { index: 1, codecType: "subtitle", codecName: "hdmv_pgs_subtitle", language: "eng" };
		const srt: ProbedStream = { index: 2, codecType: "subtitle", codecName: "subrip", language: "eng" };
		expect(resolveSubtitleExtraction(probedWithStreams([video, pgs, srt]))).toEqual({ streamIndex: 2 });
	});

	test("picks the lowest-index candidate when multiple text-based English streams exist", () => {
		const first: ProbedStream = { index: 3, codecType: "subtitle", codecName: "subrip", language: "eng" };
		const second: ProbedStream = { index: 5, codecType: "subtitle", codecName: "ass", language: "eng" };
		// deliberately out of index order in the array — confirms we don't just take array[0]
		expect(resolveSubtitleExtraction(probedWithStreams([video, second, first]))).toEqual({ streamIndex: 3 });
	});

	test("does not assume English when language is undefined", () => {
		const sub: ProbedStream = { index: 1, codecType: "subtitle", codecName: "subrip" };
		expect(resolveSubtitleExtraction(probedWithStreams([video, sub]))).toBeNull();
	});
});
