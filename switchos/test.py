"""Drive the emulated keyboard and serial console, and capture the actual display."""
import os
import select
import socket
import struct
import subprocess
import time
import zlib
from pathlib import Path

os.chdir(Path(__file__).resolve().parent)
sock = f"out/test-{os.getpid()}.sock"
vm = subprocess.Popen(["./run", "-display", "none", "-monitor", f"unix:{sock},server,nowait"],
                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

def prompt():
    data = b""
    deadline = time.monotonic() + 15
    while not data.endswith(b"switchos # "):
        if not select.select([vm.stdout], [], [], max(0, deadline-time.monotonic()))[0]:
            raise TimeoutError(data)
        chunk = os.read(vm.stdout.fileno(), 4096)
        if not chunk:
            raise RuntimeError(data)
        data += chunk
    return data.replace(b"\r", b"").decode()

def shell(cmd):
    vm.stdin.write((cmd+"\n").encode())
    vm.stdin.flush()
    return prompt().splitlines()[1:-1]

def screen(expected):
    for _ in range(40):
        if shell("cat /run/screen") == [expected]:
            return
        time.sleep(.1)
    raise AssertionError(expected)

def key(name, expected=None):
    monitor.sendall(f"sendkey {name} 40\n".encode())
    time.sleep(.14)
    if expected:
        screen(expected)

def capture(name):
    # QEMU's monitor writes binary PPM. Encode its RGB scanlines as a PNG.
    path = Path(f"out/{name}.ppm")
    path.unlink(missing_ok=True)
    time.sleep(.25)
    monitor.sendall(f"screendump {path}\n".encode())
    for _ in range(50):
        time.sleep(.05)
        if path.exists() and path.stat().st_size >= 1280*720*3:
            break
    header, size, depth, data = path.read_bytes().split(b"\n", 3)
    assert (header,size,depth)==(b"P6",b"1280 720",b"255")
    assert len(data)==1280*720*3 and len(set(data))>50
    def chunk(tag, payload):
        return struct.pack(">I",len(payload))+tag+payload+struct.pack(">I",zlib.crc32(tag+payload))
    raw = b"".join(b"\0"+data[i:i+3840] for i in range(0,len(data),3840))
    png = b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">2I5B",1280,720,8,2,0,0,0))
    path.with_suffix(".png").write_bytes(png+chunk(b"IDAT",zlib.compress(raw))+chunk(b"IEND",b""))
    return data

try:
    prompt()
    assert shell("uname -m; readlink /proc/1/exe")==["aarch64","/init"]
    shell("exit")
    screen("0 false 0")
    monitor = socket.socket(socket.AF_UNIX)
    monitor.connect(sock)
    home = capture("home")
    key("ret","0 true 0")
    key("up","0 true 5")
    assert capture("horizon") != home
    shell("kill $(pidof init | tr ' ' '\\n' | grep -v '^1$')")
    screen("0 false 0")
    key("down","1 false 0")
    key("ret","1 true 0")
    assert capture("system") != home
    key("esc","1 false 0")
    key("down","2 false 0")
    key("ret","2 true 0")
    key("esc","2 false 0")
    key("ret","2 true 0")
    key("ret")
    assert vm.wait(timeout=8)==0
    print("Passed ARM64 boot, shell and launcher recovery, display, navigation and shutdown")
finally:
    if vm.poll() is None:
        vm.kill()
        vm.wait()
    Path(sock).unlink(missing_ok=True)
