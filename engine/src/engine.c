// Church Control audio engine ("ccaudio").
// Runs the DSP graph on the Mac mini's audio device (Dante Virtual Soundcard) and takes commands
// from the control runtime over a localhost-only TCP socket, one JSON object per line.
//
//   ccaudio --port 1720 --device "Dante Virtual Soundcard" --rate 48000 --block 64
//   ccaudio --backend null --inputs 8 --outputs 8      (no hardware; timing-driven, for testing)
//   ccaudio --offline --inputs 8 --outputs 8           (renders only on "run" commands, for tests)
//
// Threads: the audio callback (real time) and the control loop. They share only: a lock-free
// command queue, an atomic pointer for swapping in a new graph, and meter accumulators.
#define MINIAUDIO_IMPLEMENTATION
#define MA_NO_DECODING
#define MA_NO_ENCODING
#define MA_NO_GENERATION
#define MA_NO_RESOURCE_MANAGER
#define MA_NO_NODE_GRAPH
#define MA_NO_ENGINE
#include "vendor/miniaudio.h"
#include "vendor/cJSON.h"
#include "dsp.h"
#include "sim.h"

#include <arpa/inet.h>
#include <errno.h>
#include <math.h>
#include <netinet/in.h>
#include <netinet/tcp.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/select.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#define VERSION "0.3.0"
#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0 /* macOS: SIGPIPE is ignored instead (see main) */
#endif
#define QSIZE 16384

// ---------- shared state ----------
static struct {
  float rate; int block; int devIn, devOut; int offline;
  char mode[16], deviceName[256], deviceWanted[256], backend[16];
  _Atomic(Graph *) pending;   // control -> audio
  _Atomic(Graph *) retired;   // audio -> control (to free)
  Graph *cur;                 // audio thread only
  _Atomic uint32_t curGen;
  Cmd q[QSIZE]; _Atomic uint32_t qHead, qTail;
  float *devBuf;              // devIn * CC_MAXFRAMES, deinterleaved input
  _Atomic uint32_t cpuMilli, cpuPeakMilli, callbacks, xruns;
  double lastCb;
  ma_device device; ma_context ctx; int deviceOk;
  // Emulate mode: simulated Dante inputs, output to the computer's speakers (muted until asked)
  int simIn, playbackOnly; SimSrc sim[CC_MAXCH]; float *simBuf; float monitorDb, monitorCur;
  // System mute: every Dante output to silence (ramped over 50 ms). Meters still show the signal.
  _Atomic int sysMute; float sysGain;
} E;

static double now_s(void) { struct timespec ts; clock_gettime(CLOCK_MONOTONIC, &ts); return ts.tv_sec + ts.tv_nsec * 1e-9; }

static int q_push(const Cmd *c) {
  uint32_t h = atomic_load_explicit(&E.qHead, memory_order_relaxed), t = atomic_load_explicit(&E.qTail, memory_order_acquire);
  if (h - t >= QSIZE) return -1;
  E.q[h % QSIZE] = *c;
  atomic_store_explicit(&E.qHead, h + 1, memory_order_release);
  return 0;
}

