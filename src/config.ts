export const WEBHOOK_PORT = 9099;

export const TARGET_SPEC = {
    videoCodec: "av1",
    audioCodec: "opus",
    container: "webm",
    resolution: { width: 1920, height: 1080 },
    dynamicRange: "SDR",
    bitrateCeilingKbps: 2500,
    bitrateFloorKbps: 1000, // TODO: tune against real 1080p test files
    bitrateToleranceRatio: 0.1, // "matches spec" = within ±10% of computed target
} as const;

// Starting points from general AV1-efficiency benchmarks — NOT validated
// against this library's actual content yet. Check against VMAF or visual
// inspection before locking in.
export const CODEC_EFFICIENCY_FACTORS: Record<string, number> = {
    h264: 0.45,
    hevc: 0.75,
    vp9: 0.85,
    av1: 1.0,
};

// Local mirror of the Jellyfin library layout on `mercury`.
// Formatter reads/writes in place here; a systemd timer rsyncs this tree
// to mercury:/mnt/media every 10 minutes with --remove-source-files.
export const MEDIA_ROOT = {
    movies: "~/Desktop/backups/media/movies",
    tvshows: "~/Desktop/backups/media/tvshows",
} as const;
