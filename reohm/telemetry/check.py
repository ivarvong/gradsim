"""Check the local OTLP bridge, including full and unreachable destinations."""
import csv
import json
import os
from pathlib import Path
import socket
import subprocess
import tempfile
from observe import ROOT,collector
from export import payload,send

os.chdir(ROOT)
with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
    path=Path(tmp)
    # Leave the socket unread. Back pressure may discard telemetry, never game input.
    sock=socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM)
    sock.bind(str(path/'slow'))
    sock.setsockopt(socket.SOL_SOCKET,socket.SO_RCVBUF,4096)
    env=dict(os.environ,SDL_AUDIODRIVER='dummy',SDL_VIDEODRIVER='dummy',REOHM_UNCAPPED='1',
             REOHM_SINK=sock.getsockname(),REOHM_PROFILE=str(path/'all.csv'))
    subprocess.run(['target/release/reohm','cartridges/vector.wasm','out/demo.replay'],
                   env=env,check=True,timeout=10)
    with open(path/'all.csv') as f:
        rows=[{k:int(v) for k,v in r.items()} for r in csv.DictReader(f)]
    assert len(rows)==(Path("out/demo.replay").stat().st_size-4)//5  # legacy solo recording
    assert all(a['start_ns']<b['start_ns'] for a,b in zip(rows,rows[1:]))
    stages=[k[:-4] for k in rows[0] if k.endswith('_cpu')]
    messages=list(payload('vector','check',rows[:60],stages,1700000000000000000,[],{}))
    with collector(path) as port:
        assert port
        for kind,body in messages:
            send(port,kind,body)
    for kind in ('metrics','traces'):
        records=[json.loads(s) for s in (path/(kind+'.jsonl')).read_text().splitlines()]
        assert len(records)==1
    try:
        send(port,*messages[0])
    except OSError:
        pass
    else:
        raise AssertionError("Collector did not stop")
    print('Passed saturation, local OTLP ingestion and shutdown checks')