// ---------- audio processing (audio thread, or control thread in offline mode) ----------
static void process(const float *in, float *out, int n) {
  double t0 = now_s();
  Graph *g = atomic_exchange(&E.pending, NULL);
  if (g) { Graph *old = E.cur; E.cur = g; atomic_store(&E.retired, old); }
  Graph *G = E.cur;
  // drain control commands
  uint32_t t = atomic_load_explicit(&E.qTail, memory_order_relaxed), h = atomic_load_explicit(&E.qHead, memory_order_acquire);
  while (t != h) {
    Cmd *c = &E.q[t % QSIZE];
    if (G && c->gen == G->gen) block_apply((Block *)c->block, c->code, c->i, c->j, c->v, E.rate);
    t++;
  }
  atomic_store_explicit(&E.qTail, t, memory_order_release);

  memset(out, 0, sizeof(float) * n * E.devOut);
  if (!G) goto done;
  for (int off = 0; off < n; off += CC_MAXFRAMES) {
    int m = n - off < CC_MAXFRAMES ? n - off : CC_MAXFRAMES;
    for (int c = 0; c < E.devIn; c++) {
      float *d = E.devBuf + c * CC_MAXFRAMES;
      for (int k = 0; k < m; k++) d[k] = in ? in[(off + k) * E.devIn + c] : 0.0f;
    }
    for (int b = 0; b < G->nblocks; b++) {
      Block *B = G->blocks[b];
      if (B->kind == K_INPUT)
        for (int c = 0; c < B->channels; c++) B->in[c] = B->first + c < E.devIn ? E.devBuf + (B->first + c) * CC_MAXFRAMES : SILENCE;
      block_process(B, m, E.rate);
      if (B->kind == K_OUTPUT)
        for (int c = 0; c < B->channels; c++) {
          int dc = B->first + c; if (dc >= E.devOut) continue;
          const float *s = B->out + c * CC_MAXFRAMES;
          for (int k = 0; k < m; k++) out[(off + k) * E.devOut + dc] += s[k];
        }
    }
  }
done:;
  {
    float target = atomic_load(&E.sysMute) ? 0.0f : 1.0f, g = E.sysGain;
    if (g != target || target == 0.0f) {
      float step = 1.0f / (E.rate * 0.05f);
      for (int k = 0; k < n; k++) {
        if (g < target) { g += step; if (g > target) g = target; } else if (g > target) { g -= step; if (g < target) g = target; }
        for (int c = 0; c < E.devOut; c++) out[k * E.devOut + c] *= g;
      }
      E.sysGain = g;
    }
  }
  if (n <= 0) return;
  double t1 = now_s(), budget = n / E.rate;
  uint32_t load = (uint32_t)((t1 - t0) / budget * 1000.0);
  uint32_t prev = atomic_load(&E.cpuMilli);
  atomic_store(&E.cpuMilli, (prev * 15 + load) / 16);
  if (load > atomic_load(&E.cpuPeakMilli)) atomic_store(&E.cpuPeakMilli, load);
  if (E.lastCb > 0 && t0 - E.lastCb > budget * 2.5 && !strcmp(E.mode, "device")) atomic_fetch_add(&E.xruns, 1);
  E.lastCb = t0;
  atomic_fetch_add(&E.callbacks, 1);
}

#define SIM_CHUNK 1024
static void data_cb(ma_device *dev, void *out, const void *in, ma_uint32 n) {
  (void)dev;
  float *o = (float *)out;
  if (!E.simIn) process((const float *)in, o, (int)n);
  else {
    for (ma_uint32 off = 0; off < n; off += SIM_CHUNK) {
      int m = (int)(n - off < SIM_CHUNK ? n - off : SIM_CHUNK);
      for (int k = 0; k < m; k++) for (int c = 0; c < E.simIn; c++) E.simBuf[k * E.simIn + c] = sim_sample(&E.sim[c], E.rate);
      sim_tick(m, E.rate);
      process(E.simBuf, o + (size_t)off * E.devOut, m);
    }
  }
  // listening level (emulate mode); ramps to avoid clicks
  if (E.monitorDb < 0 || E.monitorCur != 1.0f) {
    float target = E.monitorDb <= -99.9f ? 0.0f : powf(10.0f, E.monitorDb / 20.0f), g = E.monitorCur, step = (target - g) / (n ? n : 1);
    for (ma_uint32 k = 0; k < n; k++) { g += step; for (int c = 0; c < E.devOut; c++) o[k * E.devOut + c] *= g; }
    E.monitorCur = target;
  }
}

// ---------- graph building (control thread) ----------
static int find_block(Block **list, int n, const char *id) {
  for (int i = 0; i < n; i++) if (!strcmp(list[i]->id, id)) return i;
  return -1;
}
static void graph_free(Graph *g) {
  if (!g) return;
  for (int i = 0; i < g->nblocks; i++) block_free(g->blocks[i]);
  free(g);
}

