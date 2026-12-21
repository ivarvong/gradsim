"""Exercise the two actual hosts through QEMU's private guest network."""
import os
import sys
from pathlib import Path
import socket
import subprocess
import time

os.chdir(Path(__file__).resolve().parent)
apollo = "--apollo" in sys.argv
umbra = "--umbra" in sys.argv or apollo
monitor = f"out/check-{os.getpid()}.sock"
Path("out").mkdir(exist_ok=True)
with open("out/mac.log","w") as mac, open("out/arm.log","w") as arm:
    host = subprocess.Popen(["./Apollo.command" if apollo else "./Dock.command" if umbra else "./Play.command","--host","127.0.0.1:7373"],
        env=dict(os.environ,SDL_VIDEODRIVER="dummy",SDL_AUDIODRIVER="dummy",REOHM_TRACE="1"),
        stdout=mac, stderr=subprocess.STDOUT)
    vm = None
    try:
        vm = subprocess.Popen(["./arm-run",*(["--apollo"] if apollo else ["--umbra"] if umbra else []),"--join-mac","-display","none","-monitor",
            f"unix:{monitor},server,nowait"],stdout=arm,stderr=subprocess.STDOUT)
        deadline = time.monotonic()+(150 if umbra else 45)
        def wait_for(text):
            while text not in Path("out/arm.log").read_text():
                if time.monotonic()>deadline or vm.poll() is not None or host.poll() is not None:
                    raise RuntimeError("Check out/mac.log and out/arm.log")
                time.sleep(.1)
        wait_for("frame 120 ")
        with socket.socket(socket.AF_UNIX) as sock:
            sock.connect(monitor)
            sock.sendall(b"sendkey w 350\n")
            wait_for("frame 360 ")
            sock.sendall(b"sendkey q\n")
        assert vm.wait(timeout=10)==0 and host.wait(timeout=10)==0
        def frames(name):
            return [s for s in Path(name).read_text().splitlines() if s.startswith("frame ")]
        expected=frames("out/mac.log")
        assert len(expected)>=3 and expected==frames("out/arm.log")
        print(*expected,sep="\n")
    finally:
        for p in (host,vm):
            if p and p.poll() is None:
                p.kill()
                p.wait()
        Path(monitor).unlink(missing_ok=True)
