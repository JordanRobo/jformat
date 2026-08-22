import { describe, test, expect } from "bun:test";
import { computeSidecarSubtitlePath } from "../src/pipeline";

describe("computeSidecarSubtitlePath", () => {
	test("swaps the .webm extension for .en.srt", () => {
		expect(computeSidecarSubtitlePath("/media/movies/Foo (2020)/Foo (2020).webm")).toBe(
			"/media/movies/Foo (2020)/Foo (2020).en.srt",
		);
	});

	test("handles a path with no extension gracefully", () => {
		expect(computeSidecarSubtitlePath("/media/movies/Foo")).toBe("/media/movies/Foo.en.srt");
	});
});
