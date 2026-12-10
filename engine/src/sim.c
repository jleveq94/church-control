// Simulated Dante inputs for Emulate mode: talkers taking turns, worship music, pink noise, a tone.
// Meant to make meters, gates, compressors and the automixer behave like a real service.
#include "sim.h"
#include <math.h>
#include <string.h>

const char *SIM_NAMES[SIM_COUNT] = { "Silence", "Talker 1", "Talker 2", "Talker 3", "Music L", "Music R", "Pink noise", "Tone 1 kHz", "Kick drum", "Bass guitar" };

static uint32_t rng = 0x9E3779B9u;
static inline float frand(void) { rng ^= rng << 13; rng ^= rng >> 17; rng ^= rng << 5; return (float)rng / 4294967296.0f; }
static inline float nrand(void) { return frand() * 2.0f - 1.0f; }

// simple state-variable band-pass (good enough for formants)
static inline float svf_bp(SimSrc *s, int k, float x, float f, float q, float rate) {
  float g = tanf((float)M_PI * f / rate), r = 1.0f / q;
  float hp = (x - (r + g) * s->svf[k][0] - s->svf[k][1]) / (1 + r * g + g * g);
  float bp = g * hp + s->svf[k][0]; s->svf[k][0] = g * hp + bp;
  float lp = g * bp + s->svf[k][1]; s->svf[k][1] = g * bp + lp;
  return bp;
}
static inline float pink(SimSrc *s) {
  float w = nrand(), *p = s->p;
  p[0] = 0.99886f * p[0] + w * 0.0555179f; p[1] = 0.99332f * p[1] + w * 0.0750759f; p[2] = 0.96900f * p[2] + w * 0.1538520f;
  p[3] = 0.86650f * p[3] + w * 0.3104856f; p[4] = 0.55000f * p[4] + w * 0.5329522f; p[5] = -0.7616f * p[5] - w * 0.0168980f;
  float v = (p[0] + p[1] + p[2] + p[3] + p[4] + p[5] + p[6] + w * 0.5362f) * 0.11f; p[6] = w * 0.115926f;
  return v;
}

// Conversation: who is talking now (1..3), shared by all talker channels.
static double convClock = 0, turnEnd = 0; static int talker = 1;
static const int ORDER[] = { 1, 2, 1, 3, 2, 1 };
static int orderIdx = 0;
static double songT = 0;

void sim_tick(int n, float rate) {
  convClock += n / rate;
  if (convClock >= turnEnd) { orderIdx = (orderIdx + 1) % 6; talker = ORDER[orderIdx]; turnEnd = convClock + 5.0 + frand() * 5.0; }
  songT += n / rate;
}

static float voice(SimSrc *s, int who, float rate) {
  // syllable envelope: a new syllable every 110–260 ms, some silent; formants move per syllable
  if (--s->sylLeft <= 0) {
    s->sylLeft = (int)((0.11f + frand() * 0.15f) * rate);
    s->target = frand() < 0.18f ? 0.0f : 0.35f + frand() * 0.65f;
    s->f1 = 300 + frand() * 500; s->f2 = 900 + frand() * 1400;
  }
  int active = who == talker;
  float tgt = active ? s->target : 0.0f;
  float k = tgt > s->env ? 0.004f : 0.0015f;
  s->env += (tgt - s->env) * k;
  // glottal-ish buzz + breath
  float f0 = (who == 2 ? 205.0f : who == 3 ? 150.0f : 115.0f) * (1.0f + 0.04f * sinf((float)s->vib));
  s->vib += 2 * M_PI * 5.0 / rate;
  s->phase += f0 / rate; if (s->phase >= 1) s->phase -= 1;
  float src = (float)(2 * s->phase - 1) * 0.7f + pink(s) * 0.5f;
  float y = svf_bp(s, 0, src, s->f1, 4.0f, rate) * 1.2f + svf_bp(s, 1, src, s->f2, 6.0f, rate) * 0.8f;
  return y * s->env * 0.9f;
}

static const float CHORDS[4][3] = { { 196.00f, 246.94f, 293.66f }, { 293.66f, 369.99f, 440.00f }, { 164.81f, 196.00f, 246.94f }, { 130.81f, 164.81f, 196.00f } };
static const float BASS[4] = { 98.00f, 73.42f, 82.41f, 65.41f };

static float music(SimSrc *s, int right, float rate) {
  int chord = ((int)(songT / 2.0)) % 4;
  double beat = fmod(songT, 0.5);              // 120 bpm
  float pad = 0;
  for (int i = 0; i < 3; i++) { s->ph[i] += CHORDS[chord][i] * (1 + (right ? 0.002f : -0.002f) * i) / rate; if (s->ph[i] > 1) s->ph[i] -= 1; pad += sinf(2 * (float)M_PI * (float)s->ph[i]); }
  s->ph[3] += BASS[chord] / rate; if (s->ph[3] > 1) s->ph[3] -= 1;
  float bass = sinf(2 * (float)M_PI * (float)s->ph[3]) * 0.8f;
  float kick = beat < 0.12 ? sinf(2 * (float)M_PI * (float)(55.0 * beat - 40.0 * beat * beat)) * expf((float)-beat * 30.0f) * 1.4f : 0;
  double off = fmod(songT + 0.25, 0.5);
  float hat = off < 0.04 ? nrand() * expf((float)-off * 120.0f) * (right ? 0.45f : 0.25f) : 0;
  return (pad * 0.18f + bass * 0.35f + kick + hat) * 0.55f;
}

float sim_sample(SimSrc *s, float rate) {
  float amp = powf(10.0f, s->level / 20.0f), v = 0;
  switch (s->type) {
    case SIM_TALKER1: v = voice(s, 1, rate); break;
    case SIM_TALKER2: v = voice(s, 2, rate); break;
    case SIM_TALKER3: v = voice(s, 3, rate); break;
    case SIM_MUSIC_L: v = music(s, 0, rate); break;
    case SIM_MUSIC_R: v = music(s, 1, rate); break;
    case SIM_PINK: v = pink(s) * 0.7f; break;
    case SIM_TONE: s->phase += 1000.0 / rate; if (s->phase >= 1) s->phase -= 1; v = sinf(2 * (float)M_PI * (float)s->phase); break;
    case SIM_KICK: { double b = fmod(songT, 0.5); v = b < 0.15 ? sinf(2 * (float)M_PI * (float)(55.0 * b - 40.0 * b * b)) * expf((float)-b * 25.0f) : 0; break; }
    case SIM_BASS: { int chord = ((int)(songT / 2.0)) % 4; s->ph[3] += BASS[chord] / rate; if (s->ph[3] > 1) s->ph[3] -= 1; double b = fmod(songT, 0.5); v = sinf(2 * (float)M_PI * (float)s->ph[3]) * (0.6f + 0.4f * expf((float)-b * 6.0f)); break; }
    default: v = 0;
  }
  // a little room noise on live mic channels so gates have something to close on
  if (s->type >= SIM_TALKER1 && s->type <= SIM_TALKER3) v += pink(s) * 0.003f;
  return v * amp;
}

void sim_reset(SimSrc *s, int type, float level) {
  memset(s, 0, sizeof *s);
  s->type = type; s->level = level;
}
