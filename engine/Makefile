# Builds the audio engine. On the Mac mini: xcode-select --install (once), then `make`.
UNAME := $(shell uname)
CFLAGS ?= -O2 -std=gnu11 -D_DEFAULT_SOURCE -D_DARWIN_C_SOURCE -Wall -Wno-unused-function
LIBS := -lm -lpthread
ifeq ($(UNAME),Darwin)
  LIBS += -framework CoreFoundation -framework CoreAudio -framework AudioToolbox
  CFLAGS += -mmacosx-version-min=12.0
else
  LIBS += -ldl
endif
SRC := src/engine.c src/dsp.c src/sim.c src/vendor/cJSON.c

build/ccaudio: $(SRC) src/dsp.h src/sim.h
	@mkdir -p build
	$(CC) $(CFLAGS) -o $@ $(SRC) $(LIBS)

clean:
	rm -rf build
.PHONY: clean
