// DSP blocks. Each block reads b->in[] (nin channel buffers) and writes b->out (nout channels).
#include "dsp.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

const char *KIND_NAMES[K_COUNT] = {
  "input", "output", "gain", "mixer", "router", "peq", "comp", "gate", "limiter",
  "delay", "meter", "siggen", "automix", "channel", "vad"
};
const float SILENCE[CC_MAXFRAMES] = {0};

enum {
  C_GAIN = 1, C_MUTE, C_INV, C_BYPASS,
  C_XGAIN = 10, C_XON, C_OUTGAIN, C_OUTMUTE,
  C_SELECT = 20,
  C_BTYPE = 30, C_BFREQ, C_BGAIN, C_BQ, C_BBYP,
  C_THRESH = 40, C_RATIO, C_ATTACK, C_RELEASE, C_KNEE, C_MAKEUP, C_RANGE, C_HOLD,
  C_DELAY = 50,
  C_SGTYPE = 60, C_SGFREQ, C_SGLEVEL,
  C_TRIM = 80, C_FILT,
  C_VTHRESH = 90, C_VHOLD, C_VMIN, C_VLOOK,
};

float db2lin(float db) { return db <= -99.9f ? 0.0f : powf(10.0f, db / 20.0f); }
float lin2db(float lin) { return lin < 1e-5f ? -100.0f : 20.0f * log10f(lin); }
static inline float fast_db2lin(float db) { return expf(db * 0.115129255f); }

// ---------- kind-specific state ----------
typedef struct { Smooth *xp; float *xdb; int *on; float *scratch; Smooth outg[CC_MAXCH]; float outdb[CC_MAXCH]; int outmute[CC_MAXCH]; } Mixer;
typedef struct { int sel[CC_MAXCH]; } Router;
typedef struct { Band band[CC_MAXBANDS]; } Peq;
typedef struct { float thresh, ratio, attack, release, knee, makeup, range, hold; double env, gr; int holdLeft, open; float g; } Dyn;
typedef struct { float *buf; int len, w; float ms; int d; } Delay;
typedef struct { int type; float freq, level; double phase; uint32_t rng; float p[7]; } Sig;
typedef struct { double p[CC_MAXCH]; float share[CC_MAXCH]; } Automix;
// Console-style channel strip: trim/polarity -> HPF -> LPF -> gate -> PEQ -> compressor -> delay -> fader
typedef struct {
  float trimDb; int polarity; Smooth trim;
  int filtByp[2], filtSlope[2]; float filtF[2];      // [0] high-pass, [1] low-pass; slope 0 = 12 dB/oct, 1 = 24
  Coef filt[2][2]; BqState fs[2][2][2];               // [filter][stage][channel]
  Dyn gate, comp; int gateByp, compByp, eqByp, delByp;
  Peq eq; Delay del;
} Chan;
static void filt_update(Chan *x, int f, float rate);
// Voice activity detector: a speech-band side chain (400 Hz - 4 kHz) measured in 10 ms frames.
// Speech is loud against the noise floor, sits in the speech band, and goes up and down with
// syllables (4-8 per second); steady noise, tones and held music chords don't. The main path is
// delayed by the look-ahead so the first syllable isn't cut off when the voice output opens.
#define VAD_HIST 32
typedef struct {
  Coef hp, lp; BqState hs, ls;
  double acc, accFull; int cnt, frameN, frames;
  float nf, hist[VAD_HIST]; int hi;
  float conf; int voice, holdLeft;
  float thresh, holdMs, minLevel, lookMs;
  float *buf; int len, w, d; Smooth g;
} Vad;

static void smooth_set(Smooth *s, float target) { s->target = target; }
static void smooth_jump(Smooth *s, float v) { s->cur = s->target = v; }

// Multiply buf by a ramp from cur to target over n samples, writing into dst (dst may equal src).
static void ramp_mul(Smooth *s, const float *src, float *dst, int n) {
  float a = s->cur, bb = s->target;
  if (a == bb) {
    if (a == 1.0f) { if (dst != src) memcpy(dst, src, n * sizeof(float)); }
    else if (a == 0.0f) memset(dst, 0, n * sizeof(float));
    else for (int t = 0; t < n; t++) dst[t] = src[t] * a;
  } else {
    float step = (bb - a) / n;
    for (int t = 0; t < n; t++) { a += step; dst[t] = src[t] * a; }
    s->cur = bb;
  }
}
static void ramp_mac(Smooth *s, const float *src, float *dst, int n) {
  float a = s->cur, bb = s->target;
  if (a == 0.0f && bb == 0.0f) return;
  if (a == bb) { for (int t = 0; t < n; t++) dst[t] += src[t] * a; return; }
  float step = (bb - a) / n;
  for (int t = 0; t < n; t++) { a += step; dst[t] += src[t] * a; }
  s->cur = bb;
}

static void meter_acc(Block *b, int idx, const float *buf, int n) {
  float pk = b->mPeak[idx]; float sum = 0;
  for (int t = 0; t < n; t++) { float v = fabsf(buf[t]); if (v > pk) pk = v; sum += buf[t] * buf[t]; }
  b->mPeak[idx] = pk; b->mSum[idx] += sum;
}

static void update_target(Block *b, int i) {
  float g = b->mute[i] ? 0.0f : db2lin(b->gdb[i]);
  if (i < CC_MAXCH && b->invert[i]) g = -g;
  smooth_set(&b->gain[i], g);
}