// Returns a graph or NULL with errors appended to errs (a cJSON array).
static Graph *graph_build(cJSON *j, cJSON *errs) {
  static uint32_t gen = 0;
  cJSON *blocks = cJSON_GetObjectItem(j, "blocks"), *wires = cJSON_GetObjectItem(j, "wires");
  int nb = cJSON_GetArraySize(blocks);
  if (nb > CC_MAXBLOCKS) { cJSON_AddItemToArray(errs, cJSON_CreateString("Too many audio blocks")); return NULL; }
  Block **list = calloc(nb ? nb : 1, sizeof(Block *));
  int count = 0, bad = 0;
  cJSON *it;
  cJSON_ArrayForEach(it, blocks) {
    const char *id = cJSON_GetStringValue(cJSON_GetObjectItem(it, "id"));
    const char *kind = cJSON_GetStringValue(cJSON_GetObjectItem(it, "kind"));
    int k = -1;
    for (int i = 0; kind && i < K_COUNT; i++) if (!strcmp(kind, KIND_NAMES[i])) k = i;
    char msg[160];
    if (!id || k < 0) { snprintf(msg, sizeof msg, "Audio block %s has unknown kind %s", id ? id : "?", kind ? kind : "?"); cJSON_AddItemToArray(errs, cJSON_CreateString(msg)); bad = 1; continue; }
    if (find_block(list, count, id) >= 0) { snprintf(msg, sizeof msg, "Audio block %s is defined twice", id); cJSON_AddItemToArray(errs, cJSON_CreateString(msg)); bad = 1; continue; }
    double chd = cJSON_GetNumberValue(cJSON_GetObjectItem(it, "channels")); int ch = chd != chd || chd < 1 ? 1 : (int)chd;
    double ex = cJSON_GetNumberValue(cJSON_GetObjectItem(it, "extra")); int extra = ex != ex ? 0 : (int)ex;
    double fi = cJSON_GetNumberValue(cJSON_GetObjectItem(it, "first")); int first = fi != fi ? 0 : (int)fi - 1;
    list[count++] = block_new((Kind)k, id, ch, extra, first, E.rate);
  }
  // wires: each input pin takes exactly one source
  int maxEdges = cJSON_GetArraySize(wires);
  int *from = calloc(maxEdges + 1, sizeof(int)), *to = calloc(maxEdges + 1, sizeof(int)), ne = 0;
  cJSON_ArrayForEach(it, wires) {
    const char *fs = cJSON_GetStringValue(cJSON_GetObjectItem(it, "from")), *ts = cJSON_GetStringValue(cJSON_GetObjectItem(it, "to"));
    int fp = (int)cJSON_GetNumberValue(cJSON_GetObjectItem(it, "fromPin")), tp = (int)cJSON_GetNumberValue(cJSON_GetObjectItem(it, "toPin"));
    int fi2 = fs ? find_block(list, count, fs) : -1, ti = ts ? find_block(list, count, ts) : -1;
    char msg[200];
    if (fi2 < 0 || ti < 0) { snprintf(msg, sizeof msg, "Audio wire %s:%d -> %s:%d points at a missing block", fs ? fs : "?", fp, ts ? ts : "?", tp); cJSON_AddItemToArray(errs, cJSON_CreateString(msg)); bad = 1; continue; }
    Block *F = list[fi2], *T = list[ti];
    if (fp < 1 || fp > F->nout || tp < 1 || tp > T->nin) { snprintf(msg, sizeof msg, "Audio wire %s:%d -> %s:%d uses a pin that doesn't exist", fs, fp, ts, tp); cJSON_AddItemToArray(errs, cJSON_CreateString(msg)); bad = 1; continue; }
    if (T->in[tp - 1] != SILENCE) { snprintf(msg, sizeof msg, "%s input %d has two sources; an input takes one wire", ts, tp); cJSON_AddItemToArray(errs, cJSON_CreateString(msg)); bad = 1; continue; }
    T->in[tp - 1] = F->out + (size_t)(fp - 1) * CC_MAXFRAMES;
    from[ne] = fi2; to[ne] = ti; ne++;
  }
  // topological order (Kahn); a loop is an error, as in Q-SYS
  int *indeg = calloc(count + 1, sizeof(int)), *order = calloc(count + 1, sizeof(int)), no = 0;
  for (int e = 0; e < ne; e++) if (from[e] != to[e]) indeg[to[e]]++; else bad = 1;
  int *queue = calloc(count + 1, sizeof(int)), qh = 0, qt = 0;
  for (int i = 0; i < count; i++) if (!indeg[i]) queue[qt++] = i;
  while (qh < qt) {
    int v = queue[qh++]; order[no++] = v;
    for (int e = 0; e < ne; e++) if (from[e] == v && from[e] != to[e] && --indeg[to[e]] == 0) queue[qt++] = to[e];
  }
  if (no < count) { cJSON_AddItemToArray(errs, cJSON_CreateString("Audio wiring has a feedback loop. Remove the wire that feeds a block's output back into itself.")); bad = 1; }
  Graph *g = NULL;
  if (!bad) {
    g = calloc(1, sizeof(Graph));
    g->rate = E.rate; g->gen = ++gen; g->nblocks = count;
    for (int i = 0; i < count; i++) g->blocks[i] = list[order[i]];
  } else for (int i = 0; i < count; i++) block_free(list[i]);
  free(list); free(from); free(to); free(indeg); free(order); free(queue);
  return g;
}

// The control thread's view of the live graph (the one most recently handed to the audio thread).
static Graph *live;

