#!/bin/bash
# 동영상 해독기(src/main/decoder/decoder.wasm)를 만든다. 우분투 24.04에서:
#   apt-get install emscripten && tools/decoder/build.sh <작업 폴더>
# FFmpeg 6.1.1 원본(LGPL 2.1)을 고치지 않고 그대로 쓴다.
set -e
HERE=$(cd "$(dirname "$0")" && pwd); WORK=${1:?작업 폴더}; mkdir -p "$WORK"; cd "$WORK"
[ -d ffmpeg-6.1.1 ] || { curl -sfL -o ff.tar.xz http://archive.ubuntu.com/ubuntu/pool/universe/f/ffmpeg/ffmpeg_6.1.1.orig.tar.xz; echo "8684f4b00f94b85461884c3719382f1261f0d9eb3d59640a1f4ac0873616f968  ff.tar.xz" | sha256sum -c; tar xf ff.tar.xz; }
mkdir -p build; cd build
[ -f ffbuild/config.mak ] || bash "$HERE/configure.sh" ../ffmpeg-6.1.1
L="libavformat/libavformat.a libavcodec/libavcodec.a libswscale/libswscale.a libswresample/libswresample.a libavutil/libavutil.a"
emmake make -j"$(nproc)" $L
emcc -O3 -msimd128 -I. -I../ffmpeg-6.1.1 "$HERE/decoder.c" $L -o decoder.wasm --no-entry -s STANDALONE_WASM -s ALLOW_MEMORY_GROWTH -s INITIAL_MEMORY=33554432 -s MAXIMUM_MEMORY=1073741824 -s TOTAL_STACK=1048576 -s ERROR_ON_UNDEFINED_SYMBOLS=0 # host.read는 앱이 건넨다
ls -l decoder.wasm