// ---------- coefficients (RBJ Audio EQ Cookbook) ----------
void coef_compute(Coef *c, int type, float freq, float gain, float q, float rate) {
  if (freq < 10) freq = 10;
  if (freq > rate * 0.45f) freq = rate * 0.45f;
  if (q < 0.1f) q = 0.1f;
  if (q > 20) q = 20;
  double A = pow(10.0, gain / 40.0), w0 = 2 * M_PI * freq / rate, cs = cos(w0), sn = sin(w0);
  double alpha = sn / (2 * q), sa = 2 * sqrt(A) * alpha;
  double b0, b1, b2, a0, a1, a2;
  switch (type) {
    case 1: // low shelf
      b0 = A * ((A + 1) - (A - 1) * cs + sa); b1 = 2 * A * ((A - 1) - (A + 1) * cs); b2 = A * ((A + 1) - (A - 1) * cs - sa);
      a0 = (A + 1) + (A - 1) * cs + sa; a1 = -2 * ((A - 1) + (A + 1) * cs); a2 = (A + 1) + (A - 1) * cs - sa; break;
    case 2: // high shelf
      b0 = A * ((A + 1) + (A - 1) * cs + sa); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - sa);
      a0 = (A + 1) - (A - 1) * cs + sa; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - sa; break;
    case 3: // high pass
      b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
    case 4: // low pass
      b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; a0 = 1 + alpha; a1 = -2 * cs; a2 = 1 - alpha; break;
    default: // peak
      b0 = 1 + alpha * A; b1 = -2 * cs; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a1 = -2 * cs; a2 = 1 - alpha / A;
  }
  c->b0 = b0 / a0; c->b1 = b1 / a0; c->b2 = b2 / a0; c->a1 = a1 / a0; c->a2 = a2 / a0;
}

double coef_mag_db(const Coef *c, double f, double rate) {
  double w = 2 * M_PI * f / rate;
  double nr = c->b0 + c->b1 * cos(w) + c->b2 * cos(2 * w), ni = -c->b1 * sin(w) - c->b2 * sin(2 * w);
  double dr = 1 + c->a1 * cos(w) + c->a2 * cos(2 * w), di = -c->a1 * sin(w) - c->a2 * sin(2 * w);
  return 10 * log10((nr * nr + ni * ni) / (dr * dr + di * di));
}

// ---------- create / free ----------
Block *block_new(Kind k, const char *id, int channels, int extra, int first, float rate) {
  if (channels < 1) channels = 1;
  if (channels > CC_MAXCH) channels = CC_MAXCH;
  Block *b = calloc(1, sizeof(Block));
  snprintf(b->id, sizeof b->id, "%s", id);
  b->kind = k; b->channels = channels; b->first = first < 0 ? 0 : first;
  for (int i = 0; i <= CC_MAXCH; i++) { b->gdb[i] = 0; smooth_jump(&b->gain[i], 1.0f); }
  int nin = channels, nout = channels;
  switch (k) {
    case K_INPUT: nin = 0; break;
    case K_OUTPUT: nout = 0; break;
    case K_METER: nout = 0; break;
    case K_SIGGEN: nin = 0; nout = 1; {
      Sig *s = calloc(1, sizeof(Sig)); s->freq = 1000; s->level = -20; s->rng = 0x12345678u; b->x = s; } break;
    case K_MIXER: case K_ROUTER: {
      int outs = extra < 1 ? 1 : (extra > CC_MAXCH ? CC_MAXCH : extra);
      nout = outs;
      if (k == K_MIXER) {
        Mixer *m = calloc(1, sizeof(Mixer));
        m->xp = calloc(nin * outs, sizeof(Smooth)); m->xdb = calloc(nin * outs, sizeof(float)); m->on = calloc(nin * outs, sizeof(int));
        m->scratch = calloc((size_t)nin * CC_MAXFRAMES, sizeof(float));
        for (int o = 0; o < outs; o++) smooth_jump(&m->outg[o], 1.0f);
        b->x = m;
      } else b->x = calloc(1, sizeof(Router));
    } break;
    case K_PEQ: {
      Peq *p = calloc(1, sizeof(Peq));
      b->bands = extra < 1 ? 1 : (extra > CC_MAXBANDS ? CC_MAXBANDS : extra);
      float defs[] = {100, 250, 1000, 4000, 8000, 12000};
      for (int i = 0; i < b->bands; i++) {
        Band *bd = &p->band[i]; bd->type = 0; bd->freq = defs[i % 6]; bd->gain = 0; bd->q = 1; bd->bypass = 0;
        coef_compute(&bd->c, bd->type, bd->freq, bd->gain, bd->q, rate);
      }
      b->x = p;
    } break;
    case K_COMP: case K_GATE: case K_LIMITER: {
      Dyn *d = calloc(1, sizeof(Dyn));
      d->thresh = k == K_GATE ? -50 : (k == K_LIMITER ? -1 : -20); d->ratio = k == K_LIMITER ? 1000 : 4;
      d->attack = k == K_LIMITER ? 0 : (k == K_GATE ? 1 : 5); d->release = k == K_GATE ? 150 : (k == K_LIMITER ? 50 : 100);
      d->knee = k == K_COMP ? 6 : 0; d->range = 60; d->hold = 50; d->g = k == K_GATE ? 0 : 1;
      b->x = d;
    } break;
    case K_DELAY: {
      Delay *d = calloc(1, sizeof(Delay));
      int maxms = extra < 1 ? 1000 : (extra > 10000 ? 10000 : extra);
      b->maxDelay = maxms;
      d->len = (int)(rate * maxms / 1000.0f) + CC_MAXFRAMES + 1;
      d->buf = calloc((size_t)d->len * channels, sizeof(float));
      b->x = d;
    } break;
    case K_CHANNEL: {
      Chan *x = calloc(1, sizeof(Chan));
      x->trim.cur = x->trim.target = 1;
      x->filtByp[0] = x->filtByp[1] = 1; x->filtF[0] = 80; x->filtF[1] = 18000;
      filt_update(x, 0, rate); filt_update(x, 1, rate);
      x->gateByp = x->compByp = 1; x->delByp = 1;
      x->gate.thresh = -50; x->gate.range = 60; x->gate.attack = 1; x->gate.hold = 50; x->gate.release = 150; x->gate.g = 1;
      x->comp.thresh = -20; x->comp.ratio = 3; x->comp.attack = 10; x->comp.release = 120; x->comp.knee = 6;
      b->bands = 6;
      float fr[6] = {100, 250, 800, 2500, 6000, 12000}; int ty[6] = {1, 0, 0, 0, 0, 2};
      for (int i = 0; i < 6; i++) { Band *bd = &x->eq.band[i]; bd->type = ty[i]; bd->freq = fr[i]; bd->q = 0.9f; coef_compute(&bd->c, bd->type, bd->freq, 0, bd->q, rate); }
      b->maxDelay = 500;
      x->del.len = (int)(rate * 0.5f) + CC_MAXFRAMES + 1;
      x->del.buf = calloc((size_t)x->del.len * channels, sizeof(float));
      b->x = x;
    } break;
    case K_VAD: {
      channels = b->channels = 1; nin = 1; nout = extra > 0 ? 1 : 0;
      Vad *v = calloc(1, sizeof(Vad));
      coef_compute(&v->hp, 3, 400, 0, 0.707f, rate); coef_compute(&v->lp, 4, 4000, 0, 0.707f, rate);
      v->frameN = (int)(rate * 0.01f); v->nf = -100; v->thresh = 50; v->holdMs = 400; v->minLevel = -60; v->lookMs = 50;
      v->len = (int)(rate * 0.5f) + CC_MAXFRAMES + 1; v->buf = calloc((size_t)v->len, sizeof(float));
      v->d = (int)lroundf(v->lookMs * rate / 1000.0f);
      b->x = v;
    } break;
    case K_AUTOMIX: nout = channels + 1; {
      Automix *a = calloc(1, sizeof(Automix));
      for (int c = 0; c < channels; c++) a->share[c] = 1.0f / channels;
      b->x = a; } break;
    default: break;
  }
  b->nin = nin; b->nout = nout;
  int bufch = nout > channels ? nout : channels;
  b->out = calloc((size_t)bufch * CC_MAXFRAMES, sizeof(float));
  for (int i = 0; i < CC_MAXCH; i++) b->in[i] = SILENCE;
  return b;
}

