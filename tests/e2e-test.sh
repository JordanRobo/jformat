#!/bin/bash
# e2e-test.sh — POSTs each synthetic test file to a running jformat
# instance using Sonarr/Radarr's REAL native webhook payload shape
# (Settings > Connect > Add > Webhook, not Custom Script), and polls the
# filesystem for the actual encode outcome, since there's no /status
# endpoint to query.
#
# Prerequisites:
#   - jformat running (`bun run dev` in another terminal)
#   - test/test-media/{h264_sdr_over_budget.mkv,av1_dual_lang.webm,
#     hevc_hdr_tagged.mkv,h264_with_subs.mkv} present (see
#     generate-test-media.sh if you need to (re)create them)
#
# Run from the project root: ./e2e-test.sh

set -u

PORT="${FORMATTER_PORT:-9099}"
HOST="http://localhost:${PORT}"
MEDIA_DIR="$(pwd)/test/test-media"
TIMEOUT_SECS=180  # generous — NVENC on a 3s test clip should finish in seconds,
                   # but the queue is FIFO/single-item, so later POSTs wait on earlier ones

PASS=0
FAIL=0

# Mimics Radarr's real "Download" webhook event body — only eventType and
# movieFile.path are ever read by server.ts, everything else Radarr
# actually sends (movie/release/remoteMovie metadata) is irrelevant here.
post_radarr_webhook() {
    local path="$1"
    curl -s -o /dev/null -w "%{http_code}" -X POST "${HOST}/import/radarr" \
        -H "Content-Type: application/json" \
        -d "{
            \"eventType\": \"Download\",
            \"movieFile\": { \"path\": \"${path}\" }
        }"
}

# Polls until the expected .webm exists AND (if the source had a different
# extension) the raw source is gone — i.e. processFile's rename + delete
# both completed. Times out with a FAIL rather than hanging forever.
wait_for_completion() {
    local source_path="$1" expected_webm="$2"
    local elapsed=0
    while [ "$elapsed" -lt "$TIMEOUT_SECS" ]; do
        if [ -f "$expected_webm" ]; then
            if [ "$source_path" = "$expected_webm" ] || [ ! -f "$source_path" ]; then
                return 0
            fi
        fi
        sleep 2
        elapsed=$((elapsed + 2))
    done
    return 1
}

run_case() {
    local name="$1" filename="$2" expect_srt="$3"

    local source_path="${MEDIA_DIR}/${filename}"
    local base="${filename%.*}"
    local expected_webm="${MEDIA_DIR}/${base}.webm"
    local expected_srt="${MEDIA_DIR}/${base}.en.srt"

    echo "=== ${name} ==="

    if [ ! -f "$source_path" ]; then
        echo "  FAIL: source file not found at ${source_path}"
        FAIL=$((FAIL + 1))
        return
    fi

    local status
    status=$(post_radarr_webhook "$source_path")
    if [ "$status" != "200" ]; then
        echo "  FAIL: webhook POST returned HTTP ${status} (expected 200)"
        FAIL=$((FAIL + 1))
        return
    fi
    echo "  queued (HTTP 200), waiting up to ${TIMEOUT_SECS}s for encode..."

    if wait_for_completion "$source_path" "$expected_webm"; then
        echo "  PASS: ${expected_webm} exists, source cleaned up"
        PASS=$((PASS + 1))
    else
        echo "  FAIL: timed out waiting for ${expected_webm} (check server logs — ffmpeg may have failed, or is still queued behind another item)"
        FAIL=$((FAIL + 1))
        return
    fi

    if [ "$expect_srt" = "yes" ]; then
        if [ -f "$expected_srt" ]; then
            echo "  PASS: subtitle sidecar ${expected_srt} exists"
            PASS=$((PASS + 1))
        else
            echo "  FAIL: expected subtitle sidecar ${expected_srt} not found"
            FAIL=$((FAIL + 1))
        fi
    fi
    echo
}

echo "Posting all 4 test files to ${HOST}/import/radarr — since the queue is"
echo "FIFO and single-item, these will visibly serialize rather than run"
echo "concurrently. Watch your server logs in the other terminal."
echo

run_case "H.264 SDR, over budget -> full AV1 transcode"           "h264_sdr_over_budget.mkv" "no"
run_case "AV1 dual-language, already compliant -> mostly copy"    "av1_dual_lang.webm"       "no"
run_case "HEVC HDR-tagged -> tone-map + transcode"                "hevc_hdr_tagged.mkv"      "no"
run_case "H.264 with English SRT -> transcode + subtitle sidecar" "h264_with_subs.mkv"       "yes"

echo "=========================================="
echo "Results: ${PASS} passed, ${FAIL} failed"
echo "=========================================="

[ "$FAIL" -eq 0 ]