static void free_retired(void) {
  Graph *r = atomic_exchange(&E.retired, NULL);
  if (r) graph_free(r);
}

static int install(Graph *g) {
  // wait until the audio thread has taken any earlier graph
  for (int i = 0; i < 400 && atomic_load(&E.pending); i++) { if (E.offline) break; usleep(5000); }
  if (E.offline) { Graph *old = E.cur; E.cur = g; graph_free(old); live = g; atomic_store(&E.curGen, g->gen); return 0; }
  Graph *prev = atomic_exchange(&E.pending, g);
  if (prev) graph_free(prev); // never reached the audio thread
  live = g; atomic_store(&E.curGen, g->gen);
  for (int i = 0; i < 200 && atomic_load(&E.pending); i++) usleep(2000);
  free_retired();
  return 0;
}

// ---------- control socket ----------
static int client = -1;

static void send_json(cJSON *o) {
  if (client < 0) { cJSON_Delete(o); return; }
  char *s = cJSON_PrintUnformatted(o);
  size_t len = strlen(s);
  s = realloc(s, len + 2); s[len] = '\n'; s[len + 1] = 0;
  size_t off = 0;
  while (off < len + 1) {
    ssize_t w = send(client, s + off, len + 1 - off, MSG_NOSIGNAL);
    if (w <= 0) { if (errno == EINTR) continue; close(client); client = -1; break; }
    off += (size_t)w;
  }
  free(s); cJSON_Delete(o);
}

static void reply(cJSON *req, int ok, const char *err) {
  cJSON *r = cJSON_CreateObject();
  cJSON *id = cJSON_GetObjectItem(req, "id");
  if (id) cJSON_AddItemToObject(r, "id", cJSON_Duplicate(id, 1));
  cJSON_AddBoolToObject(r, "ok", ok);
  if (err) cJSON_AddStringToObject(r, "error", err);
  send_json(r);
}

static int apply_set(const char *blk, const char *ctl, double v, char *err, size_t errlen) {
  if (!live) { snprintf(err, errlen, "No audio design loaded"); return -1; }
  for (int i = 0; i < live->nblocks; i++) {
    Block *b = live->blocks[i];
    if (strcmp(b->id, blk)) continue;
    Cmd c = {0}; c.block = b; c.gen = live->gen; c.v = (float)v;
    if (block_parse(b, ctl, &c.code, &c.i, &c.j)) { snprintf(err, errlen, "%s has no control %s", blk, ctl); return -1; }
    if (q_push(&c)) { snprintf(err, errlen, "Command queue full"); return -1; }
    if (E.offline) process(NULL, (float[CC_MAXCH]){0}, 0); // apply now
    return 0;
  }
  snprintf(err, errlen, "No audio block %s", blk);
  return -1;
}

struct mctx { cJSON *arr; };
static void meter_cb(void *ctx, const char *blk, const char *name, float v) {
  cJSON *row = cJSON_CreateArray();
  cJSON_AddItemToArray(row, cJSON_CreateString(blk));
  cJSON_AddItemToArray(row, cJSON_CreateString(name));
  cJSON_AddItemToArray(row, cJSON_CreateNumber(roundf(v * 10) / 10));
  cJSON_AddItemToArray(((struct mctx *)ctx)->arr, row);
}
static cJSON *collect_meters(void) {
  cJSON *arr = cJSON_CreateArray();
  struct mctx m = { arr };
  if (live && (E.offline || !atomic_load(&E.pending)))
    for (int i = 0; i < live->nblocks; i++) block_meters(live->blocks[i], meter_cb, &m);
  return arr;
}

static cJSON *status_obj(void) {
  cJSON *o = cJSON_CreateObject();
  cJSON_AddStringToObject(o, "type", "status");
  cJSON_AddStringToObject(o, "mode", E.mode);
  cJSON_AddStringToObject(o, "device", E.deviceName);
  cJSON_AddNumberToObject(o, "rate", E.rate);
  cJSON_AddNumberToObject(o, "block", E.block);
  cJSON_AddNumberToObject(o, "inputs", E.devIn);
  cJSON_AddNumberToObject(o, "outputs", E.devOut);
  cJSON_AddNumberToObject(o, "cpu", atomic_load(&E.cpuMilli) / 10.0);
  cJSON_AddNumberToObject(o, "cpuPeak", atomic_exchange(&E.cpuPeakMilli, 0) / 10.0);
  cJSON_AddNumberToObject(o, "xruns", atomic_load(&E.xruns));
  cJSON_AddNumberToObject(o, "callbacks", atomic_load(&E.callbacks));
  cJSON_AddNumberToObject(o, "blocks", live ? live->nblocks : 0);
  cJSON_AddStringToObject(o, "version", VERSION);
  cJSON_AddNumberToObject(o, "simInputs", E.simIn);
  cJSON_AddNumberToObject(o, "monitor", E.monitorDb);
  cJSON_AddBoolToObject(o, "sysMute", atomic_load(&E.sysMute));
  return o;
}