void block_free(Block *b) {
  if (!b) return;
  if (b->kind == K_MIXER && b->x) { Mixer *m = b->x; free(m->xp); free(m->xdb); free(m->on); free(m->scratch); }
  if (b->kind == K_DELAY && b->x) free(((Delay *)b->x)->buf);
  if (b->kind == K_CHANNEL && b->x) free(((Chan *)b->x)->del.buf);
  if (b->kind == K_VAD && b->x) free(((Vad *)b->x)->buf);
  free(b->x); free(b->out); free(b);
}

// ---------- parse (control thread) ----------
int block_parse(Block *b, const char *s, int *code, int *i, int *j) {
  int a = 0, c = 0; char w[32] = {0};
  *i = 0; *j = 0;
  const int ch = b->channels;
  switch (b->kind) {
    case K_INPUT: case K_OUTPUT:
      if (sscanf(s, "gain.%d", &a) == 1 && a >= 1 && a <= ch) { *code = C_GAIN; *i = a - 1; return 0; }
      if (sscanf(s, "mute.%d", &a) == 1 && a >= 1 && a <= ch) { *code = C_MUTE; *i = a - 1; return 0; }
      if (sscanf(s, "invert.%d", &a) == 1 && a >= 1 && a <= ch) { *code = C_INV; *i = a - 1; return 0; }
      return -1;
    case K_GAIN:
      if (!strcmp(s, "gain")) { *code = C_GAIN; return 0; }
      if (!strcmp(s, "mute")) { *code = C_MUTE; return 0; }
      if (!strcmp(s, "invert")) { *code = C_INV; return 0; }
      return -1;
    case K_MIXER:
      if (sscanf(s, "input.%d.%31s", &a, w) == 2 && a >= 1 && a <= b->nin) {
        if (!strcmp(w, "gain")) { *code = C_GAIN; *i = a - 1; return 0; }
        if (!strcmp(w, "mute")) { *code = C_MUTE; *i = a - 1; return 0; }
      }
      if (sscanf(s, "output.%d.%31s", &a, w) == 2 && a >= 1 && a <= b->nout) {
        if (!strcmp(w, "gain")) { *code = C_OUTGAIN; *i = a - 1; return 0; }
        if (!strcmp(w, "mute")) { *code = C_OUTMUTE; *i = a - 1; return 0; }
      }
      if (sscanf(s, "crosspoint.%d.%d.%31s", &a, &c, w) == 3 && a >= 1 && a <= b->nin && c >= 1 && c <= b->nout) {
        *i = a - 1; *j = c - 1;
        if (!strcmp(w, "gain")) { *code = C_XGAIN; return 0; }
        if (!strcmp(w, "on")) { *code = C_XON; return 0; }
      }
      return -1;
    case K_ROUTER:
      if (sscanf(s, "select.%d", &a) == 1 && a >= 1 && a <= b->nout) { *code = C_SELECT; *i = a - 1; return 0; }
      return -1;
    case K_PEQ:
      if (!strcmp(s, "bypass")) { *code = C_BYPASS; return 0; }
      if (sscanf(s, "band.%d.%31s", &a, w) == 2 && a >= 1 && a <= b->bands) {
        *i = a - 1;
        if (!strcmp(w, "type")) { *code = C_BTYPE; return 0; }
        if (!strcmp(w, "frequency")) { *code = C_BFREQ; return 0; }
        if (!strcmp(w, "gain")) { *code = C_BGAIN; return 0; }
        if (!strcmp(w, "q")) { *code = C_BQ; return 0; }
        if (!strcmp(w, "bypass")) { *code = C_BBYP; return 0; }
      }
      return -1;
    case K_COMP: case K_GATE: case K_LIMITER: {
      static const struct { const char *n; int c; int kinds; } T[] = {
        {"threshold", C_THRESH, 7}, {"ratio", C_RATIO, 1}, {"attack", C_ATTACK, 3}, {"release", C_RELEASE, 7},
        {"knee", C_KNEE, 1}, {"makeup", C_MAKEUP, 1}, {"range", C_RANGE, 2}, {"hold", C_HOLD, 2}, {"bypass", C_BYPASS, 7},
      };
      int bit = b->kind == K_COMP ? 1 : b->kind == K_GATE ? 2 : 4;
      for (size_t k = 0; k < sizeof T / sizeof T[0]; k++) if (!strcmp(s, T[k].n) && (T[k].kinds & bit)) { *code = T[k].c; return 0; }
      return -1;
    }
    case K_DELAY:
      if (!strcmp(s, "delay")) { *code = C_DELAY; return 0; }
      if (!strcmp(s, "bypass")) { *code = C_BYPASS; return 0; }
      return -1;
    case K_SIGGEN:
      if (!strcmp(s, "type")) { *code = C_SGTYPE; return 0; }
      if (!strcmp(s, "frequency")) { *code = C_SGFREQ; return 0; }
      if (!strcmp(s, "level")) { *code = C_SGLEVEL; return 0; }
      if (!strcmp(s, "mute")) { *code = C_MUTE; *i = 0; return 0; }
      return -1;
    case K_VAD:
      if (!strcmp(s, "threshold")) { *code = C_VTHRESH; return 0; }
      if (!strcmp(s, "hold")) { *code = C_VHOLD; return 0; }
      if (!strcmp(s, "min_level")) { *code = C_VMIN; return 0; }
      if (!strcmp(s, "lookahead")) { *code = C_VLOOK; return 0; }
      return -1;
    case K_AUTOMIX:
      if (sscanf(s, "channel.%d.%31s", &a, w) == 2 && a >= 1 && a <= ch) {
        if (!strcmp(w, "gain")) { *code = C_GAIN; *i = a - 1; return 0; }
        if (!strcmp(w, "mute")) { *code = C_MUTE; *i = a - 1; return 0; }
      }
      if (!strcmp(s, "gain")) { *code = C_GAIN; *i = CC_MAXCH; return 0; }
      if (!strcmp(s, "mute")) { *code = C_MUTE; *i = CC_MAXCH; return 0; }
      return -1;
    case K_CHANNEL: {
      static const struct { const char *n; int c; } DY[] = {
        {"threshold", C_THRESH}, {"ratio", C_RATIO}, {"attack", C_ATTACK}, {"release", C_RELEASE}, {"knee", C_KNEE},
        {"makeup", C_MAKEUP}, {"range", C_RANGE}, {"hold", C_HOLD}, {"bypass", C_BYPASS} };
      if (!strcmp(s, "trim")) { *code = C_TRIM; return 0; }
      if (!strcmp(s, "polarity")) { *code = C_INV; return 0; }
      if (!strcmp(s, "gain")) { *code = C_GAIN; return 0; }
      if (!strcmp(s, "mute")) { *code = C_MUTE; return 0; }
      if (!strcmp(s, "eq.bypass")) { *code = C_BYPASS; *j = 3; return 0; }
      if (!strcmp(s, "delay.bypass")) { *code = C_BYPASS; *j = 4; return 0; }
      if (!strcmp(s, "delay.ms")) { *code = C_DELAY; return 0; }
      for (int f = 0; f < 2; f++) {
        const char *pre = f ? "lpf." : "hpf.";
        if (strncmp(s, pre, 4)) continue;
        *code = C_FILT; *i = f;
        if (!strcmp(s + 4, "bypass")) { *j = 0; return 0; }
        if (!strcmp(s + 4, "frequency")) { *j = 1; return 0; }
        if (!strcmp(s + 4, "slope")) { *j = 2; return 0; }
        return -1;
      }
      for (int g = 1; g <= 2; g++) {
        const char *pre = g == 1 ? "gate." : "comp.";
        size_t L = strlen(pre);
        if (strncmp(s, pre, L)) continue;
        for (size_t k = 0; k < sizeof DY / sizeof DY[0]; k++) if (!strcmp(s + L, DY[k].n)) { *code = DY[k].c; *j = g; return 0; }
        return -1;
      }
      if (sscanf(s, "band.%d.%31s", &a, w) == 2 && a >= 1 && a <= 6) {
        *i = a - 1;
        if (!strcmp(w, "type")) { *code = C_BTYPE; return 0; }
        if (!strcmp(w, "frequency")) { *code = C_BFREQ; return 0; }
        if (!strcmp(w, "gain")) { *code = C_BGAIN; return 0; }
        if (!strcmp(w, "q")) { *code = C_BQ; return 0; }
        if (!strcmp(w, "bypass")) { *code = C_BBYP; return 0; }
      }
      return -1;
    }
    default: return -1;
  }
}

