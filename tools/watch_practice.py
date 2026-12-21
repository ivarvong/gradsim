"""Local spectator page for the recorded dual-control flights. Run practice-flight.mjs first."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
FLIGHTS = {"/watch/" + name: ROOT / "out" / "flights" / (name + ".json")
           for name in ("runway", "power180", "ils")}

# Same-origin wrapper. No model or replay mode in the production app changes.
# Clicking the embedded page interrupts the command stream via the usual handoff.
PLAYER = b"""<!doctype html><meta charset=utf-8><title>GradSim flight review</title>
<meta name=viewport content="width=device-width, initial-scale=1">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%230b1420'/%3E%3Cpath d='M4 17h8l4 4 4-4h8' fill='none' stroke='%233fd0ff' stroke-width='3'/%3E%3C/svg%3E">
<style>
body{background:#08131d;color:#e6eef6;margin:0;font:14px system-ui}
main{display:flex;align-items:center;gap:20px;height:42px;padding:0 16px;white-space:nowrap;overflow:auto}
a{color:#a4e4ff;text-decoration:none} a[aria-current]{color:white;border-bottom:2px solid #83defa}
nav{display:flex;gap:4px}
button{font:inherit;background:transparent;border:1px solid #33475a;border-radius:5px;padding:4px 9px;color:#c8d8e4;cursor:pointer}
button:disabled{opacity:.5;cursor:default}
button:hover:enabled,button[aria-pressed=true]{background:#193d54;border-color:#71c7fa;color:white}
output{margin-left:auto;font-variant-numeric:tabular-nums}
iframe{width:100%;height:calc(100dvh - 42px);border:none;display:block}
@media(max-width:760px){
  main{height:76px;display:grid;grid-template-columns:auto auto auto;gap:0 10px;padding:0 8px;font-size:12px}
  strong{display:none} nav{gap:2px}button{padding:5px 6px}iframe{height:calc(100dvh - 76px)}
}
</style>
<main><strong>GradSim</strong><a href="runway">KHPN circuit</a>
<a href="power180">Power-off 180&deg;</a><a href="ils">KJAC ILS 19</a>
<nav aria-label="Look around without taking control">
<button disabled data-key="F2">Panel</button><button disabled data-key="F3">Power</button><button disabled data-key="F4">Radios</button>
</nav><a id="layers"></a><output>Loading flight...</output></main>
<iframe title="Simulator" allow="gamepad"></iframe>
<script type=module>
const frame=document.querySelector('iframe'), status=document.querySelector('output');
const show=new URLSearchParams(location.search).get('training')==='1';
const layers=document.querySelector('#layers');
layers.href=show?'?training=0':'?training=1';
layers.textContent=show?'Hide training':'Show training';
const active=[...document.querySelectorAll('a')].find(a=>a.pathname===location.pathname);
active.setAttribute('aria-current','page');
const flight=await (await fetch(location.pathname+'.json')).json();
frame.src='/'+flight.url+(show?'&show='+flight.layers:'');
const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
const delay=()=>new Promise(done=>setTimeout(done,100));
async function play(){
  const w=frame.contentWindow;
  while(!w.flightDeck?.read().panel) await delay();
  const deck=w.flightDeck;
  const buttons=[...document.querySelectorAll('button[data-key]')];
  function look(code){
    // Go through the pilot's keyboard bindings without adding a tick to the recording.
    w.dispatchEvent(new w.KeyboardEvent('keydown',{code}));
    w.dispatchEvent(new w.KeyboardEvent('keyup',{code}));
  }
  for(const b of buttons){
    b.disabled=false;
    b.addEventListener('mousedown',e=>e.preventDefault());
    b.onclick=()=>look(b.dataset.key);
    b.title='Toggle '+b.textContent.toLowerCase()+' view ('+b.dataset.key+')';
  }
  window.addEventListener('keydown',e=>{
    if(e.ctrlKey||e.altKey||e.metaKey) return;
    if(!buttons.some(b=>b.dataset.key===e.code) && !(e.code==='Escape' && deck.read().focus)) return;
    e.preventDefault();
    if(!e.repeat) look(e.code);
  });
  function syncLook(){
    const focus=deck.read().focus;
    for(const b of buttons) b.setAttribute('aria-pressed',String(b.textContent.toLowerCase()===focus));
  }
  w.addEventListener('keyup',syncLook);
  new MutationObserver(syncLook).observe(w.document.getElementById('returnLook'),{attributes:true,attributeFilter:['hidden']});
  syncLook();
  for(let n=0;n<flight.commands.length;n++){
    if(deck.read().pilot!=='model') return false;
    if(!(n%10)) status.textContent=clock(n/10)+' / '+clock(flight.seconds);
    const result=await deck.step(flight.commands[n]);
    if(result.interrupted) return false;
  }
  if(w.sim.core.fingerprint()!==flight.fingerprint) throw Error('Flight diverged. Regenerate recordings.');
  return true;
}
play().then(done=>status.textContent=done?'Replay matched':'Pilot has control')
.catch(err=>status.textContent=err.message);
</script>"""


class Review(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        path = urlsplit(self.path).path
        if path in FLIGHTS:
            content, mime = PLAYER, "text/html"
        elif path.endswith(".json") and path[:-5] in FLIGHTS:
            content, mime = FLIGHTS[path[:-5]].read_bytes(), "application/json"
        else:
            return super().do_GET()
        self.send_response(200)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)


if __name__ == "__main__":
    if not all(p.is_file() for p in FLIGHTS.values()):
        raise SystemExit("Run node tools/practice-flight.mjs first.")
    with ThreadingHTTPServer(("127.0.0.1", 0), partial(Review, directory=ROOT / "web")) as server:
        print(f"http://127.0.0.1:{server.server_port}/watch/runway", flush=True)
        server.serve_forever()
