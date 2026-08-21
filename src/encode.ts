import { $ } from "bun";
import type { ProbedFile, TrackSelection, AudioChannelGap } from "./types";
import { resolveStreamMapping } from "./tracks";

export interface FfmpegResult {
    success: boolean;
    stderr: string;
}

// Only thing shared between the three tiers — turns Bun's ShellOutput into
// the {success, stderr} shape pipeline.ts expects, nothing more.
function toResult(output: $.ShellOutput): FfmpegResult {
    return { success: output.exitCode === 0, stderr: output.stderr.toString() };
}

/**
 * A NOTE ON $ AND ESCAPING, since it applies to every tier below:
 * `$` only auto-escapes values passed through `${...}` interpolation —
 * literal text typed directly into the template is parsed by Bun's own
 * shell grammar, the same as it would be in bash. That's fine for bare
 * flag names/values with no special characters (`-preset p7`), but ANY
 * value that could contain spaces, quotes, or backslashes (filenames,
 * metadata titles, ffmpeg filter expressions using their own escaping)
 * must be pulled into a variable and interpolated — never typed straight
 * into the template — or Bun's shell parser will mangle it before ffmpeg
 * ever sees it.
 */

/**
 * Container/track-only fix, no re-encode — stream copy into WebM per
 * `selection` (via resolveStreamMapping for concrete -map indices).
 *
 * TODO: implement, following the pattern in runFullReencodeTier below.
 */
export async function runRemuxTier(
    input: string,
    output: string,
    selection: TrackSelection,
    probed: ProbedFile,
): Promise<FfmpegResult> {
    throw new Error("not implemented");
}

/**
 * Video stream copy, audio re-encode to Opus. Must handle all three
 * channelGap cases distinctly:
 *   missingStereo → add a downmixed stereo track alongside existing 5.1
 *   missing51     → add an upmixed/duplicated 5.1 track alongside existing stereo
 *   missingBoth   → re-encode source audio into both a stereo and 5.1 Opus track
 *
 * TODO: implement, following the pattern in runFullReencodeTier below.
 */
export async function runAudioReencodeTier(
    input: string,
    output: string,
    selection: TrackSelection,
    channelGap: AudioChannelGap,
    probed: ProbedFile,
): Promise<FfmpegResult> {
    throw new Error("not implemented");
}

/**
 * Full GPU re-encode via NVENC: video → AV1, audio → Opus (both stereo and
 * 5.1), container → WebM, scaled to 1080p, targeting `targetBitrateKbps`.
 *
 * `title` is ffmpeg container metadata, not a filename — currently derived
 * in pipeline.ts from the input file's basename (see deriveTitleFromPath).
 */
export async function runFullReencodeTier(
    input: string,
    output: string,
    selection: TrackSelection,
    targetBitrateKbps: number,
    probed: ProbedFile,
    title: string,
): Promise<FfmpegResult> {
    const audioIndices = resolveStreamMapping(selection, probed);
    const [stereoIndex, surroundIndex] = audioIndices;
    if (stereoIndex === undefined || surroundIndex === undefined) {
        throw new Error(
            `runFullReencodeTier expects 2 audio stream indices (stereo, 5.1) from resolveStreamMapping, got ${audioIndices.length}`,
        );
    }

    // Pulled into variables (not typed literally into the template below) —
    // see the escaping note at the top of this file for why each of these
    // specifically needs it:
    //   - scaleFilter: contains a backslash-escaped comma for ffmpeg's own
    //     filtergraph parser, which Bun's shell would otherwise strip
    //   - surroundTitle/comment: contain spaces
    //   - title: arbitrary movie/show title, could contain anything
    const scaleFilter = "scale_cuda=w=min(iw\\,1920):h=-2:force_original_aspect_ratio=decrease";
    const surroundTitle = "5.1 Surround";
    const comment = "AV1 encode - 1080p Full HD";
    const maxrateKbps = targetBitrateKbps + 1000;

    const result = await $`
    ffmpeg -v error -stats -y \
      -hwaccel cuda -hwaccel_output_format cuda \
      -i ${input} \
      -fps_mode passthrough \
      -vf ${scaleFilter} \
      -c:v av1_nvenc -level 4 -preset p7 -tune hq -rc vbr -cq 22 \
      -b:v ${targetBitrateKbps}k -maxrate ${maxrateKbps}k \
      -rc-lookahead 120 -spatial-aq 1 -temporal-aq 1 -multipass fullres \
      -map 0:v:0 \
      -map 0:${stereoIndex} \
      -map 0:${surroundIndex} \
      -c:a:0 libopus -b:a:0 160k -ac:a:0 2 \
      -metadata:s:a:0 title=Stereo -metadata:s:a:0 language=eng \
      -c:a:1 libopus -b:a:1 256k -ac:a:1 6 \
      -metadata:s:a:1 title=${surroundTitle} -metadata:s:a:1 language=eng \
      -disposition:a:0 default -disposition:a:1 none \
      -map_metadata -1 \
      -metadata title=${title} \
      -metadata comment=${comment} \
      -f webm \
      ${output}
  `.quiet().nothrow();

    return toResult(result);
}
