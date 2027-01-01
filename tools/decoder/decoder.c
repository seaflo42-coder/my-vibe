/* 말끔 동영상 해독기: 맥과 크롬 엔진이 열지 못하는 동영상을 한 장면 · 한 토막씩 풀어 준다.
   파일은 바깥(자바스크립트)이 건네는 부분만 읽을 수 있고, 다른 파일이나 인터넷에는 닿을 수 없다. */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include <libavcodec/avcodec.h>
#include <libavformat/avformat.h>
#include <libavutil/channel_layout.h>
#include <libavutil/imgutils.h>
#include <libavutil/opt.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>

#define API(name) __attribute__((export_name(#name))) name
__attribute__((import_module("host"), import_name("read"))) extern int host_read(void *to, int len, double at);

static AVFormatContext *fmt;
static AVIOContext *io;
static AVCodecContext *vc, *ac;
static AVPacket *pkt;
static AVFrame *fr, *vf, *af; /* 방금 푼 것, 보여줄 그림, 들려줄 소리 */
static struct SwsContext *yuv, *rgb;
static struct SwrContext *swr;
static int vi = -1, ai = -1, eof, rate;
static double total, at, start, until, step, lastv, lasta;
static int moved; /* 옮긴 뒤 시각이 적힌 그림을 아직 못 만났는지 */
static uint8_t *vout, *aout, *shot;
static unsigned vcap, acap, scap;

static int rd(void *o, uint8_t *b, int n) {
  int r = host_read(b, n, at);
  if (r <= 0) return AVERROR_EOF;
  at += r;
  return r;
}
static int64_t sk(void *o, int64_t to, int how) {
  if (how & AVSEEK_SIZE) return (int64_t)total;
  how &= ~AVSEEK_FORCE;
  double p = how == SEEK_SET ? (double)to : how == SEEK_CUR ? at + to : total + to;
  if (p < 0) return AVERROR(EINVAL);
  at = p;
  return (int64_t)p;
}

static AVCodecContext *codec(int i) {
  AVStream *s = fmt->streams[i];
  const AVCodec *d = avcodec_find_decoder(s->codecpar->codec_id);
  if (!d) return NULL;
  AVCodecContext *c = avcodec_alloc_context3(d);
  if (!c) return NULL;
  avcodec_parameters_to_context(c, s->codecpar);
  c->pkt_timebase = s->time_base;
  if (avcodec_open2(c, d, NULL) < 0) avcodec_free_context(&c);
  return c;
}

/* 메모리 자리 잡기. 바깥이 이름을 적어 넣을 때 쓴다 */
void *API(mk_alloc)(int n) { return malloc(n); }

/* 연다. want: 1 그림, 2 소리, 3 둘 다. 0이면 성공, 음수면 읽을 수 없는 파일 */
int API(mk_open)(double size, int want) {
  av_log_set_level(AV_LOG_QUIET);
  total = size; at = 0;
  io = avio_alloc_context(av_malloc(65536), 65536, 0, NULL, rd, NULL, sk);
  fmt = avformat_alloc_context();
  pkt = av_packet_alloc(); fr = av_frame_alloc(); vf = av_frame_alloc(); af = av_frame_alloc();
  if (!io || !fmt || !pkt || !fr || !vf || !af) return -1;
  fmt->pb = io;
  fmt->flags |= AVFMT_FLAG_DISCARD_CORRUPT;
  if (avformat_open_input(&fmt, NULL, NULL, NULL) < 0) return -2;
  if (avformat_find_stream_info(fmt, NULL) < 0) return -3;
  vi = av_find_best_stream(fmt, AVMEDIA_TYPE_VIDEO, -1, -1, NULL, 0);
  if (vi < 0 || (fmt->streams[vi]->disposition & AV_DISPOSITION_ATTACHED_PIC)) return -4;
  if (want & 1) {
    vc = codec(vi);
    if (!vc || vc->width < 1 || vc->height < 1 || vc->width > 8192 || vc->height > 8192) return -4;
  }
  if (want & 2) {
    ai = av_find_best_stream(fmt, AVMEDIA_TYPE_AUDIO, -1, vi, NULL, 0);
    if (ai >= 0) ac = codec(ai);
    if (!vc && !ac) return -5;
  }
  for (unsigned i = 0; i < fmt->nb_streams; i++) if (!(vc && (int)i == vi) && !(ac && (int)i == ai)) fmt->streams[i]->discard = AVDISCARD_ALL;
  AVRational r = av_guess_frame_rate(fmt, fmt->streams[vi], NULL);
  step = r.num > 0 && r.den > 0 ? (double)r.den / r.num : 0;
  if (step < 1.0 / 240 || step > 5) step = 1.0 / 25;
  start = fmt->start_time == AV_NOPTS_VALUE ? 0 : fmt->start_time / (double)AV_TIME_BASE;
  until = -1; lastv = lasta = -step;
  return 0;
}

