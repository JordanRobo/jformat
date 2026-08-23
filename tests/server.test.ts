import { describe, test, expect } from "bun:test";
import { parseRadarrWebhook, parseSonarrWebhook } from "../src/server";
import type { RadarrWebhookBody, SonarrWebhookBody } from "../src/types";

describe("parseRadarrWebhook", () => {
	test("extracts the path from a real Download-event payload", () => {
		const raw: RadarrWebhookBody = {
			eventType: "Download",
			movieFile: { path: "/movies/Example (2020)/Example (2020).mkv" },
		};
		expect(parseRadarrWebhook(raw)).toEqual({
			path: "/movies/Example (2020)/Example (2020).mkv",
			source: "radarr",
		});
	});

	test("ignores non-Download events (Grab, Rename, Test, HealthIssue, ...)", () => {
		for (const eventType of ["Grab", "Rename", "Test", "HealthIssue", "ApplicationUpdate"]) {
			const raw = { eventType } as RadarrWebhookBody;
			expect(parseRadarrWebhook(raw)).toBeNull();
		}
	});

	test("returns null rather than throwing when movieFile is absent (e.g. the Connect settings Test button)", () => {
		const raw: RadarrWebhookBody = { eventType: "Download" };
		expect(parseRadarrWebhook(raw)).toBeNull();
	});

	test("returns null rather than throwing on a completely empty/malformed body", () => {
		expect(parseRadarrWebhook({} as RadarrWebhookBody)).toBeNull();
		expect(parseRadarrWebhook(null as unknown as RadarrWebhookBody)).toBeNull();
	});
});

describe("parseSonarrWebhook", () => {
	test("extracts the path from a real Download-event payload", () => {
		const raw: SonarrWebhookBody = {
			eventType: "Download",
			episodeFile: { path: "/tvshows/Example/Season 01/S01E01.mkv" },
		};
		expect(parseSonarrWebhook(raw)).toEqual({
			path: "/tvshows/Example/Season 01/S01E01.mkv",
			source: "sonarr",
		});
	});

	test("ignores non-Download events", () => {
		for (const eventType of ["Grab", "Rename", "Test", "SeriesAdd"]) {
			const raw = { eventType } as SonarrWebhookBody;
			expect(parseSonarrWebhook(raw)).toBeNull();
		}
	});

	test("returns null rather than throwing when episodeFile is absent", () => {
		const raw: SonarrWebhookBody = { eventType: "Download" };
		expect(parseSonarrWebhook(raw)).toBeNull();
	});

	test("returns null rather than throwing on a completely empty/malformed body", () => {
		expect(parseSonarrWebhook({} as SonarrWebhookBody)).toBeNull();
		expect(parseSonarrWebhook(null as unknown as SonarrWebhookBody)).toBeNull();
	});
});
