// Church Control audio engine: DSP blocks and the processing graph.
// Real-time rules: the audio thread never allocates, locks or parses. Controls arrive as
// small pre-parsed commands through a lock-free queue (see engine.c).
#ifndef CC_DSP_H
#define CC_DSP_H
#include <stdint.h>
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#define CC_MAXFRAMES 1024   // largest chunk a block processes at once
#define CC_MAXCH 128        // most channels a block or the device can have
#define CC_MAXBANDS 16
#define CC_MAXBLOCKS 512

typedef enum {
  K_INPUT, K_OUTPUT, K_GAIN, K_MIXER, K_ROUTER, K_PEQ, K_COMP, K_GATE, K_LIMITER,
  K_DELAY, K_METER, K_SIGGEN, K_AUTOMIX, K_CHANNEL, K_VAD, K_COUNT
} Kind;

extern const char *KIND_NAMES[K_COUNT];

// Parsed control command applied on the audio thread.
typedef struct { void *block; uint32_t gen; int code, i, j; float v; } Cmd;

// Linear per-chunk ramp to avoid zipper noise.
typedef struct { float cur, target; } Smooth;

typedef struct { double b0, b1, b2, a1, a2; } Coef;
typedef struct { double z1, z2; } BqState;

typedef struct {
  int type;            // 0 peak, 1 lowshelf, 2 highshelf, 3 highpass, 4 lowpass
  float freq, gain, q;
  int bypass;
  Coef c;
  BqState s[CC_MAXCH];
} Band;

typedef struct Block Block;
struct Block {
  char id[64];
  Kind kind;
  int nin, nout;
  int first;              // input/output: first device channel (0-based)
  int channels, bands, maxDelay; // config
  const float *in[CC_MAXCH];      // source buffers (or silence)
  float *out;                     // nout * CC_MAXFRAMES
  // common controls
  Smooth gain[CC_MAXCH + 1];      // per channel (+1 = master/output for mixer/automix)
  float gdb[CC_MAXCH + 1];        // gain in dB as set (mute applied separately)
  int mute[CC_MAXCH + 1], invert[CC_MAXCH];
  int bypass;
  // meters (written by audio thread, read+reset by control thread)
  float mPeak[CC_MAXCH + 1], mSum[CC_MAXCH + 1];
  int mCount;
  float grMeter[CC_MAXCH + 1];    // gain reduction (dB, positive) or gate open (0/1)
  void *x;                        // kind-specific state
};

typedef struct {
  int nblocks;
  Block *blocks[CC_MAXBLOCKS];    // in processing order
  float rate;
  uint32_t gen;
} Graph;

extern const float SILENCE[CC_MAXFRAMES];

Block *block_new(Kind k, const char *id, int channels, int extra, int first, float rate);
void block_free(Block *b);
// Control thread: turn "band.2.gain" into (code,i,j). Returns 0 ok, -1 unknown.
int block_parse(Block *b, const char *ctl, int *code, int *i, int *j);
// Audio thread
void block_apply(Block *b, int code, int i, int j, float v, float rate);
void block_process(Block *b, int n, float rate);
// Control thread: list meter values. cb(name, value) per meter control. Resets accumulators.
void block_meters(Block *b, void (*cb)(void *ctx, const char *blk, const char *name, float v), void *ctx);

float db2lin(float db);
float lin2db(float lin);
void coef_compute(Coef *c, int type, float freq, float gain, float q, float rate);
double coef_mag_db(const Coef *c, double freq, double rate);

#endif
