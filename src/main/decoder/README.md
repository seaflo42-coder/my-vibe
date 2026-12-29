# 동영상 해독기

`decoder.wasm`은 FFmpeg 6.1.1을 고치지 않고 필요한 형식만 골라 WebAssembly로 만든 것이다.

- 사용 허가: GNU LGPL 2.1 (`LICENSE-FFmpeg.txt`). FFmpeg은 Fabrice Bellard와 FFmpeg 개발자들의 저작물이다. https://ffmpeg.org
- 원본: `ffmpeg_6.1.1.orig.tar.xz` (주소와 sha256은 `tools/decoder/build.sh`에 있다)
- 다시 만들기: `tools/decoder/build.sh <작업 폴더>` 로 만든 파일을 이 폴더의 `decoder.wasm`과 바꿔 넣으면 된다
- 파일은 `host.read`로 건네받은 하나만 읽을 수 있고, 다른 파일이나 인터넷에는 닿지 못한다
