#!/bin/bash
# generate-test-media.sh — synthesizes small local test files that each
# exercise a different branch of spec.ts's planner. No downloads needed;
# software encoders (libx264/libaom-av1/libx265) are fine here since your
# real pipeline's own ffmpeg call is what invokes av1_nvenc on these once
# they're fed through formatter-app — these are just source material.
set -e
mkdir -p test-media && cd test-media

# 1. Non-compliant: H.264 SDR, English stereo AAC, over the 2500k ceiling.
#    Expect: full transcode to AV1, bitrate capped, plain CUDA hwaccel.
ffmpeg -y -f lavfi -i testsrc2=size=1280x720:duration=3:rate=24 \
  -f lavfi -i "sine=frequency=440:duration=3" \
  -c:v libx264 -b:v 4000k -pix_fmt yuv420p \
  -c:a aac -b:a 192k -ac 2 \
  -metadata:s:a:0 language=eng \
  h264_sdr_over_budget.mkv

# 2. Already-compliant AV1/webm/Opus, both English (stereo) and Japanese
#    (5.1) audio present.
#    Expect: video stream copy; en stereo copies + 5.1 gets encoded;
#    ja 5.1 copies + stereo downmix gets encoded.
ffmpeg -y -f lavfi -i testsrc2=size=1280x720:duration=3:rate=24 \
  -f lavfi -i "sine=frequency=440:duration=3" \
  -f lavfi -i "sine=frequency=220:duration=3" \
  -map 0:v -map 1:a -map 2:a \
  -c:v libaom-av1 -crf 40 -b:v 2000k -cpu-used 8 -pix_fmt yuv420p \
  -c:a:0 libopus -ac:a:0 2 -c:a:1 libopus -ac:a:1 6 \
  -metadata:s:a:0 language=eng -metadata:s:a:1 language=jpn \
  av1_dual_lang.webm

# 3. HDR-tagged source (color metadata only, not real HDR-graded pixels —
#    this proves the libplacebo/Vulkan command runs on your hardware, it's
#    not a substitute for checking real tone-mapping quality; see the
#    README note below for that).
#    Expect: HDR tone-map branch, Vulkan device globalArgs.
ffmpeg -y -f lavfi -i testsrc2=size=1280x720:duration=3:rate=24 \
  -f lavfi -i "sine=frequency=440:duration=3" \
  -c:v libx265 -b:v 3000k -pix_fmt yuv420p10le \
  -color_primaries bt2020 -color_trc smpte2084 -colorspace bt2020nc \
  -c:a aac -ac 2 -metadata:s:a:0 language=eng \
  hevc_hdr_tagged.mkv

# 4. English SRT subtitle track alongside English audio.
#    Expect: hasIncompatibleStreams=true, resolveSubtitleExtraction finds it.
printf '1\n00:00:00,000 --> 00:00:02,000\nTest subtitle line\n' > sub.srt
ffmpeg -y -f lavfi -i testsrc2=size=1280x720:duration=3:rate=24 \
  -f lavfi -i "sine=frequency=440:duration=3" \
  -i sub.srt \
  -map 0:v -map 1:a -map 2:s \
  -c:v libx264 -b:v 1500k -c:a aac -ac 2 -c:s srt \
  -metadata:s:a:0 language=eng -metadata:s:s:0 language=eng \
  h264_with_subs.mkv
rm sub.srt

echo "Done. 4 test files in ./test-media/"
