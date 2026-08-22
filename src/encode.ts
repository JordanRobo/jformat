import { $ } from "bun";

export interface FfmpegResult {
	success: boolean;
	stderr: string;
}

// Turns Bun's ShellOutput into the {success, stderr} shape pipeline.ts expects.
export function toResult(output: $.ShellOutput): FfmpegResult {
	return { success: output.exitCode === 0, stderr: output.stderr.toString() };
}

/**
 * A NOTE ON $ AND ESCAPING:
 * `$` only auto-escapes values passed through `${...}` interpolation —
 * literal text typed directly into the template is parsed by Bun's own
 * shell grammar, the same as it would be in bash. Passing `planArgs` as a
 * single interpolated array is what keeps this safe: Bun's shell escapes
 * each array element as its own argument, so scale_cuda's backslash-escaped
 * comma, metadata values with spaces, etc. all survive intact without
 * needing to be pulled into individual variables the way runFullReencodeTier
 * used to — the array interpolation handles that for every element at once.
 */

/**
 * Runs one ffmpeg invocation built from a flattened pipeline plan
 * (spec.ts's `flattenPipelineArgs`/`flattenGlobalArgs`). `globalArgs`
 * (hwaccel/device setup) must land *before* `-i` — and now varies by video
 * path (plain CUDA for an SDR re-encode, a Vulkan device for HDR
 * tone-mapping, nothing at all for a stream copy — see spec.ts's
 * planVideo), so it's no longer a single fixed set of flags here.
 * Everything else — per-stream -map/-c:v/-c:a/-metadata:s:* flags — comes
 * entirely from `planArgs`.
 */
export async function runEncode(
	input: string,
	output: string,
	globalArgs: string[],
	planArgs: string[],
	title: string,
	comment: string,
): Promise<FfmpegResult> {
	const result = await $`
    ffmpeg -v error -stats -y \
      ${globalArgs} \
      -i ${input} \
      -fps_mode passthrough \
      ${planArgs} \
      -map_metadata -1 \
      -metadata title=${title} \
      -metadata comment=${comment} \
      -f webm \
      ${output}
  `.quiet().nothrow();

	return toResult(result);
}

/**
 * Extracts one subtitle stream into a standalone .srt file. This is always
 * a second, separate ffmpeg invocation run after the main encode
 * succeeds — subtitle streams are never included in the .webm's own -map
 * list (see spec.ts's planContainer), so this reads from the ORIGINAL
 * input file, not the encoded output.
 *
 * `-c:s srt` transcodes any text-based subtitle codec (SubRip/ASS/SSA) to
 * SRT. resolveSubtitleExtraction (tracks.ts) is responsible for only ever
 * pointing this at a text-based stream — ffmpeg can't convert PGS/
 * image-based subtitles this way.
 */
export async function runSubtitleExtraction(
	input: string,
	streamIndex: number,
	outputSrtPath: string,
): Promise<FfmpegResult> {
	const mapArg = `0:${streamIndex}`;

	const result = await $`
    ffmpeg -v error -y \
      -i ${input} \
      -map ${mapArg} \
      -c:s srt \
      ${outputSrtPath}
  `.quiet().nothrow();

	return toResult(result);
}