double API(mk_duration)(void) { return fmt->duration == AV_NOPTS_VALUE || fmt->duration <= 0 ? 0 : fmt->duration / (double)AV_TIME_BASE; }
int API(mk_width)(void) { return vc ? vc->width : 0; }
int API(mk_height)(void) { return vc ? vc->height : 0; }
int API(mk_sound)(void) { return ac ? 1 : 0; }
/* 소리가 들어 있는데 풀 수 없는 방식인지 */
int API(mk_mute)(void) { return ai >= 0 && !ac; }
/* 화면 비율: 점이 정사각형이 아닌 동영상(DVD 등)에서 가로를 몇 배로 보여줘야 하는지 */
double API(mk_ratio)(void) {
  AVRational a = av_guess_sample_aspect_ratio(fmt, fmt->streams[vi], NULL);
  double k = a.num > 0 && a.den > 0 ? av_q2d(a) : 1;
  return k > 0.2 && k < 5 ? k : 1;
}

/* t초로 옮긴다. 그 앞의 온전한 장면부터 풀되, exact면 t초 전 것은 건네지 않는다.
   back초만큼 더 앞에서부터 푼다. 방송용(ts · mpg)은 어디가 온전한 장면인지 적혀 있지 않아 늘 조금 앞에서 시작한다 */
int API(mk_seek)(double t, int exact, double back) {
  int loose = strstr(fmt->iformat->name, "mpeg") != NULL;
  double from = t - (back > 0 ? back : loose ? 2 : 0);
  int64_t ts = (int64_t)((from + start) * AV_TIME_BASE);
  int r = loose && from <= 0.1 ? av_seek_frame(fmt, -1, 0, AVSEEK_FLAG_BYTE) : -1;
  if (r < 0) r = av_seek_frame(fmt, -1, from <= 0 ? (int64_t)(start * AV_TIME_BASE) : ts, AVSEEK_FLAG_BACKWARD);
  if (r < 0) r = av_seek_frame(fmt, -1, ts, 0);
  if (r < 0 && t < 0.1) r = avformat_seek_file(fmt, -1, INT64_MIN, 0, INT64_MAX, AVSEEK_FLAG_BYTE);
  if (r < 0) return -1;
  if (vc) avcodec_flush_buffers(vc);
  if (ac) avcodec_flush_buffers(ac);
  if (swr) swr_free(&swr);
  eof = 0; until = exact ? t : -1; lastv = lasta = t - step; moved = 1;
  return 0;
}
static double when(AVFrame *f, int i, double prev, double d) {
  int64_t p = f->best_effort_timestamp;
  if (p == AV_NOPTS_VALUE) return prev + d;
  return p * av_q2d(fmt->streams[i]->time_base) - start;
}

/* 다음 토막. 1 그림, 2 소리, 0 끝, 음수면 더 읽을 수 없음 */
int API(mk_next)(void) {
  for (int bad = 0; bad < 4000;) {
    int r = vc ? avcodec_receive_frame(vc, fr) : -1;
    if (r >= 0) {
      double t = when(fr, vi, lastv, step);
      /* 시각이 적혀 있지 않은 파일(avi)에서 순서가 뒤집히지 않게. 옮긴 직후의 lastv는 앞 그림의 시각이 아니라 고른 시각이므로,
         그것과 견주면 조금 앞에서부터 풀어 온 그림이 모두 고른 시각의 그림으로 잘못 적힌다 */
      if (!moved && t <= lastv && t > lastv - 2) t = lastv + step;
      if (fr->best_effort_timestamp != AV_NOPTS_VALUE) moved = 0;
      lastv = t;
      if (until >= 0 && t < until - step * 0.5) { /* 끝부분을 고르면 마지막 장면이라도 남긴다 */
        av_frame_unref(vf); av_frame_move_ref(vf, fr); continue;
      }
      av_frame_unref(vf); av_frame_move_ref(vf, fr);
      return 1;
    }
    if (ac) {
      int q = avcodec_receive_frame(ac, fr);
      if (q >= 0) {
        double d = fr->sample_rate ? (double)fr->nb_samples / fr->sample_rate : 0;
        double t = when(fr, ai, lasta, d);
        lasta = t;
        if (until >= 0 && t + d < until) { av_frame_unref(fr); continue; }
        av_frame_unref(af); av_frame_move_ref(af, fr);
        return 2;
      }
    }
    if (eof) return 0;
    r = av_read_frame(fmt, pkt);
    if (r < 0) {
      eof = 1;
      if (vc) avcodec_send_packet(vc, NULL);
      if (ac) avcodec_send_packet(ac, NULL);
      continue;
    }
    int e = 0;
    if (vc && pkt->stream_index == vi) e = avcodec_send_packet(vc, pkt);
    else if (ac && pkt->stream_index == ai) e = avcodec_send_packet(ac, pkt);
    if (e < 0 && e != AVERROR(EAGAIN)) bad++;
    av_packet_unref(pkt);
  }
  return -1;
}
double API(mk_time)(int kind) { return kind == 1 ? lastv : lasta; }

