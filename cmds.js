const fullEncodeSDRSurround = `
    ffmpeg
        -v error -stats -y
        -hwaccel cuda -hwaccel_output_format cuda
        -i 'Ted Lasso (2020) - S04E01.mkv'
        -fps_mode passthrough
        -vf scale_cuda=w=min(iw\\,1920):h=-2:force_original_aspect_ratio=decrease
        -c:v av1_nvenc
        -level 4
        -preset p7
        -tune hq
        -rc vbr
        -cq 22
        -b:v 1500K
        -maxrate 2500k
        -rc-lookahead 120
        -spatial-aq 1
        -temporal-aq 1
        -multipass fullres
        -map 0:v:0
        -map 0:a:1
        -map 0:a:1
        -c:a:0 libopus -b:a:0 160k -ac:a:0 2
        -metadata:s:a:0 title=Stereo
        -metadata:s:a:0 language=eng
        -c:a:1 libopus -b:a:1 256k -ac:a:1 6
        -metadata:s:a:1 title=5.1 Surround
        -metadata:s:a:1 language=eng
        -disposition:a:0 default
        -disposition:a:1 none
        -map_metadata -1
        -metadata title="Ted Lasso (2020) - S04E01.mkv"
        -metadata comment="AV1 encode - 1080p Full HD"
        -f webm
        'Ted Lasso (2020) - S04E01.webm'`;


const fullEncodeSDRStereo = `
    ffmpeg
        -v error -stats -y
        -hwaccel cuda -hwaccel_output_format cuda
        -i ${input}
        -fps_mode passthrough
        -vf scale_cuda=w=min(iw\\,1920):h=-2:force_original_aspect_ratio=decrease
        -c:v av1_nvenc
        -level 4
        -preset p7
        -tune hq
        -rc vbr
        -cq 22
        -b:v 1500K
        -maxrate 2500k
        -rc-lookahead 120
        -spatial-aq 1
        -temporal-aq 1
        -multipass fullres
        -map 0:v:0
        -map 0:a:${audioIndex}
        -c:a:0 libopus -b:a:0 160k -ac:a:0 2
        -metadata:s:a:0 title=Stereo
        -metadata:s:a:0 language=eng
        -disposition:a:0 default
        -map_metadata -1
        -metadata title=${title}
        -metadata comment=AV1 encode - 1080p Full HD
        -f webm
    ${output}`;


const fullEncodeHDRSurround = `
    ffmpeg
        -init_hw_device vulkan=vk,disable_multiplane=1
        -filter_hw_device vk -v error -stats -y
        -hwaccel cuda -strict unofficial
        -i ${input}
        -fps_mode passthrough
        -vf hwupload=derive_device=vulkan,libplacebo=tonemapping=hable:peak_detect=true:gamut_mode=perceptual:colorspace=bt709:color_primaries=bt709:color_trc=bt709:format=yuv420p10le:w=min(iw\\,1920):h=-2,hwdownload,format=yuv420p10le
        -c:v av1_nvenc -level 4
        -pix_fmt yuv420p10le
        -preset p7
        -tune hq
        -rc vbr
        -cq 22
        -b:v 1500K
        -maxrate 2500k
        -rc-lookahead 120
        -spatial-aq 1
        -temporal-aq 1
        -multipass fullres
        -color_primaries bt709
        -color_trc bt709
        -colorspace bt709
        -map 0:v:0
        -map 0:a:${audioIndex}
        -map 0:a:${audioIndex}
        -c:a:0 libopus -b:a:0 160k -ac:a:0 2
        -metadata:s:a:0 title=Stereo
        -metadata:s:a:0 language=eng
        -c:a:1 libopus -b:a:1 256k -ac:a:1 6
        -metadata:s:a:1 title=5.1 Surround
        -metadata:s:a:1 language=eng
        -disposition:a:0 default
        -disposition:a:1 none
        -map_metadata -1
        -metadata title=${title}
        -metadata comment=AV1 encode - 1080p Full HD (HDR→SDR tone-mapped)
        -f webm
    ${output}`;


const fullEncodeHDRStereo = `
    ffmpeg
        -init_hw_device vulkan=vk,disable_multiplane=1
        -filter_hw_device vk -v error -stats -y
        -hwaccel cuda -strict unofficial
        -i ${input}
        -fps_mode passthrough
        -vf hwupload=derive_device=vulkan,libplacebo=tonemapping=hable:peak_detect=true:gamut_mode=perceptual:colorspace=bt709:color_primaries=bt709:color_trc=bt709:format=yuv420p10le:w=min(iw\\,1920):h=-2,hwdownload,format=yuv420p10le
        -c:v av1_nvenc -level 4
        -pix_fmt yuv420p10le
        -preset p7
        -tune hq
        -rc vbr
        -cq 22
        -b:v 1500K
        -maxrate 2500k
        -rc-lookahead 120
        -spatial-aq 1
        -temporal-aq 1
        -multipass fullres
        -color_primaries bt709
        -color_trc bt709
        -colorspace bt709
        -map 0:v:0
        -map 0:a:${audioIndex}
        -c:a:0 libopus -b:a:0 160k -ac:a:0 2
        -metadata:s:a:0 title=Stereo
        -metadata:s:a:0 language=eng
        -disposition:a:0 default
        -disposition:a:1 none
        -map_metadata -1
        -metadata title=${title}
        -metadata comment=AV1 encode - 1080p Full HD (HDR→SDR tone-mapped)
        -f webm
    ${output}`;

const basicRemux = `ffmpeg -i ${input} -map 0:v -map 0:a -c copy ${output}`;

const audioEncodeRemux = `ffmpeg -i ${input} -map 0:v -map 0:a -c:v copy -c:a libopus -b:a 128k ${output}`;


// ffmpeg -v error -stats -y   -hwaccel cuda -hwaccel_output_format cuda   -i 'Ted Lasso (2020) - S04E01.mkv'   -fps_mode passthrough   -vf "scale_cuda=w=min(iw\,1920):h=-2:force_original_aspect_ratio=decrease"   -c:v av1_nvenc   -level 4   -preset p7   -tune hq   -rc vbr   -cq 22   -b:v 1500K   -maxrate 2500k   -rc-lookahead 120   -spatial-aq 1   -temporal-aq 1   -multipass fullres   -map 0:v:0   -map 0:a:0   -map 0:a:0   -c:a:0 libopus -b:a:0 160k -ac:a:0 2   -metadata:s:a:0 title="Stereo"   -metadata:s:a:0 language="eng"   -c:a:1 libopus -b:a:1 256k -ac:a:1 6   -metadata:s:a:1 title="5.1 Surround"   -metadata:s:a:1 language="eng"   -disposition:a:0 default   -disposition:a:1 none   -map_metadata -1   -metadata title="Ted Lasso (2020) - S04E01.mkv"   -metadata comment="AV1 encode - 1080p Full HD"   -f webm   'Ted Lasso (2020) - S04E01.webm'