// ---------- apply (audio thread) ----------
void block_apply(Block *b, int code, int i, int j, float v, float rate) {
  switch (b->kind) {
    case K_MIXER: {
      Mixer *m = b->x;
      if (code == C_GAIN) { b->gdb[i] = v; update_target(b, i); }
      else if (code == C_MUTE) { b->mute[i] = v != 0; update_target(b, i); }
      else if (code == C_OUTGAIN || code == C_OUTMUTE) {
        if (code == C_OUTGAIN) m->outdb[i] = v; else m->outmute[i] = v != 0;
        smooth_set(&m->outg[i], m->outmute[i] ? 0 : db2lin(m->outdb[i]));
      } else if (code == C_XGAIN || code == C_XON) {
        int k = i * b->nout + j;
        if (code == C_XGAIN) m->xdb[k] = v; else m->on[k] = v != 0;
        smooth_set(&m->xp[k], m->on[k] ? db2lin(m->xdb[k]) : 0);
      }
      return;
    }
    case K_ROUTER: if (code == C_SELECT) { int s = (int)v; ((Router *)b->x)->sel[i] = s < 0 ? 0 : (s > b->nin ? b->nin : s); } return;
    case K_PEQ: {
      if (code == C_BYPASS) { b->bypass = v != 0; return; }
      Band *bd = &((Peq *)b->x)->band[i];
      if (code == C_BTYPE) bd->type = (int)v; else if (code == C_BFREQ) bd->freq = v; else if (code == C_BGAIN) bd->gain = v;
      else if (code == C_BQ) bd->q = v; else if (code == C_BBYP) { bd->bypass = v != 0; return; }
      coef_compute(&bd->c, bd->type, bd->freq, bd->gain, bd->q, rate);
      return;
    }
    case K_COMP: case K_GATE: case K_LIMITER: {
      Dyn *d = b->x;
      switch (code) {
        case C_THRESH: d->thresh = v; break; case C_RATIO: d->ratio = v < 1 ? 1 : v; break;
        case C_ATTACK: d->attack = v; break; case C_RELEASE: d->release = v; break; case C_KNEE: d->knee = v; break;
        case C_MAKEUP: d->makeup = v; break; case C_RANGE: d->range = v; break; case C_HOLD: d->hold = v; break;
        case C_BYPASS: b->bypass = v != 0; break;
      }
      return;
    }
    case K_VAD: {
      Vad *x = b->x;
      if (code == C_VTHRESH) x->thresh = v; else if (code == C_VHOLD) x->holdMs = v < 0 ? 0 : v;
      else if (code == C_VMIN) x->minLevel = v;
      else if (code == C_VLOOK) { if (v < 0) v = 0; if (v > 500) v = 500; x->lookMs = v; x->d = (int)lroundf(v * rate / 1000.0f); }
      return;
    }
    case K_DELAY: {
      Delay *d = b->x;
      if (code == C_BYPASS) b->bypass = v != 0;
      if (code == C_DELAY) { if (v < 0) v = 0; if (v > b->maxDelay) v = b->maxDelay; d->ms = v; d->d = (int)lroundf(v * rate / 1000.0f); }
      return;
    }
    case K_CHANNEL: {
      Chan *x = b->x;
      switch (code) {
        case C_TRIM: x->trimDb = v; break;
        case C_INV: x->polarity = v != 0; break;
        case C_GAIN: b->gdb[0] = v; update_target(b, 0); return;
        case C_MUTE: b->mute[0] = v != 0; update_target(b, 0); return;
        case C_FILT:
          if (j == 0) x->filtByp[i] = v != 0; else if (j == 1) x->filtF[i] = v; else x->filtSlope[i] = v != 0;
          if (j) { filt_update(x, i, rate); memset(x->fs[i], 0, sizeof x->fs[i]); }
          return;
        case C_DELAY: { if (v < 0) v = 0; if (v > b->maxDelay) v = b->maxDelay; x->del.ms = v; x->del.d = (int)lroundf(v * rate / 1000.0f); return; }
        case C_BTYPE: case C_BFREQ: case C_BGAIN: case C_BQ: case C_BBYP: {
          Band *bd = &x->eq.band[i];
          if (code == C_BTYPE) bd->type = (int)v; else if (code == C_BFREQ) bd->freq = v; else if (code == C_BGAIN) bd->gain = v;
          else if (code == C_BQ) bd->q = v; else { bd->bypass = v != 0; return; }
          coef_compute(&bd->c, bd->type, bd->freq, bd->gain, bd->q, rate);
          return;
        }
        case C_BYPASS:
          if (j == 1) x->gateByp = v != 0; else if (j == 2) x->compByp = v != 0; else if (j == 3) x->eqByp = v != 0; else if (j == 4) x->delByp = v != 0;
          return;
        default: {
          Dyn *d = j == 1 ? &x->gate : &x->comp;
          switch (code) {
            case C_THRESH: d->thresh = v; break; case C_RATIO: d->ratio = v < 1 ? 1 : v; break;
            case C_ATTACK: d->attack = v; break; case C_RELEASE: d->release = v; break; case C_KNEE: d->knee = v; break;
            case C_MAKEUP: d->makeup = v; break; case C_RANGE: d->range = v; break; case C_HOLD: d->hold = v; break;
          }
        }
      }
      { float g = db2lin(x->trimDb); x->trim.target = x->polarity ? -g : g; }
      return;
    }
    case K_SIGGEN: {
      Sig *s = b->x;
      if (code == C_SGTYPE) s->type = (int)v; else if (code == C_SGFREQ) s->freq = v; else if (code == C_SGLEVEL) s->level = v;
      else if (code == C_MUTE) b->mute[0] = v != 0;
      return;
    }
    default:
      if (code == C_GAIN) { b->gdb[i] = v; update_target(b, i); }
      else if (code == C_MUTE) { b->mute[i] = v != 0; update_target(b, i); }
      else if (code == C_INV) { b->invert[i] = v != 0; update_target(b, i); }
      else if (code == C_BYPASS) b->bypass = v != 0;
  }
}

