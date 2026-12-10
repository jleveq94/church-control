#ifndef CC_SIM_H
#define CC_SIM_H
#include <stdint.h>
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

enum { SIM_SILENCE, SIM_TALKER1, SIM_TALKER2, SIM_TALKER3, SIM_MUSIC_L, SIM_MUSIC_R, SIM_PINK, SIM_TONE, SIM_KICK, SIM_BASS, SIM_COUNT };
extern const char *SIM_NAMES[SIM_COUNT];

typedef struct {
  int type; float level;                  // level: dB (peak-ish)
  double phase, vib, ph[4];
  float p[7], env, target, f1, f2, svf[2][2];
  int sylLeft;
} SimSrc;

void sim_reset(SimSrc *s, int type, float level);
void sim_tick(int n, float rate);          // advance the shared clocks (who is talking, the song)
float sim_sample(SimSrc *s, float rate);
#endif
