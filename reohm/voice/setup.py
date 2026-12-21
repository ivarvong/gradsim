"""Fetch hash-pinned speech assets; no package installs or network during inference."""
from pathlib import Path
from subprocess import run
import hashlib
import os
import sys

root = Path(__file__).resolve().parent.parent / "out/voice"
root.mkdir(parents=True, exist_ok=True)
os.chdir(root)
releases = "https://github.com/k2-fsa/sherpa-onnx/releases/download/"
version = "v1.13.8"


def fetch(name, url, digest):
    path = Path(name)
    temp = Path(name + ".partial")
    if not path.exists():
        print("Downloading", name, flush=True)
        run(["curl", "-fsSL", "--retry", "2", url, "-o", temp], check=True)
    source = path if path.exists() else temp
    with source.open("rb") as f:
        sha = hashlib.sha256()
        for part in iter(lambda: f.read(1024 * 1024), b""):
            sha.update(part)
    if sha.hexdigest() != digest:
        raise SystemExit(f"Checksum mismatch: {source}")
    if source == temp:
        temp.replace(path)
    return path


def library(target, digest):
    bundle = f"sherpa-onnx-{version}-{target}-lib.tar.bz2"
    archive = fetch(target + ".tar.bz2", releases + version + "/" + bundle, digest)
    run(["tar", "xf", archive], check=True)


def unified(folder, variant, digest):
    name = f"sherpa-onnx-nemo-parakeet-unified-en-0.6b-int8-{variant}.tar.bz2"
    archive = fetch(folder + ".tar.bz2", releases + "asr-models/" + name, digest)
    Path(folder).mkdir(exist_ok=True)
    run(["tar", "xf", archive, "-C", folder, "--strip-components=1"], check=True)


def debian(package, digest):
    archive = fetch(package.split("/")[-1], "https://deb.debian.org/debian/pool/main/g/" + package, digest)
    Path("deb").mkdir(exist_ok=True)
    payload = run(["ar", "p", archive, "data.tar.xz"], check=True, capture_output=True)
    run(["tar", "-C", "deb", "-xf", "-"], input=payload.stdout, check=True)


targets = set(sys.argv[1:] or ["600"])
if targets - {"600", "110", "stream", "arm"}:
    raise SystemExit("usage: setup.py [600] [110] [stream] [arm]")
fetch("c-api.h", f"https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/{version}/sherpa-onnx/c-api/c-api.h",
      "2a1b95084be8fd1deb3228fcad2fd3f7f0258b64582f7402281ec174c7b7f4ce")
library("osx-arm64-shared", "ae77050cdae565496059d96f5ab33d77b397a0864282a4e4a26e3b3b3effb948")
if "600" in targets:
    unified("offline", "non-streaming", "99f63605b3a85a54c250c0869670a687b7d6598a47bf2421515e1f839a76e150")
if "stream" in targets:
    unified("unified", "streaming-560ms", "dd2c2698f102eafbf0ee54bdfd7cd842ec00fa6cf2475cbbb048887f794ff52e")
if "110" in targets:
    url = ("https://huggingface.co/VocaHQ/sherpa-onnx-nemo-parakeet-tdt-ctc-110m-en-int8/"
           "resolve/43869f73831659dd8b0ccee617ee42474b7aa974/")
    fetch("model.int8.onnx", url + "model.int8.onnx", "9177a9146cf32ee0cc8152276ef95116f312018d316be37ccf57f7efea81fc1a")
    fetch("tokens.txt", url + "tokens.txt", "450e56bd2f036fe5b6aa821865838cc5aa9d8b0106134ce9a9ba0664abe6cd10")
if "arm" in targets:
    library("linux-aarch64-shared-cpu", "fb98b80628a383909bf83626daca2e0d0ffc93bf1f7d222eaaa4282b388f072f")
    debian("glibc/libc6_2.36-9+deb12u14_arm64.deb", "01f4330719fd4f65580e16ea5a0527f372fca750e8f588d26deaf09f2d3b1cf4")
    debian("gcc-12/libgcc-s1_12.2.0-14+deb12u1_arm64.deb", "576926b283613db80168ddf76380a3bd877602778cf0d226caa7bfbfa71eacf3")
    debian("gcc-12/libstdc++6_12.2.0-14+deb12u1_arm64.deb", "26e138c677a985775331373828a6c286c551ff397cb735d00e2383cb273d1cb2")
if not Path("prompt.wav").exists():
    run(["say","-v","Samantha","-o","prompt.aiff","Compare the latest frame times, then run the tests again."], check=True)
    run(["ffmpeg","-loglevel","error","-i","prompt.aiff","-ar","16000","-ac","1","-bitexact","prompt.wav"],check=True)
    if Path("prompt.wav").stat().st_size <= 44:
        raise SystemExit("No speech synthesized. Supply a 16 kHz mono PCM16 file in out/voice/prompt.wav.")