// ---------- dynamics helpers ----------
static float static_gr(float lvl, float T, float R, float W) {
  float over = lvl - T, slope = 1.0f - 1.0f / R;
  if (W > 0) {
    if (2 * over < -W) return 0;
    if (2 * fabsf(over) <= W) { float t = over + W / 2; return slope * t * t / (2 * W); }
  }
  return over > 0 ? slope * over : 0;
}
static double tc(float ms, float rate) { return ms <= 0 ? 0.0 : exp(-1.0 / (ms * 0.001 * rate)); }

// ---------- shared processing helpers (in place) ----------
static void biquad_run(const Coef *cf, BqState *stp, float *buf, int n) {
  BqState st = *stp;
  for (int t = 0; t < n; t++) {
    double x = buf[t], y = cf->b0 * x + st.z1;
    st.z1 = cf->b1 * x - cf->a1 * y + st.z2; st.z2 = cf->b2 * x - cf->a2 * y;
    buf[t] = (float)y;
  }
  *stp = st;
}
static int gate_run(Dyn *d, float *out, int ch, int n, float rate) {
  double ca = tc(d->attack, rate), cr = tc(d->release, rate);
  float floor = fast_db2lin(-d->range), T = db2lin(d->thresh);
  int holdN = (int)(d->hold * 0.001f * rate);
  for (int t = 0; t < n; t++) {
    float pk = 0;
    for (int c = 0; c < ch; c++) { float v = fabsf(out[c * CC_MAXFRAMES + t]); if (v > pk) pk = v; }
    if (pk >= T) { d->open = 1; d->holdLeft = holdN; } else if (d->holdLeft > 0) d->holdLeft--; else d->open = 0;
    double target = d->open ? 0.0 : -d->range;          // smooth in dB, like a console gate
    double k = target > d->env ? ca : cr;
    d->env = target + k * (d->env - target);
    float g = fast_db2lin((float)d->env);
    for (int c = 0; c < ch; c++) out[c * CC_MAXFRAMES + t] *= g;
  }
  (void)floor;
  return d->open;
}
static float comp_run(Dyn *d, float *out, int ch, int n, float rate) {
  double ca = tc(d->attack, rate), cr = tc(d->release, rate); float maxgr = 0;
  for (int t = 0; t < n; t++) {
    float pk = 0;
    for (int c = 0; c < ch; c++) { float v = fabsf(out[c * CC_MAXFRAMES + t]); if (v > pk) pk = v; }
    float target = static_gr(lin2db(pk), d->thresh, d->ratio, d->knee);
    double k = target > d->gr ? ca : cr;
    d->gr = target + k * (d->gr - target);
    if (d->gr > maxgr) maxgr = (float)d->gr;
    float g = fast_db2lin(d->makeup - (float)d->gr);
    for (int c = 0; c < ch; c++) out[c * CC_MAXFRAMES + t] *= g;
  }
  return maxgr;
}
static void filt_update(Chan *x, int f, float rate) {
  int type = f == 0 ? 3 : 4;
  if (x->filtSlope[f]) { coef_compute(&x->filt[f][0], type, x->filtF[f], 0, 0.5412f, rate); coef_compute(&x->filt[f][1], type, x->filtF[f], 0, 1.3066f, rate); }
  else coef_compute(&x->filt[f][0], type, x->filtF[f], 0, 0.7071f, rate);
}

