"""Supervise a desktop session and a private, local OpenTelemetry Collector."""
import collections
import contextlib
import fcntl
import http.client
import os
from pathlib import Path
import queue
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

from export import payload, send
from process import Sampler

ROOT=Path(__file__).resolve().parents[1]
RUNS=ROOT/'out/profiles'
BIN=ROOT/'out/otel/otelcol'
CONFIG=ROOT/'telemetry/collector.yaml'


def new_session():
    RUNS.mkdir(parents=True, exist_ok=True)
    # Only remove old supervisor-owned sessions whose advisory lock is free.
    for old in sorted(RUNS.glob('run-*'),key=lambda p:p.stat().st_mtime,reverse=True)[3:]:
        try:
            with (old/'.reohm').open() as f:
                fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
                shutil.rmtree(old)
        except OSError:
            pass
    path=Path(tempfile.mkdtemp(prefix='run-',dir=RUNS))
    lock=(path/'.reohm').open('x')
    fcntl.flock(lock,fcntl.LOCK_EX)
    return path,lock


@contextlib.contextmanager
def collector(path):
    exe=BIN if BIN.is_file() else shutil.which('otelcol')
    if not exe:
        print('Collector unavailable. Run python3 telemetry/install.py on Apple Silicon. Keeping local counters.',file=sys.stderr)
        yield None
        return
    with socket.socket() as probe:
        probe.bind(('127.0.0.1',0))
        port=probe.getsockname()[1]
    with (path/'collector.log').open('wb') as log:
        child=subprocess.Popen([exe,'--config',CONFIG],cwd=path,stdin=subprocess.DEVNULL,
                               stdout=log,stderr=log,start_new_session=True,
                               env=dict(os.environ,REOHM_PORT=str(port)))
        try:
            for _ in range(80):
                if child.poll() is not None:
                    break
                try:
                    socket.create_connection(('127.0.0.1',port),timeout=.05).close()
                except OSError:
                    time.sleep(.025)
                    continue
                yield port
                return
            print('Collector unavailable, see',log.name,file=sys.stderr)
            yield None
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


class Rolling:
    def __init__(self,path,head):
        self.path,self.head=path,head
        self.file=None

    def put(self,line):
        if self.file is None or self.file.tell()>2**21:
            if self.file:
                self.file.close()
                self.path.replace(self.path.with_suffix('.previous.csv'))
            self.file=self.path.open('wb')
            self.file.write(self.head)
        self.file.write(line)

    def flush(self):
        if self.file:
            self.file.flush()

    def close(self):
        if self.file:
            self.file.close()


def forward(port,q,drops):
    while True:
        item=q.get()
        if item is None:
            return
        try:
            for kind,body in payload(*item):
                send(port,kind,body)
        except (http.client.HTTPException,OSError,ValueError) as e:
            drops['export']+=1
            if drops['export']==1:
                print('Telemetry export failed',e,file=sys.stderr)


def capture(service,cmd,path,sock,port):
    q=queue.Queue(3)
    drops=dict(frame=0,queue=0,export=0)
    if port:
        worker=threading.Thread(target=forward,args=(port,q,drops),daemon=True)
        worker.start()
    sampler=Sampler()
    counters=Rolling(path/'process.csv',b'unix_ns,rss,footprint,cpu_cores\n')
    frames=Rolling(path/'frames.csv',b'')
    epoch=0
    batch,samples,stages,columns=[],[],[],[]
    last=-1
    next_sample=time.monotonic()
    deadline=next_sample+1
    sock.settimeout(.05)
    game=subprocess.Popen(cmd,env=dict(os.environ,REOHM_SINK=sock.getsockname()))
    def stop(*_):
        if game.poll() is None:
            game.terminate()
    signal.signal(signal.SIGTERM,stop)
    signal.signal(signal.SIGINT,stop)
    try:
        while True:
            try:
                line=sock.recv(4096)
            except socket.timeout:
                line=b''
            done=not line and game.poll() is not None
            now=time.monotonic()
            if now>=next_sample and not done:
                sample=sampler.read(game.pid)
                if sample:
                    samples.append(sample)
                    stamp,v=sample
                    counters.put(f"{stamp},{v['rss']},{v.get('footprint','')},{v.get('cpu_cores','')}\n".encode())
                next_sample=now+.25
            if line.startswith(b'@'):
                epoch=int(line[1:])
            elif line.startswith(b'frame,'):
                frames.head=line
                columns=line.decode().strip().split(',')
                stages=[s[:-4] for s in columns if s.endswith('_cpu')]
            elif line and columns and epoch:
                values=list(map(int,line.split(b',')))
                if len(values)!=len(columns):
                    continue
                frame=dict(zip(columns,values))
                drops['frame']+=max(0,frame['frame']-last-1)
                last=frame['frame']
                frames.put(line)
                batch.append(frame)
            if done or now>=deadline or len(batch)>=1024:
                if port and (batch or samples):
                    try:
                        q.put_nowait((service,path.name,batch,stages,epoch,samples,drops.copy()))
                    except queue.Full:
                        drops['queue']+=1
                frames.flush()
                counters.flush()
                batch,samples=[],[]
                deadline=now+1
            if done:
                break
    finally:
        stop()
        game.wait()
        frames.close()
        counters.close()
        if port:
            try:
                q.put(None,timeout=.5)
            except queue.Full:
                pass
            worker.join(timeout=2)
        (path/'loss.txt').write_text(str(drops)+'\n')
    return game.returncode


def main():
    service,*cmd=sys.argv[1:]
    if os.environ.get('REOHM_OBSERVE')=='0' or 'REOHM_TRACE' in os.environ:
        os.execvp(cmd[0],cmd)
    path,lock=new_session()
    print('Reohm profile',path,flush=True)
    with lock, tempfile.TemporaryDirectory(dir='/tmp') as tmp, socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM) as sock:
        sock.bind(tmp+'/frames')
        with collector(path) as port:
            return capture(service,cmd,path,sock,port)


if __name__=='__main__':
    sys.exit(main())