static float gen_sample(cJSON *spec, long t) {
  if (!spec) return 0;
  const char *type = cJSON_GetStringValue(cJSON_GetObjectItem(spec, "type"));
  double level = cJSON_GetNumberValue(cJSON_GetObjectItem(spec, "level")); if (level != level) level = 0;
  double amp = pow(10, level / 20), f = cJSON_GetNumberValue(cJSON_GetObjectItem(spec, "freq"));
  double start = cJSON_GetNumberValue(cJSON_GetObjectItem(spec, "start")); if (start != start) start = 0;
  double stop = cJSON_GetNumberValue(cJSON_GetObjectItem(spec, "stop"));
  if (t < start * E.rate || (stop == stop && t >= stop * E.rate)) return 0;
  if (!type) return 0;
  if (!strcmp(type, "impulse")) return t == (long)(start * E.rate) ? (float)amp : 0;
  if (!strcmp(type, "sine")) return (float)(amp * sin(2 * M_PI * f * t / E.rate));
  if (!strcmp(type, "dc")) return (float)amp;
  return 0;
}

static void cmd_run(cJSON *req) {
  if (!E.offline) { reply(req, 0, "run works only with --offline"); return; }
  long frames = (long)cJSON_GetNumberValue(cJSON_GetObjectItem(req, "frames"));
  const char *cap = cJSON_GetStringValue(cJSON_GetObjectItem(req, "capture"));
  cJSON *inputs = cJSON_GetObjectItem(req, "input");
  FILE *f = cap ? fopen(cap, "wb") : NULL;
  if (cap && !f) { reply(req, 0, "cannot open capture file"); return; }
  int blk = E.block;
  float *in = calloc((size_t)blk * (E.devIn ? E.devIn : 1), sizeof(float)), *out = calloc((size_t)blk * (E.devOut ? E.devOut : 1), sizeof(float));
  for (long done = 0; done < frames; done += blk) {
    int n = frames - done < blk ? (int)(frames - done) : blk;
    for (int c = 0; c < E.devIn; c++) {
      char key[16]; snprintf(key, sizeof key, "%d", c + 1);
      cJSON *spec = cJSON_GetObjectItem(inputs, key);
      for (int k = 0; k < n; k++) in[k * E.devIn + c] = gen_sample(spec, done + k);
    }
    process(in, out, n);
    if (f) fwrite(out, sizeof(float), (size_t)n * E.devOut, f);
  }
  if (f) fclose(f);
  free(in); free(out);
  reply(req, 1, NULL);
}

