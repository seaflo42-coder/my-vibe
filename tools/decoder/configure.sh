#!/bin/bash
# FFmpeg에서 옛날 동영상을 푸는 부분만 골라 wasm으로 만든다. 사용: configure.sh <ffmpeg 원본 폴더>
set -e
SRC=$1
V="mpeg4 msmpeg4v1 msmpeg4v2 msmpeg4v3 h263 h263i flv vp6 vp6a vp6f vp8 wmv1 wmv2 wmv3 wmv3image vc1 vc1image mss1 mss2 h264 mpeg1video mpeg2video mjpeg cinepak indeo3 indeo4 indeo5 msvideo1 msrle huffyuv ffvhuff dvvideo rawvideo theora rv10 rv20 rv30 rv40"
A="mp1float mp2float mp3float aac aac_latm ac3 eac3 dca mlp truehd wmav1 wmav2 wmapro wmavoice wmalossless vorbis opus flac pcm_s16le pcm_s16be pcm_s24le pcm_s32le pcm_f32le pcm_u8 pcm_alaw pcm_mulaw pcm_dvd pcm_bluray adpcm_ms adpcm_ima_wav adpcm_swf nellymoser speex cook sipr ra_144 ra_288 atrac3 gsm_ms metasound"
D="avi asf flv live_flv matroska mpegps mpegts mpegvideo m4v ogg rm dv"
P="mpeg4video mpegvideo h264 h263 vc1 mjpeg vp8 mpegaudio aac aac_latm ac3 dca mlp vorbis opus flac cook sipr dvd_nav"
f() { k=$1; shift; for x in "$@"; do printf -- '--enable-%s=%s ' $k $x; done; }
"$SRC/configure" --cc=emcc --ar=emar --ranlib=emranlib --nm=emnm --target-os=none --arch=x86_32 --enable-cross-compile \
  --disable-x86asm --disable-inline-asm --disable-stripping --disable-programs --disable-doc --disable-debug --disable-runtime-cpudetect \
  --disable-autodetect --disable-pthreads --disable-network --disable-avdevice --disable-avfilter --disable-postproc --disable-everything \
  --extra-cflags="-O3 -msimd128 -Wno-everything" --optflags="-O3" \
  $(f decoder $V $A) $(f demuxer $D) $(f parser $P) --enable-bsf=null