// ---------- process (audio thread) ----------
void block_process(Block *b, int n, float rate) {
  const int ch = b->channels;
  float *out = b->out;
  switch (b->kind) {
    case K_INPUT:
      for (int c = 0; c < ch; c++) { meter_acc(b, c, b->in[c], n); ramp_mul(&b->gain[c], b->in[c], out + c * CC_MAXFRAMES, n); }
      b->mCount += n; break;
    case K_OUTPUT:
      for (int c = 0; c < ch; c++) { ramp_mul(&b->gain[c], b->in[c], out + c * CC_MAXFRAMES, n); meter_acc(b, c, out + c * CC_MAXFRAMES, n); }
      b->mCount += n; break;
    case K_GAIN: {
      // ganged: one gain/mute/invert for every channel
      float g = b->mute[0] ? 0.0f : db2lin(b->gdb[0]); if (b->invert[0]) g = -g;
      b->gain[0].target = g;
      for (int c = 0; c < ch; c++) { Smooth s = b->gain[0]; ramp_mul(&s, b->in[c], out + c * CC_MAXFRAMES, n); if (c == ch - 1) b->gain[0] = s; }
      if (ch == 0) b->gain[0].cur = g;
    } break;
    case K_MIXER: {
      Mixer *m = b->x;
      for (int i = 0; i < b->nin; i++) ramp_mul(&b->gain[i], b->in[i], m->scratch + i * CC_MAXFRAMES, n);
      for (int o = 0; o < b->nout; o++) {
        float *dst = out + o * CC_MAXFRAMES;
        memset(dst, 0, n * sizeof(float));
        for (int i = 0; i < b->nin; i++) ramp_mac(&m->xp[i * b->nout + o], m->scratch + i * CC_MAXFRAMES, dst, n);
        ramp_mul(&m->outg[o], dst, dst, n);
        meter_acc(b, o, dst, n);
      }
      b->mCount += n;
    } break;
    case K_ROUTER: {
      Router *r = b->x;
      for (int o = 0; o < b->nout; o++) {
        int s = r->sel[o];
        memcpy(out + o * CC_MAXFRAMES, s > 0 ? b->in[s - 1] : SILENCE, n * sizeof(float));
      }
    } break;
    case K_PEQ: {
      Peq *p = b->x;
      for (int c = 0; c < ch; c++) {
        float *dst = out + c * CC_MAXFRAMES;
        memcpy(dst, b->in[c], n * sizeof(float));
        if (b->bypass) continue;
        for (int k = 0; k < b->bands; k++) {
          Band *bd = &p->band[k];
          if (bd->bypass) continue;
          if (bd->type == 0 && fabsf(bd->gain) < 0.01f) continue;
          const Coef cf = bd->c; BqState st = bd->s[c];
          for (int t = 0; t < n; t++) {
            double x = dst[t], y = cf.b0 * x + st.z1;
            st.z1 = cf.b1 * x - cf.a1 * y + st.z2; st.z2 = cf.b2 * x - cf.a2 * y;
            dst[t] = (float)y;
          }
          bd->s[c] = st;
        }
      }
    } break;
    case K_COMP: case K_LIMITER: {
      Dyn *d = b->x;
      for (int c = 0; c < ch; c++) memcpy(out + c * CC_MAXFRAMES, b->in[c], n * sizeof(float));
      if (b->bypass) { b->grMeter[0] = 0; d->gr = 0; break; }
      double ca = tc(d->attack, rate), cr = tc(d->release, rate); float maxgr = 0;
      for (int t = 0; t < n; t++) {
        float pk = 0;
        for (int c = 0; c < ch; c++) { float v = fabsf(b->in[c][t]); if (v > pk) pk = v; }
        float target = static_gr(lin2db(pk), d->thresh, d->ratio, d->knee);
        double k = target > d->gr ? ca : cr;
        d->gr = target + k * (d->gr - target);
        if (d->gr > maxgr) maxgr = (float)d->gr;
        float g = fast_db2lin(d->makeup - (float)d->gr);
        for (int c = 0; c < ch; c++) out[c * CC_MAXFRAMES + t] *= g;
      }
      if (maxgr > b->grMeter[0]) b->grMeter[0] = maxgr;
    } break;
    case K_VAD: {
      Vad *x = b->x; const float *in = b->in[0];
      int holdF = (int)(x->holdMs / 10.0f);
      float vmax = 0;
      for (int t = 0; t < n; t++) {
        float s0 = in[t];
        double y = x->hp.b0 * s0 + x->hs.z1; x->hs.z1 = x->hp.b1 * s0 - x->hp.a1 * y + x->hs.z2; x->hs.z2 = x->hp.b2 * s0 - x->hp.a2 * y;
        double z = x->lp.b0 * y + x->ls.z1; x->ls.z1 = x->lp.b1 * y - x->lp.a1 * z + x->ls.z2; x->ls.z2 = x->lp.b2 * y - x->lp.a2 * z;
        x->acc += z * z; x->accFull += (double)s0 * s0;
        if (++x->cnt >= x->frameN) {
          float e = 10.0f * log10f((float)(x->acc / x->cnt) + 1e-12f), ef = 10.0f * log10f((float)(x->accFull / x->cnt) + 1e-12f);
          x->acc = x->accFull = 0; x->cnt = 0;
          if (x->frames++ == 0) x->nf = e;
          // noise floor: drops quickly to quiet frames, creeps up 3 dB/s, so anything steady becomes "noise"
          if (e < x->nf) x->nf += (e - x->nf) * 0.3f; else x->nf += 0.03f;
          if (x->nf < -100) x->nf = -100;
          x->hist[x->hi] = e; x->hi = (x->hi + 1) % VAD_HIST;
          int k = x->frames < VAD_HIST ? x->frames : VAD_HIST; float mean = 0, var = 0;
          for (int q = 0; q < k; q++) mean += x->hist[q];
          mean /= k;
          for (int q = 0; q < k; q++) var += (x->hist[q] - mean) * (x->hist[q] - mean);
          float sd = sqrtf(var / k), snr = e - x->nf, ratio = e - ef;
          float s1 = (snr - 3.0f) / 8.0f, s2 = (sd - 1.0f) / 3.0f, s3 = (ratio + 9.0f) / 6.0f;
          s1 = s1 < 0 ? 0 : s1 > 1 ? 1 : s1; s2 = s2 < 0 ? 0 : s2 > 1 ? 1 : s2; s3 = s3 < 0 ? 0 : s3 > 1 ? 1 : s3;
          float raw = e < x->minLevel ? 0.0f : s1 * s2 * s3;
          x->conf += (raw - x->conf) * (raw > x->conf ? 0.5f : 0.15f);
          if (x->conf * 100.0f >= x->thresh && e >= x->minLevel) { x->voice = 1; x->holdLeft = holdF; }
          else if (x->holdLeft > 0) x->holdLeft--;
          else x->voice = 0;
          smooth_set(&x->g, x->voice ? 1.0f : 0.0f);
        }
        if (x->voice) vmax = 1;
        if (b->nout) {
          x->buf[x->w] = s0;
          int r = x->w - x->d; if (r < 0) r += x->len;
          x->w = (x->w + 1) % x->len;
          // 5 ms fade in and out
          float step = 1.0f / (rate * 0.005f);
          if (x->g.cur < x->g.target) { x->g.cur += step; if (x->g.cur > 1) x->g.cur = 1; }
          else if (x->g.cur > x->g.target) { x->g.cur -= step; if (x->g.cur < 0) x->g.cur = 0; }
          out[t] = x->buf[r] * x->g.cur;
        }
      }
      if (vmax > b->grMeter[0]) b->grMeter[0] = vmax;
      b->grMeter[1] = x->conf * 100.0f;
    } break;
    case K_GATE: {
      Dyn *d = b->x;
      for (int c = 0; c < ch; c++) memcpy(out + c * CC_MAXFRAMES, b->in[c], n * sizeof(float));
      if (b->bypass) { b->grMeter[0] = 1; d->env = 0; break; }
      double ca = tc(d->attack, rate), cr = tc(d->release, rate);
      float floor = fast_db2lin(-d->range), T = db2lin(d->thresh);
      int holdN = (int)(d->hold * 0.001f * rate);
      for (int t = 0; t < n; t++) {
        float pk = 0;
        for (int c = 0; c < ch; c++) { float v = fabsf(b->in[c][t]); if (v > pk) pk = v; }
        if (pk >= T) { d->open = 1; d->holdLeft = holdN; }
        else if (d->holdLeft > 0) d->holdLeft--;
        else d->open = 0;
        double target = d->open ? 0.0 : -d->range;
        double k = target > d->env ? ca : cr;
        d->env = target + k * (d->env - target);
        float g = fast_db2lin((float)d->env);
        for (int c = 0; c < ch; c++) out[c * CC_MAXFRAMES + t] *= g;
      }
      (void)floor;
      b->grMeter[0] = (float)d->open;
    } break;
    case K_DELAY: {
      Delay *d = b->x;
      for (int c = 0; c < ch; c++) {
        float *buf = d->buf + (size_t)c * d->len, *dst = out + c * CC_MAXFRAMES; int w = d->w;
        for (int t = 0; t < n; t++) {
          buf[w] = b->in[c][t];
          int r = w - d->d; if (r < 0) r += d->len;
          dst[t] = b->bypass ? b->in[c][t] : buf[r];
          if (++w >= d->len) w = 0;
        }
        if (c == ch - 1) d->w = w;
      }
    } break;
    case K_METER:
      for (int c = 0; c < ch; c++) meter_acc(b, c, b->in[c], n);
      b->mCount += n; break;
    case K_SIGGEN: {
      Sig *s = b->x; float amp = b->mute[0] ? 0 : db2lin(s->level);
      double inc = 2 * M_PI * s->freq / rate;
      for (int t = 0; t < n; t++) {
        float v;
        if (s->type == 0) { v = (float)sin(s->phase); s->phase += inc; if (s->phase > 2 * M_PI) s->phase -= 2 * M_PI; }
        else {
          s->rng ^= s->rng << 13; s->rng ^= s->rng >> 17; s->rng ^= s->rng << 5;
          float w = (float)((int32_t)s->rng) / 2147483648.0f;
          if (s->type == 1) v = w;
          else { // pink (Paul Kellet)
            float *p = s->p;
            p[0] = 0.99886f * p[0] + w * 0.0555179f; p[1] = 0.99332f * p[1] + w * 0.0750759f;
            p[2] = 0.96900f * p[2] + w * 0.1538520f; p[3] = 0.86650f * p[3] + w * 0.3104856f;
            p[4] = 0.55000f * p[4] + w * 0.5329522f; p[5] = -0.7616f * p[5] - w * 0.0168980f;
            v = (p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6] + w * 0.5362f) * 0.11f; p[6] = w * 0.115926f;
          }
        }
        out[t] = v * amp;
      }
    } break;
    case K_CHANNEL: {
      Chan *x = b->x;
      for (int c = 0; c < ch; c++) {
        Smooth tr = x->trim; ramp_mul(&tr, b->in[c], out + c * CC_MAXFRAMES, n);
        if (c == ch - 1) x->trim = tr;
        meter_acc(b, c, out + c * CC_MAXFRAMES, n);
      }
      for (int f = 0; f < 2; f++) if (!x->filtByp[f])
        for (int c = 0; c < ch; c++) for (int st = 0; st <= x->filtSlope[f]; st++) biquad_run(&x->filt[f][st], &x->fs[f][st][c], out + c * CC_MAXFRAMES, n);
      if (!x->gateByp) b->grMeter[0] = (float)gate_run(&x->gate, out, ch, n, rate); else b->grMeter[0] = 1;
      if (!x->eqByp)
        for (int k = 0; k < 6; k++) {
          Band *bd = &x->eq.band[k];
          if (bd->bypass || (bd->type <= 2 && fabsf(bd->gain) < 0.01f)) continue;
          for (int c = 0; c < ch; c++) biquad_run(&bd->c, &bd->s[c], out + c * CC_MAXFRAMES, n);
        }
      if (!x->compByp) { float gr = comp_run(&x->comp, out, ch, n, rate); if (gr > b->grMeter[1]) b->grMeter[1] = gr; } else x->comp.gr = 0;
      if (!x->delByp) {
        for (int c = 0; c < ch; c++) {
          float *buf = x->del.buf + (size_t)c * x->del.len, *o = out + c * CC_MAXFRAMES; int w = x->del.w;
          for (int t = 0; t < n; t++) { buf[w] = o[t]; int r = w - x->del.d; if (r < 0) r += x->del.len; o[t] = buf[r]; if (++w >= x->del.len) w = 0; }
          if (c == ch - 1) x->del.w = w;
        }
      }
      for (int c = 0; c < ch; c++) {
        Smooth f = b->gain[0]; float *o = out + c * CC_MAXFRAMES; ramp_mul(&f, o, o, n);
        if (c == ch - 1) b->gain[0] = f;
        meter_acc(b, 64 + c, o, n);
      }
      b->mCount += n;
    } break;
    case K_AUTOMIX: {
      Automix *a = b->x;
      const double k = exp(-1.0 / (0.05 * rate));
      float *mix = out + ch * CC_MAXFRAMES;
      for (int c = 0; c < ch; c++) ramp_mul(&b->gain[c], b->in[c], out + c * CC_MAXFRAMES, n); // channel gain into direct outs
      float minShare[CC_MAXCH]; for (int c = 0; c < ch; c++) minShare[c] = 1;
      for (int t = 0; t < n; t++) {
        double sum = 0;
        for (int c = 0; c < ch; c++) { float x = out[c * CC_MAXFRAMES + t]; a->p[c] = x * x + k * (a->p[c] - x * x); sum += a->p[c]; }
        float m = 0; const double eps = 1e-12;
        for (int c = 0; c < ch; c++) {
          float sh = (float)((a->p[c] + eps) / (sum + ch * eps));
          float *o = out + c * CC_MAXFRAMES + t; *o *= sh; m += *o;
          a->share[c] = sh;
        }
        mix[t] = m;
      }
      for (int c = 0; c < ch; c++) { float gr = -lin2db(a->share[c]); if (gr > 60) gr = 60; b->grMeter[c] = gr; }
      (void)minShare;
      ramp_mul(&b->gain[CC_MAXCH], mix, mix, n);
    } break;
    default: break;
  }
}

