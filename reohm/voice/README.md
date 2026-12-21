# Reohm voice

From the reohm directory, open Voice.command on an Apple Silicon Mac. It transcribes a synthesized English sample, keeps Parakeet Unified English 0.6B loaded, and waits for input. Press Enter to start recording and Enter to stop, or wait ten seconds. Type q at the idle prompt to quit. Allow Terminal microphone access when prompted. Recordings stay in memory and transcripts go to the terminal. No transcript triggers actions.

This is a native host demo. It grants no microphone access to cartridges. It runs independently of the game, agent gateway and Cloudflare. No network is needed after setup.

## Host layers

- inference.rs defines a generic Model with typed inputs, outputs and failures. A Session owns the loaded model and measures load and inference separately.
- speech.rs checks mono 16 kHz signed PCM16 WAV input, caps utterances at 30 seconds and exposes a Recognizer contract. A simple 20 ms energy gate suppresses silence. Background sound can still produce text.
- parakeet.rs owns the native model and typed variants. parakeet.c adapts the pinned sherpa-onnx C API. The default 600 uses offline greedy transducer decoding. The optional stream variant processes buffered audio in 560 ms chunks with partial output. It does not perform live concurrent decoding while the microphone is open.
- capture.c and main.rs handle SDL3 microphone access, the user prompt, file limits and timing. The ARM test uses WAV files and has no capture code.

## Rebuild and compare

Install Rust, Apple command-line tools, SDL3, pkg-config, Python 3, curl, tar and ffmpeg. Setup downloads versioned assets to ignored out/voice and checks their SHA-256 digests before extraction. The demo uses macOS say to synthesize the prompt. Supply your own out/voice/prompt.wav if no system voice is available.

```sh
python3 voice/setup.py 600
voice/build
voice/run 600
voice/run 600 --mic
voice/run 600 out/voice/prompt.wav 5
python3 voice/setup.py 110 stream
voice/run 110
voice/run stream
rustc --edition=2021 --test voice/main.rs -o out/voice/tests
out/voice/tests
```

To convert another file, run `ffmpeg -i input.m4a -ar 16000 -ac 1 -c:a pcm_s16le sample.wav` then `voice/run 600 sample.wav`. Decoding times exclude file parsing and model loading. Peak memory is the process high-water RSS, including model initialization. RTF is decode time divided by input duration.

## ARM64 Linux smoke test

Uses the sibling SwitchOS kernel and root image. Requires QEMU, Zig (tested with 0.14.1), ar and cpio. The isolated test overlay supplies glibc and the Linux inference libraries. The original SwitchOS boot files are unchanged.

```sh
python3 ../switchos/build.py
rustup target add aarch64-unknown-linux-gnu
python3 voice/setup.py 600 110 arm
voice/build arm
voice/arm-test 600
voice/arm-test 600 offline/test_wavs/0.wav
voice/arm-test 110
```

The Cortex-A57 CPU model with four virtual cores exercises the ARMv8 instruction path. The 600 test gives the guest 4096 MiB, the 110 test 1024 MiB. Both run CPU-only, offline, without swap. Check the transcript and guest exit=0. Guest RAM includes the test files. This is a compatibility check. It cannot predict physical Switch latency, sustained thermals, available RAM alongside games, headset support or battery life. Benchmark those on a Linux-capable handheld before selecting the shipping default.

## Model provenance

[NVIDIA Parakeet Unified English 0.6B](https://huggingface.co/nvidia/parakeet-unified-en-0.6b) uses the NVIDIA Open Model License. The INT8 transducer exports and the longer sample come from [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models). [NVIDIA Parakeet TDT-CTC 110M](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m) uses CC BY 4.0. The smaller build is the CTC export by csukuangfj quantized to INT8 by [VocaHQ](https://huggingface.co/VocaHQ/sherpa-onnx-nemo-parakeet-tdt-ctc-110m-en-int8). No weights are checked in.