static void handle(char *line) {
  cJSON *req = cJSON_Parse(line);
  if (!req) return;
  const char *cmd = cJSON_GetStringValue(cJSON_GetObjectItem(req, "cmd"));
  char err[200] = {0};
  if (!cmd) { cJSON_Delete(req); return; }
  if (!strcmp(cmd, "load")) {
    cJSON *errs = cJSON_CreateArray();
    Graph *g = graph_build(cJSON_GetObjectItem(req, "graph"), errs);
    cJSON *r = cJSON_CreateObject();
    cJSON *id = cJSON_GetObjectItem(req, "id"); if (id) cJSON_AddItemToObject(r, "id", cJSON_Duplicate(id, 1));
    if (g) { install(g); cJSON_AddBoolToObject(r, "ok", 1); cJSON_AddNumberToObject(r, "blocks", g->nblocks); cJSON_Delete(errs); }
    else { cJSON_AddBoolToObject(r, "ok", 0); cJSON_AddItemToObject(r, "errors", errs); }
    send_json(r);
  } else if (!strcmp(cmd, "set")) {
    const char *b = cJSON_GetStringValue(cJSON_GetObjectItem(req, "block")), *c = cJSON_GetStringValue(cJSON_GetObjectItem(req, "ctl"));
    int rc = b && c ? apply_set(b, c, cJSON_GetNumberValue(cJSON_GetObjectItem(req, "value")), err, sizeof err) : -1;
    if (cJSON_GetObjectItem(req, "id") || rc) reply(req, rc == 0, rc ? (err[0] ? err : "bad set") : NULL);
  } else if (!strcmp(cmd, "setmany")) {
    cJSON *items = cJSON_GetObjectItem(req, "items"), *it; int fails = 0;
    cJSON_ArrayForEach(it, items) {
      const char *b = cJSON_GetStringValue(cJSON_GetArrayItem(it, 0)), *c = cJSON_GetStringValue(cJSON_GetArrayItem(it, 1));
      if (!b || !c || apply_set(b, c, cJSON_GetNumberValue(cJSON_GetArrayItem(it, 2)), err, sizeof err)) fails++;
    }
    if (cJSON_GetObjectItem(req, "id") || fails) reply(req, fails == 0, fails ? err : NULL);
  } else if (!strcmp(cmd, "meters")) {
    cJSON *r = cJSON_CreateObject();
    cJSON *id = cJSON_GetObjectItem(req, "id"); if (id) cJSON_AddItemToObject(r, "id", cJSON_Duplicate(id, 1));
    cJSON_AddBoolToObject(r, "ok", 1);
    cJSON_AddItemToObject(r, "v", collect_meters());
    send_json(r);
  } else if (!strcmp(cmd, "status") || !strcmp(cmd, "hello")) {
    cJSON *r = status_obj();
    cJSON *id = cJSON_GetObjectItem(req, "id"); if (id) cJSON_AddItemToObject(r, "id", cJSON_Duplicate(id, 1));
    cJSON_AddBoolToObject(r, "ok", 1);
    send_json(r);
  } else if (!strcmp(cmd, "siminput")) {
    int ch = (int)cJSON_GetNumberValue(cJSON_GetObjectItem(req, "ch")), type = (int)cJSON_GetNumberValue(cJSON_GetObjectItem(req, "type"));
    double lv = cJSON_GetNumberValue(cJSON_GetObjectItem(req, "level"));
    if (ch >= 1 && ch <= E.simIn && type >= 0 && type < SIM_COUNT) { sim_reset(&E.sim[ch - 1], type, lv == lv ? (float)lv : -18.0f); reply(req, 1, NULL); }
    else reply(req, 0, "bad siminput");
  } else if (!strcmp(cmd, "sysmute")) {
    cJSON *v = cJSON_GetObjectItem(req, "on");
    atomic_store(&E.sysMute, cJSON_IsTrue(v) || (cJSON_IsNumber(v) && v->valuedouble != 0));
    reply(req, 1, NULL);
  } else if (!strcmp(cmd, "monitor")) {
    double g = cJSON_GetNumberValue(cJSON_GetObjectItem(req, "gain"));
    if (g == g) E.monitorDb = (float)(g < -100 ? -100 : g > 6 ? 6 : g);
    reply(req, 1, NULL);
  } else if (!strcmp(cmd, "run")) {
    cmd_run(req);
  } else if (!strcmp(cmd, "quit")) {
    reply(req, 1, NULL);
    exit(0);
  } else reply(req, 0, "unknown command");
  cJSON_Delete(req);
}

// ---------- device ----------
static int contains_ci(const char *hay, const char *needle) {
  if (!needle || !*needle) return 1;
  size_t n = strlen(needle);
  for (; *hay; hay++) if (!strncasecmp(hay, needle, n)) return 1;
  return 0;
}

static void list_devices(void) {
  ma_device_info *pb, *cp; ma_uint32 npb, ncp;
  if (ma_context_get_devices(&E.ctx, &pb, &npb, &cp, &ncp) != MA_SUCCESS) return;
  fprintf(stderr, "Capture devices:\n");
  for (ma_uint32 i = 0; i < ncp; i++) fprintf(stderr, "  %s\n", cp[i].name);
  fprintf(stderr, "Playback devices:\n");
  for (ma_uint32 i = 0; i < npb; i++) fprintf(stderr, "  %s\n", pb[i].name);
}