// ---------- meters (control thread) ----------
void block_meters(Block *b, void (*cb)(void *, const char *, const char *, float), void *ctx) {
  char name[48];
  int n = b->mCount > 0 ? b->mCount : 1;
  switch (b->kind) {
    case K_INPUT: case K_OUTPUT:
      for (int c = 0; c < b->channels; c++) { snprintf(name, sizeof name, "meter.%d", c + 1); cb(ctx, b->id, name, lin2db(b->mPeak[c])); b->mPeak[c] = 0; b->mSum[c] = 0; }
      b->mCount = 0; break;
    case K_MIXER:
      for (int o = 0; o < b->nout; o++) { snprintf(name, sizeof name, "output.%d.level", o + 1); cb(ctx, b->id, name, lin2db(b->mPeak[o])); b->mPeak[o] = 0; b->mSum[o] = 0; }
      b->mCount = 0; break;
    case K_METER:
      for (int c = 0; c < b->channels; c++) {
        snprintf(name, sizeof name, "meter.%d", c + 1); cb(ctx, b->id, name, lin2db(sqrtf(b->mSum[c] / n)));
        snprintf(name, sizeof name, "peak.%d", c + 1); cb(ctx, b->id, name, lin2db(b->mPeak[c]));
        b->mPeak[c] = 0; b->mSum[c] = 0;
      }
      b->mCount = 0; break;
    case K_COMP: case K_LIMITER: cb(ctx, b->id, "gr", b->grMeter[0]); b->grMeter[0] = 0; break;
    case K_GATE: cb(ctx, b->id, "open", b->grMeter[0]); break;
    case K_VAD: {
      Vad *x = b->x;
      cb(ctx, b->id, "voice", b->grMeter[0]); cb(ctx, b->id, "confidence", b->grMeter[1]);
      cb(ctx, b->id, "noise_floor", x->nf < -100 ? -100 : x->nf);
      b->grMeter[0] = (float)x->voice; break;
    }
    case K_AUTOMIX:
      for (int c = 0; c < b->channels; c++) { snprintf(name, sizeof name, "channel.%d.gr", c + 1); cb(ctx, b->id, name, b->grMeter[c]); }
      break;
    case K_CHANNEL: {
      float in = 0, outp = 0;
      for (int c = 0; c < b->channels; c++) { if (b->mPeak[c] > in) in = b->mPeak[c]; if (b->mPeak[64 + c] > outp) outp = b->mPeak[64 + c]; b->mPeak[c] = b->mPeak[64 + c] = 0; b->mSum[c] = b->mSum[64 + c] = 0; }
      b->mCount = 0;
      cb(ctx, b->id, "meter.in", lin2db(in)); cb(ctx, b->id, "meter.out", lin2db(outp));
      cb(ctx, b->id, "gate.open", b->grMeter[0]); cb(ctx, b->id, "comp.gr", b->grMeter[1]); b->grMeter[1] = 0;
      break;
    }
    default: break;
  }
}