static void hue(struct SwsContext *s, AVFrame *f, int full) {
  int c = f->colorspace == AVCOL_SPC_BT709 || (f->colorspace == AVCOL_SPC_UNSPECIFIED && f->height >= 720) ? SWS_CS_ITU709 : SWS_CS_ITU601;
  int src = f->color_range == AVCOL_RANGE_JPEG || f->format == AV_PIX_FMT_YUVJ420P || f->format == AV_PIX_FMT_YUVJ422P || f->format == AV_PIX_FMT_YUVJ444P;
  sws_setColorspaceDetails(s, sws_getCoefficients(c), src, sws_getCoefficients(c), full, 0, 1 << 16, 1 << 16);
}
int API(mk_hd)(void) { return vf->colorspace == AVCOL_SPC_BT709 || (vf->colorspace == AVCOL_SPC_UNSPECIFIED && vf->height >= 720); }
/* 색을 가로세로 두 점씩 나눠 쓰므로 홀수 크기는 한 줄 줄인다 */
int API(mk_fw)(void) { return vf->width & ~1; }
int API(mk_fh)(void) { return vf->height & ~1; }

/* 방금 푼 그림을 I420으로. 재생 화면이 바로 그릴 수 있는 꼴이다 */
uint8_t *API(mk_picture)(void) {
  int w = vf->width & ~1, h = vf->height & ~1;
  if (w < 2 || h < 2) return NULL;
  int n = av_image_get_buffer_size(AV_PIX_FMT_YUV420P, w, h, 1);
  if (n <= 0) return NULL;
  av_fast_malloc(&vout, &vcap, n);
  if (!vout) return NULL;
  uint8_t *d[4]; int l[4];
  av_image_fill_arrays(d, l, vout, AV_PIX_FMT_YUV420P, w, h, 1);
  if (vf->format == AV_PIX_FMT_YUV420P && vf->color_range != AVCOL_RANGE_JPEG) av_image_copy(d, l, (const uint8_t **)vf->data, vf->linesize, AV_PIX_FMT_YUV420P, w, h);
  else {
    yuv = sws_getCachedContext(yuv, w, h, vf->format, w, h, AV_PIX_FMT_YUV420P, SWS_BILINEAR, NULL, NULL, NULL);
    if (!yuv) return NULL;
    hue(yuv, vf, 0);
    sws_scale(yuv, (const uint8_t **)vf->data, vf->linesize, 0, h, d, l);
  }
  return vout;
}
/* 방금 푼 그림을 w×h의 BGRA로. 미리보기 그림을 만들 때 쓴다 */
uint8_t *API(mk_shot)(int w, int h) {
  if (vf->width < 2 || vf->height < 2 || w < 1 || h < 1 || w > 4096 || h > 4096) return NULL;
  av_fast_malloc(&shot, &scap, (size_t)w * h * 4 + 64);
  rgb = sws_getCachedContext(rgb, vf->width, vf->height, vf->format, w, h, AV_PIX_FMT_BGRA, SWS_BICUBIC | SWS_ACCURATE_RND | SWS_FULL_CHR_H_INT, NULL, NULL, NULL);
  if (!shot || !rgb) return NULL;
  hue(rgb, vf, 1);
  uint8_t *d[4] = { shot }; int l[4] = { w * 4 };
  sws_scale(rgb, (const uint8_t **)vf->data, vf->linesize, 0, vf->height, d, l);
  return shot;
}
/* 방금 푼 소리를 두 채널 실수로 (왼쪽 전부, 이어서 오른쪽 전부). 길이는 mk_samples */
static int samples;
int API(mk_samples)(void) { return samples; }
int API(mk_rate)(void) { return rate; }
uint8_t *API(mk_wave)(void) {
  samples = 0;
  if (!af->nb_samples || af->sample_rate < 1000) return NULL;
  static int f0, r0, c0;
  if (swr && (f0 != af->format || r0 != af->sample_rate || c0 != af->ch_layout.nb_channels)) swr_free(&swr);
  if (!swr) {
    AVChannelLayout two = AV_CHANNEL_LAYOUT_STEREO, in;
    if (af->ch_layout.order == AV_CHANNEL_ORDER_UNSPEC) av_channel_layout_default(&in, af->ch_layout.nb_channels); else if (av_channel_layout_copy(&in, &af->ch_layout) < 0) return NULL;
    rate = af->sample_rate < 8000 ? 8000 : af->sample_rate > 96000 ? 48000 : af->sample_rate;
    if (swr_alloc_set_opts2(&swr, &two, AV_SAMPLE_FMT_FLTP, rate, &in, af->format, af->sample_rate, 0, NULL) < 0 || swr_init(swr) < 0) { swr_free(&swr); return NULL; }
    f0 = af->format; r0 = af->sample_rate; c0 = af->ch_layout.nb_channels;
  }
  int cap = swr_get_out_samples(swr, af->nb_samples);
  if (cap <= 0) return NULL;
  av_fast_malloc(&aout, &acap, (size_t)cap * 8);
  if (!aout) return NULL;
  uint8_t *d[2] = { aout, aout + (size_t)cap * 4 };
  samples = swr_convert(swr, d, cap, (const uint8_t **)af->extended_data, af->nb_samples);
  if (samples <= 0) { samples = 0; return NULL; }
  if (samples != cap) memmove(aout + (size_t)samples * 4, d[1], (size_t)samples * 4);
  return aout;
}