static int open_device(int wantIn, int wantOut) {
  ma_backend nullb[] = { ma_backend_null };
  int isNull = !strcmp(E.backend, "null");
  if (ma_context_init(isNull ? nullb : NULL, isNull ? 1 : 0, NULL, &E.ctx) != MA_SUCCESS) { fprintf(stderr, "No audio backend\n"); return -1; }
  ma_device_info *pb, *cp; ma_uint32 npb = 0, ncp = 0;
  ma_device_id *capId = NULL, *pbId = NULL;
  if (ma_context_get_devices(&E.ctx, &pb, &npb, &cp, &ncp) == MA_SUCCESS && E.deviceWanted[0]) {
    for (ma_uint32 i = 0; i < ncp; i++) if (contains_ci(cp[i].name, E.deviceWanted)) { capId = &cp[i].id; break; }
    for (ma_uint32 i = 0; i < npb; i++) if (contains_ci(pb[i].name, E.deviceWanted)) { pbId = &pb[i].id; snprintf(E.deviceName, sizeof E.deviceName, "%s", pb[i].name); break; }
    if ((!capId && !E.playbackOnly) || !pbId) { fprintf(stderr, "Audio device \"%s\" not found.\n", E.deviceWanted); list_devices(); return -2; }
  }
  ma_device_config cfg = ma_device_config_init(E.playbackOnly && !isNull ? ma_device_type_playback : ma_device_type_duplex);
  cfg.sampleRate = (ma_uint32)E.rate;
  cfg.periodSizeInFrames = (ma_uint32)E.block;
  cfg.performanceProfile = ma_performance_profile_low_latency;
  cfg.capture.pDeviceID = capId; cfg.capture.format = ma_format_f32; cfg.capture.channels = isNull ? wantIn : 0;
  cfg.playback.pDeviceID = pbId; cfg.playback.format = ma_format_f32; cfg.playback.channels = isNull ? wantOut : 0;
  cfg.capture.shareMode = ma_share_mode_shared; cfg.playback.shareMode = ma_share_mode_shared;
  cfg.noPreSilencedOutputBuffer = MA_TRUE; cfg.noClip = MA_FALSE;
  cfg.dataCallback = data_cb;
  if (ma_device_init(&E.ctx, &cfg, &E.device) != MA_SUCCESS) { fprintf(stderr, "Could not open the audio device\n"); return -3; }
  E.devIn = E.simIn ? E.simIn : (int)E.device.capture.channels; E.devOut = (int)E.device.playback.channels;
  if (E.devIn > CC_MAXCH) E.devIn = CC_MAXCH;
  if (E.devOut > CC_MAXCH) E.devOut = CC_MAXCH;
  if (!E.deviceName[0]) snprintf(E.deviceName, sizeof E.deviceName, "%s", E.device.playback.name);
  E.devBuf = calloc((size_t)(E.devIn ? E.devIn : 1) * CC_MAXFRAMES, sizeof(float));
  if (ma_device_start(&E.device) != MA_SUCCESS) { fprintf(stderr, "Could not start the audio device\n"); return -4; }
  E.deviceOk = 1;
  fprintf(stderr, "Audio running: %s, %d in / %d out, %.0f Hz, block %d\n", E.deviceName, E.devIn, E.devOut, E.rate, E.block);
  return 0;
}

