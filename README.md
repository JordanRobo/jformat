# formatter-app

Bun webhook listener + ffmpeg-driving encoder for the Jellyfin media pipeline.
Runs on the RTX 4070 host, outside the Swarm cluster, directly on
`backups/media` (Sonarr/Radarr now import there directly — no more staging
dir). Sonarr/Radarr POST to this on **On Import**; this decides tier/tracks
and runs ffmpeg via `Bun.spawn`, leaving the result for the existing rsync
timer to push to `mercury`.

## Layout

```
index.ts            entrypoint — starts the webhook server (implemented)
src/config.ts        target spec, codec efficiency factors, paths, port (implemented)
src/logger.ts         tiny logging util (implemented)
src/types.ts           shared types — payload, probe result, compliance, tracks (implemented)
src/probe.ts            ffprobe wrapper                              — TODO
src/spec.ts               compliance checks (bitrate/channels/etc.)    — TODO
src/tiers.ts                tier decision (none/remux/audio/full)       — TODO
src/tracks.ts                 anime detection + track selection          — TODO
src/encode.ts                   ffmpeg command builders + runner            — TODO
src/pipeline.ts                    orchestrates probe → compliance → tier →    — TODO
                                    tracks → encode → replace source
src/server.ts                         Bun.serve HTTP listener + payload parsing — TODO
```

Everything marked (implemented) is trivial infra (constants, logging,
types) with no real decisions left. Everything marked TODO has a signature
and a doc comment describing what it needs to do — that's the next pass.

## Known open decisions to make while implementing

1. **`pipeline.ts` — encode-in-place vs temp-then-move.** Not resolved in
   the source doc; pick one before implementing `replaceSourceWithOutput`.
2. **`tiers.ts` — precedence when multiple checks fail**, e.g. does a
   bitrate-only failure force `fullReencode` even if everything else is
   compliant? (Bitrate is a video-stream property, so probably yes —
   confirm.)
3. **`server.ts` — webhook payload shape.** The doc lists Sonarr/Radarr env
   vars but not the exact JSON shape the Python-side listener will forward
   as. Confirm before writing `parseSonarrRadarrEnv`.
4. **Bitrate factors and floor** (`config.ts`) are unvalidated starting
   points — check against VMAF or visual inspection on real files.
5. **NVENC AV1 encoder name** — confirm `av1_nvenc` (or whatever this
   ffmpeg build calls it) is actually available before writing
   `buildFullReencodeCommand`.

## Setup (once implementations land)

```bash
bun install
bun run dev
```
