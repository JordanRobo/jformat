# Jformat

Bun webhook listener + ffmpeg-driving encoder for the Jellyfin media
pipeline. Runs on an RTX 4070 host, outside the Docker Swarm cluster,
directly on `backups/media` (Sonarr/Radarr import there directly — no
staging dir). Sonarr/Radarr POST to this on **On Import**; this probes the
file, builds a per-file ffmpeg plan, and re-encodes in place to AV1/Opus/
WebM via NVENC (`av1_nvenc`), leaving the result for the existing rsync
timer to push to `mercury`.

## Pipeline

1. qBittorrent (behind ProtonVPN/gluetun) downloads to
   `~/Desktop/media/download`
2. Sonarr/Radarr import (hardlink) directly into:
   - `~/Desktop/backups/media/movies/` (Radarr)
   - `~/Desktop/backups/media/tvshows/` (Sonarr)

   These mirror the Jellyfin library layout on `mercury`.
3. **← Jformat runs here**, triggered by Sonarr/Radarr's native Webhook
   connection (Settings > Connect > Add > Webhook — not Custom Script)
   POSTing to `:9099/import/radarr` or `:9099/import/sonarr`. The file is
   enqueued and processed by a single-item FIFO worker — see
   [Queue](#queue) below.
4. A systemd timer rsyncs `~/Desktop/backups/media/` → `mercury:/mnt/media/`
   every 10 minutes (`--remove-source-files`).
5. Jellyfin (on the Swarm cluster) picks up the new file on its next scan.

## Layout

```
index.ts                entrypoint — recovers stale queue items, starts the
                         worker loop, starts the webhook server
src/
  types.ts               shared types: RawWebhookPayload, WebhookPayload,
                          ProbedFile/ProbedStream
  config.ts               target spec, codec efficiency factors, media
                           root paths, webhook port
  logger.ts                tiny logging util
  server.ts                 Bun.serve listener — POST /import/radarr and
                             POST /import/sonarr (Sonarr/Radarr's native
                             Webhook connection type), enqueues and
                             returns immediately
  queue.ts                   FIFO queue persistence (bun:sqlite, WAL mode).
                             enqueue/claimNext/markDone/markFailed/
                             markSkipped/resetStaleProcessing/listInFlight
  worker.ts                   single-item-at-a-time loop: claims the next
                               queue item, re-checks the file still exists,
                               awaits pipeline.processFile, marks the
                               outcome
  probe.ts                     ffprobe wrapper (probeFile,
                                parseFfprobeOutput)
  spec.ts                       the planner. buildFullProbe (ffprobe output
                                 → per-category compliance state) →
                                 buildPipeline (a ts-pattern match per
                                 video/audio-en/audio-ja/container branch,
                                 each producing real ffmpeg args) →
                                 flattenPipelineArgs / flattenGlobalArgs
  tracks.ts                      resolveSubtitleExtraction — picks the
                                  lowest-index English text-based subtitle
                                  stream (SRT/ASS/SSA), skips PGS entirely
  encode.ts                       runEncode (main ffmpeg invocation, one
                                   per file) + runSubtitleExtraction (a
                                   second, independent ffmpeg call against
                                   the original source)
  pipeline.ts                      orchestrates probe → plan → encode →
                                    rename → subtitle sidecar → delete
                                    source
tests/
  probe.test.ts                    ffprobe output parsing
  spec.test.ts                      planner: bitrate targets, HDR/SDR
                                     detection, per-branch ffmpeg args,
                                     hwaccel globals, disposition flags
  queue.test.ts                     FIFO ordering, status transitions,
                                     crash recovery
  tracks.test.ts                    subtitle stream selection
  pipeline.test.ts                  output path helpers
  server.test.ts                    Sonarr/Radarr native webhook parsing
                                     — event filtering, malformed/Test
                                     payloads return null rather than
                                     throwing
```

Everything above is implemented. Remaining work is validation/tuning, not
new features — see [What's left](#whats-left).

## Target output spec

| Property | Target |
|---|---|
| Video codec | AV1 (`av1_nvenc`) |
| Audio codec | Opus |
| Container | WebM |
| Resolution | 1080p max, aspect preserved |
| Dynamic range | SDR (HDR sources are tone-mapped down) |
| Audio tracks | Both English and Japanese kept if present in the source, each as both a stereo AND a 5.1 track (no anime-detection — language presence alone decides this) |
| Subtitles | English only, text-based (SRT/ASS/SSA) — extracted as a `.en.srt` sidecar next to the output; PGS/image-based subtitles are skipped, they can't convert |
| Bitrate | `min(2500kbps ceiling, round(source_bitrate × efficiency_factor))`, floored at `bitrateFloorKbps` |

Efficiency factors (`config.ts`, **still unvalidated** — check against VMAF
or visual inspection before trusting them): H.264 ≈ 0.45, HEVC ≈ 0.75,
VP9 ≈ 0.85, AV1 ≈ 1.0.

There's no fixed tier system (`none`/`remux`/`audioReencode`/`fullReencode`)
— see [The planner](#the-planner) below.

## The planner

`spec.ts` handles video, English audio, Japanese audio, and the container
as four independent decisions per file, since a single file often needs
different treatment in each category simultaneously (e.g. tone-map the
video, copy one audio language's matching layout, re-encode the other's).
`buildFullProbe` turns raw `ProbedFile` data into that four-category state;
`buildPipeline` runs a `ts-pattern` match over each category and returns a
`PipelineStep[]`, which `flattenPipelineArgs`/`flattenGlobalArgs` reduce
into the exact args for one ffmpeg invocation. There's currently no
"fully compliant, skip encoding entirely" fast path — track selection
alone (dropping unwanted audio languages) usually still forces a remux
even when codecs already match.

Video re-encodes take two genuinely different forms depending on source
dynamic range, both validated against real working ffmpeg commands run on
the target hardware:
- **SDR re-encode:** plain CUDA hwaccel, `scale_cuda` (format-passthrough
  to avoid `auto_scale` breaking the CPU↔CUDA bridge).
- **HDR re-encode:** a Vulkan device (`-init_hw_device vulkan=vk,...
  -filter_hw_device vk`), `-hwaccel cuda -strict unofficial`, and a
  `libplacebo` tonemapping filter — not `tonemap_cuda`, an earlier attempt
  at this that was never validated and turned out to be the wrong
  approach entirely.
- **A pure stream copy** (already AV1/SDR/within budget) needs no hwaccel
  setup at all.

Because these need genuinely different flags *before* `-i` on the command
line, `PipelineStep` carries an optional `globalArgs` alongside `args` —
only the video step ever sets it.

## Queue

Sonarr/Radarr can fire several webhooks in quick succession (e.g. a season
pack import), and encoding more than one file at once on a single GPU
isn't the goal. `POST /import/radarr` and `POST /import/sonarr` enqueue
and return `200` immediately; a single worker loop (`worker.ts`)
processes one item at a time, woken by a resolved-Promise signal on
`enqueue()` rather than polling.

- **Persistence:** `bun:sqlite`, WAL mode. Path defaults to
  `./queue.sqlite`, overridable via `QUEUE_DB_PATH`.
- **States:** `pending → processing → done | failed | skipped`.
- **Missing file at claim time** (deleted/moved since enqueue) → `skipped`,
  logged, the worker moves on — never blocks the queue.
- **Crash recovery:** on startup, any item still `processing` (the server
  died mid-encode) is reset to `pending` and re-enters the FIFO at the
  front. Safe because `pipeline.ts` always encodes to `<final>.tmp` and
  only renames on success, so a stale/partial `.tmp` from the interrupted
  run is simply overwritten by the retry.
- **Genuine encode failures** (ffmpeg actually failed, not a missing file)
  are left `failed` permanently — no auto-retry, requires manual
  re-trigger.

## Sonarr/Radarr webhook setup

Sonarr and Radarr POST to jformat via their built-in **Webhook** connection
type (`Settings > Connect > Add > Webhook`), not a Custom Script — no
shell scripts, no `curl`/heredoc JSON construction to get wrong. Point
each at its own dedicated route:

| App | URL | Trigger |
|---|---|---|
| Radarr | `http://<jformat-host>:9099/import/radarr` | On File Import |
| Sonarr | `http://<jformat-host>:9099/import/sonarr` | On File Import |

`server.ts` reads Sonarr/Radarr's real webhook body directly —
`eventType` plus `movieFile.path` (Radarr) or `episodeFile.path`
(Sonarr) — and ignores everything else they send (release info, quality,
metadata) since nothing downstream needs it; codecs, languages, and
subtitle streams all come from ffprobe, never from Sonarr/Radarr's own
data. Non-import events (`Grab`, `Rename`, the Connect settings page's
`Test` button, etc.) are recognized and ignored with a `200`, not treated
as malformed input.

**If Sonarr/Radarr run in Docker on the same machine as jformat** (the
expected setup — Sonarr/Radarr write into `~/Desktop/backups/media`
locally, jformat re-encodes in place there): `host.docker.internal` only
resolves automatically on Docker Desktop. On native Linux Docker, add an
explicit gateway mapping or the webhook will fail DNS resolution silently:

```yaml
# docker-compose.yml, for both the Sonarr and Radarr services
extra_hosts:
  - "host.docker.internal:host-gateway"
```

(Docker Engine 20.10+. Equivalent for `docker run`:
`--add-host=host.docker.internal:host-gateway`.) jformat's own `Bun.serve()`
binds `0.0.0.0` by default, so it's already reachable from the container's
side once that mapping exists — nothing to configure there.

## ffmpeg execution

All ffmpeg invocations go through Bun's `$` tagged-template shell, not
`Bun.spawn` — a deliberate preference. `encode.ts`'s `runEncode` takes the
planner's flattened args as a single interpolated array
(`` $`ffmpeg ... ${planArgs} ...` ``); Bun's shell escapes each array
element as its own argument, which is what lets values like
`title=5.1 Surround` (with a space) or `scale_cuda`'s backslash-escaped
comma survive intact without being pulled into individual variables.
`.quiet()` suppresses ffmpeg's stderr from echoing to the terminal;
`.nothrow()` stops `$` from throwing on a non-zero exit, since
`pipeline.ts` needs to handle failure itself (clean up the `.tmp` file,
leave the source alone, throw so `worker.ts` can mark the queue item
failed) rather than have it thrown as an uncaught exception.

## Testing

```bash
bun test         # 47 pass, 1 intentional skip (live ffprobe integration,
                  # gated behind PROBE_TEST_FILE=<path> bun test)
```

`generate-test-media.sh` synthesizes small local test files (no downloads)
that each exercise a different planner branch — H.264-over-budget,
already-compliant dual-language AV1, HDR-tagged HEVC, and English-subtitled
H.264. `e2e-test.sh` POSTs each of those to a running instance's real
`/import/radarr` webhook and polls the filesystem for the actual outcome (output
`.webm` appears, source is deleted, subtitle sidecar lands where expected),
since there's no `/status` endpoint to poll instead. Because the queue is
strictly FIFO/single-item, posting all four in a burst is also a live
check that encodes are genuinely serialized, not just enqueued.

Synthetic HDR-tagged test media only proves the Vulkan/libplacebo command
*runs* — it's flat test-pattern content with HDR color tags added, not
real HDR-graded footage, so it can't validate tone-mapping quality. For
that, Netflix's Open Content portal (`opencontent.netflix.com`) has short
titles produced specifically as HDR codec test material under CC BY 4.0 —
`Sol Levante` is a good pick, much smaller than their feature-length
titles.

## What's left

1. **Zero-audio-tracks edge case.** If a source has neither English nor
   Japanese audio, the output currently ends up with no audio tracks at
   all — flagged as a TODO in `spec.ts`, no fallback implemented yet.
2. **Tune the unvalidated constants** — `CODEC_EFFICIENCY_FACTORS` and
   `bitrateFloorKbps` in `config.ts` against real library content.
3. **Point real Sonarr/Radarr Webhook connections at this** (see
   [Sonarr/Radarr webhook setup](#sonarrradarr-webhook-setup)) once
   comfortable
   with the above.

## Setup

```bash
bun install
bun run dev       # bun index.ts
bun test
```
