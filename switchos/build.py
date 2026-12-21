"""Build a deterministic ARM64 Linux initramfs on macOS or Linux."""
import gzip, hashlib, os, struct, subprocess
from pathlib import Path

os.chdir(Path(__file__).resolve().parent)
out = Path("out")
out.mkdir(exist_ok=True)
target = "aarch64-unknown-linux-musl"
subprocess.run(["cargo", "rustc", "--locked", "--release", "--target", target,
                "--", "-C", "linker=rust-lld"], check=True)

def fetch(name, url, digest):
    path = out / name
    if not path.exists():
        subprocess.run(["curl", "-fsSL", "--retry", "3", "-o", str(path)+".part",
                        "https://dl-cdn.alpinelinux.org/alpine/v3.22/" + url], check=True)
        Path(str(path)+".part").replace(path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise SystemExit(f"{path}: checksum mismatch. Check the Alpine release before updating pins.")
    return path

base = "releases/aarch64/netboot/"
linux = fetch("linux", base+"vmlinuz-virt", "ebf299aa6829b15166008db24b076ac0a8b3e778c72ed66be488742aaf05d741").read_bytes()
modules = fetch("modloop", base+"modloop-virt", "fb554a7704d5abbb7a8f2dcd8d6b09f67ceaef86a1ffa5576a9dc6a1a65ec320")
busy = fetch("busy.apk", "main/aarch64/busybox-static-1.37.0-r24.apk", "109b73f1c6cddcc7b4f16daf95fa2c2b907c80fe19287978a30f84c5efdc336c")
# ARM64 EFI zboot wraps the compressed Image.
offset, size = struct.unpack_from("<II", linux, 8)
(out/"Image").write_bytes(gzip.decompress(linux[offset:offset+size]))

archive = bytearray()
def entry(name, data=b"", mode=0o100755):
    fields = [len(archive)+1, mode, 0, 0, 1, 0, len(data), 0, 0, 0, 0, len(name)+1, 0]
    archive.extend(("070701" + "".join(f"{x:08x}" for x in fields) + name + "\0").encode())
    archive.extend(bytes(-len(archive) % 4))
    archive.extend(data)
    archive.extend(bytes(-len(archive) % 4))

for directory in "bin dev etc proc sys tmp root run lib".split():
    entry(directory, mode=0o40755)
entry("init", Path(f"target/{target}/release/switchos").read_bytes())
entry("bin/busybox", subprocess.check_output(["tar", "-xOf", busy, "bin/busybox.static"]))
entry("bin/sh", b"busybox", 0o120777)
entry("etc/os-release", b'NAME=SwitchOS\nVERSION_ID=0.1\nID=switchos\n', 0o100644)
entry("etc/passwd", b"root:x:0:0:root:/root:/bin/sh\n", 0o100644)
def module(path):
    return subprocess.check_output(["unsquashfs","-cat",modules,"modules/6.12.115-0-virt/"+path])

order = {}
for line in module("modules.dep").decode().splitlines():
    path, deps = line.split(":")
    if Path(path).stem in ("virtio_mmio","virtio_input","evdev","virtio-gpu"):
        for dep in [*reversed(deps.split()), path]:
            order[dep] = "/lib/"+Path(dep).name
for dep, dest in order.items():
    entry(dest[1:], module(dep), 0o100644)
entry("etc/modules", "\n".join(order.values()).encode(), 0o100644)
entry("TRAILER!!!", mode=0)
(out/"root.cpio.gz").write_bytes(gzip.compress(archive, mtime=0))