// ---------- main ----------
int main(int argc, char **argv) {
  int port = 1720, wantIn = 8, wantOut = 8;
  E.rate = 48000; E.block = 64; snprintf(E.backend, sizeof E.backend, "default");
  for (int i = 1; i < argc; i++) {
    const char *a = argv[i], *v = i + 1 < argc ? argv[i + 1] : "";
    if (!strcmp(a, "--port")) { port = atoi(v); i++; }
    else if (!strcmp(a, "--device")) { snprintf(E.deviceWanted, sizeof E.deviceWanted, "%s", v); i++; }
    else if (!strcmp(a, "--rate")) { E.rate = (float)atof(v); i++; }
    else if (!strcmp(a, "--block")) { E.block = atoi(v); i++; }
    else if (!strcmp(a, "--inputs")) { wantIn = atoi(v); i++; }
    else if (!strcmp(a, "--outputs")) { wantOut = atoi(v); i++; }
    else if (!strcmp(a, "--backend")) { snprintf(E.backend, sizeof E.backend, "%s", v); i++; }
    else if (!strcmp(a, "--offline")) E.offline = 1;
    else if (!strcmp(a, "--sim-inputs")) { E.simIn = atoi(v); i++; }
    else if (!strcmp(a, "--playback-only")) E.playbackOnly = 1;
    else if (!strcmp(a, "--monitor")) { E.monitorDb = (float)atof(v); i++; }
    else if (!strcmp(a, "--list")) { ma_context_init(NULL, 0, NULL, &E.ctx); list_devices(); return 0; }
    else if (!strcmp(a, "--version")) { printf("%s\n", VERSION); return 0; }
  }
  if (E.simIn < 0) E.simIn = 0;
  if (E.simIn > CC_MAXCH) E.simIn = CC_MAXCH;
  if (E.simIn) {
    wantIn = E.simIn;
    E.simBuf = calloc((size_t)E.simIn * SIM_CHUNK, sizeof(float));
    for (int c = 0; c < E.simIn; c++) sim_reset(&E.sim[c], SIM_SILENCE, -18);
  }
  E.monitorCur = E.monitorDb <= -99.9f ? 0.0f : powf(10.0f, E.monitorDb / 20.0f);
  if (E.block < 16) E.block = 16;
  if (E.block > CC_MAXFRAMES) E.block = CC_MAXFRAMES;
  signal(SIGPIPE, SIG_IGN);

  if (E.offline) {
    snprintf(E.mode, sizeof E.mode, "offline"); snprintf(E.deviceName, sizeof E.deviceName, "offline renderer");
    E.devIn = wantIn > CC_MAXCH ? CC_MAXCH : wantIn; E.devOut = wantOut > CC_MAXCH ? CC_MAXCH : wantOut;
    E.devBuf = calloc((size_t)(E.devIn ? E.devIn : 1) * CC_MAXFRAMES, sizeof(float));
  } else {
    snprintf(E.mode, sizeof E.mode, "%s", !strcmp(E.backend, "null") ? "null" : "device");
    int rc = open_device(wantIn, wantOut);
    if (rc) return 10 - rc; // 12 = device not found, 13 = open failed, 14 = start failed
  }

  // control socket: localhost only, never on the control or Dante NICs
  int srv = socket(AF_INET, SOCK_STREAM, 0), one = 1;
  setsockopt(srv, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
#ifdef SO_NOSIGPIPE
  setsockopt(srv, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#endif
  struct sockaddr_in sa = {0}; sa.sin_family = AF_INET; sa.sin_port = htons((uint16_t)port); sa.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  if (bind(srv, (struct sockaddr *)&sa, sizeof sa) || listen(srv, 2)) { fprintf(stderr, "Control port %d busy\n", port); return 20; }
  fprintf(stderr, "ccaudio %s listening on 127.0.0.1:%d (%s)\n", VERSION, port, E.mode);

  char buf[1 << 20]; size_t have = 0;
  double lastMeters = 0, lastStatus = 0; uint32_t lastCallbacks = 0; double lastCbCheck = now_s();
  for (;;) {
    fd_set rf; FD_ZERO(&rf); FD_SET(srv, &rf); int mx = srv;
    if (client >= 0) { FD_SET(client, &rf); if (client > mx) mx = client; }
    struct timeval tv = { 0, 33000 };
    int r = select(mx + 1, &rf, NULL, NULL, &tv);
    if (r < 0 && errno != EINTR) break;
    if (r > 0 && FD_ISSET(srv, &rf)) {
      int c = accept(srv, NULL, NULL);
      if (c >= 0) {
        if (client >= 0) close(client); // newest controller wins
        client = c; have = 0;
        setsockopt(client, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
        cJSON *h = status_obj(); cJSON_ReplaceItemInObject(h, "type", cJSON_CreateString("hello")); send_json(h);
      }
    }
    if (client >= 0 && FD_ISSET(client, &rf)) {
      ssize_t n = recv(client, buf + have, sizeof buf - have - 1, 0);
      if (n <= 0) { close(client); client = -1; have = 0; }
      else {
        have += (size_t)n; buf[have] = 0;
        char *start = buf, *nl;
        while ((nl = memchr(start, '\n', have - (size_t)(start - buf)))) { *nl = 0; if (nl > start) handle(start); start = nl + 1; }
        have -= (size_t)(start - buf); memmove(buf, start, have);
        if (have >= sizeof buf - 1) have = 0; // line too long: drop
      }
    }
    free_retired();
    double t = now_s();
    if (client >= 0 && !E.offline && t - lastMeters >= 0.066) {
      lastMeters = t;
      cJSON *m = collect_meters();
      if (cJSON_GetArraySize(m)) { cJSON *o = cJSON_CreateObject(); cJSON_AddStringToObject(o, "type", "meters"); cJSON_AddItemToObject(o, "v", m); send_json(o); }
      else cJSON_Delete(m);
    }
    if (client >= 0 && t - lastStatus >= 1.0) { lastStatus = t; send_json(status_obj()); }
    // device watchdog: if callbacks stop for 3 s the device went away (DVS restarted, unplugged). Exit so the runtime restarts us.
    if (!E.offline && t - lastCbCheck >= 3.0) {
      uint32_t cb = atomic_load(&E.callbacks);
      if (cb == lastCallbacks) { fprintf(stderr, "Audio device stopped delivering audio\n"); return 30; }
      lastCallbacks = cb; lastCbCheck = t;
    }
  }
  return 0;
}
