"""Generate an offline, frame-by-frame report from trace_practice.py JSON files."""
import argparse
import json
from pathlib import Path


def compact(path):
    flight = json.loads(path.read_text())
    gaps = flight["intervals"]
    td = flight["touchdown"]
    commands = flight["commands"]
    callbacks = flight.get("callbacks", [])
    skipped = {b[0] for a, b in zip(callbacks, callbacks[1:]) if b[0] == a[0]}
    # Preserve overlapping GPU intervals. Repeated pass names dominate
    # the report at 60 Hz, so use a shared dictionary for each flight.
    passes = {}
    gpu = []
    for i, span, intervals in flight["gpu"]:
        times = [[passes.setdefault(name, len(passes)), round(a, 2), round(b, 2)]
                 for name, a, b in intervals]
        gpu.append([i, round(span, 2), times])
    return dict(
        skipped=sorted(skipped),
        name={"runway": "KHPN circuit", "power180": "Power-off 180°", "ils": "KJAC ILS 19"}[flight["start"]],
        backend="WebGPU" if flight["renderer"] == "hero" else "WebGL 2 · marine layer",
        size=" × ".join(map(str, flight["size"])), tier=flight["tier"],
        fingerprint=flight["fingerprint"], seconds=len(commands) / 10,
        frames=flight["frames"], ms=flight["ms"], phases=flight["phases"],
        fps=round(flight["frames"] * 1000 / flight["ms"], 3),
        lost=sum(max(0, round(t * .06) - 1) for t in gaps),
        elapsed=[round(t, 2) for t in gaps], ticks=flight["log"]["ticks"], cpu=[round(t, 2) for t in flight["log"]["cpu"]],
        gpu=gpu, passes=list(passes),
        pressure=[round(cmd["axes"]["pitch"] * 100, 2) for cmd in commands],
        trim=[round(cmd["axes"]["trim"] * 100, 2) for cmd in commands],
        wheel=[round(pos * 100, 2) for pos in flight.get("wheel", [])],
        power=[round(cmd["axes"]["throttle"] * 100, 2) for cmd in commands],
        sink=round(td["sinkFpm"]), along=round(td["alongFt"]), across=round(td["acrossFt"], 1),
        loc=flight["maxLoc"], gs=flight["maxGs"],
    )


HTML = """<!doctype html><html lang="en"><meta charset=utf-8>
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>GradSim · C172 flight traces</title>
<style>
*{box-sizing:border-box}body{max-width:1080px;margin:auto;background:#0d171e;color:#e5edf2;font:15px/1.5 system-ui;padding:4vw 3vw}
header,nav,.stats,.line{display:flex;align-items:baseline;gap:16px;flex-wrap:wrap}
header,.line{justify-content:space-between}h1{margin:0 0 10px;font-size:clamp(24px,4vw,36px);font-weight:600;letter-spacing:-1px}
h2{font-weight:500;font-size:18px;margin:0}small,.sub,p{color:#a8bdcb}
nav{gap:8px}button{font:inherit;color:inherit;background:#20303d;cursor:pointer;padding:9px 13px;border:1px solid #304555;border-radius:7px}
button[aria-pressed=true]{background:#b2f2e4;color:#0b2027}button:hover{border-color:#b2f2e4}
#jumps{display:flex;gap:8px;align-items:center;font-size:13px;margin-top:8px}
#jumps button{padding:4px 9px}#jumps[hidden]{display:none}
summary{cursor:pointer;color:#a9ebda}
#passes{font:12px/1.65 ui-monospace,monospace;margin-top:8px}
#passes div{display:grid;grid-template-columns:12em 1fr 5em;gap:8px;align-items:center}
#passes i{background:#203542;height:9px}
#passes b{height:100%;background:#7cd8bd}
#passes span{text-align:right}
.stats{justify-content:space-between;margin:20px 0}b{font-weight:500;font-size:24px;display:block}
article{background:#12232e;border-radius:8px;padding:17px;margin:14px 0}
canvas{display:block;width:100%;height:160px}#readout{font:14px/1.5 ui-monospace,monospace;min-height:3em}
#slider{width:100%;accent-color:#78dbc8}span{white-space:nowrap}#details{font-size:17px}
</style>
<header><h1>C172 flight traces</h1><span class=sub id=source></span></header>
<nav></nav><div class=stats></div>
<article>
<div class=line><h2>Frame time</h2><small><span style="color:#f1b979">Canvas interval</span> · <span style="color:#8fc2fd">CPU</span> · <span id=gtype style="color:#7cd8bd"></span></small></div>
<canvas id=timing></canvas>
<div class=line><h2>Control inputs</h2><small><span style="color:#8fc2fd">Yoke pitch</span> · <span style="color:#7cd8bd">Trim rocker</span> · <span style="color:#e8a2ee">Wheel position</span> · <span style="color:#f1b979">Throttle</span></small></div>
<canvas id=controls></canvas>
<input id=slider type=range aria-label="Select a frame" min=0 step=1>
<div id=readout></div>
<div id=jumps hidden><button id=prev>Previous hitch</button><button id=next>Next hitch</button><small id=miss></small></div>
</article>
<section id=details></section><p id=meta></p>
<details id=sample><summary></summary>
<p>Each bar shows when a GPU pass began and ended within this sample. Work can overlap. These times include waits. The sample arrived asynchronously and may describe an earlier frame.</p>
<div id=passes></div></details>
<p>Use the slider or click either chart to inspect a frame. The orange line measures intervals between new canvas submissions.
The dashed line marks 16.67 ms. The hitch buttons step through intervals over 17 ms. GPU samples are plotted when received and can lag the frame that generated them.
The WebGPU trace spans overlapping passes. WebGL fence latency includes queueing and polling. The plot clips at 50 ms.
Control inputs are sampled every 100 ms of simulated time. Positive pitch pulls back and positive trim moves the wheel nose up. Wheel position is measured at the start of each command.</p>
<script>
const flights=FLIGHT_DATA, $=s=>document.querySelector(s), slider=$('#slider');
let d,times,hitches;
function jump(dir){
 const n=+slider.value;
 slider.value=dir>0?(hitches.find(i=>i>n)??hitches[0]):(hitches.findLast(i=>i<n)??hitches.at(-1));
 draw();
}
$('#prev').onclick=()=>jump(-1);
$('#next').onclick=()=>jump(1);
function paint(canvas,rows,lo,hi,ref,idx) {
 const rect=canvas.getBoundingClientRect(), w=rect.width,h=rect.height,r=devicePixelRatio;
 canvas.width=w*r;canvas.height=h*r;
 const c=canvas.getContext('2d');c.scale(r,r);
 const x=u=>40+u*(w-48),y=v=>h-25-(h-40)*(Math.max(lo,Math.min(hi,v))-lo)/(hi-lo);
 const line=(a,b,x1,y1,col)=>{c.beginPath();c.moveTo(a,b);c.lineTo(x1,y1);c.strokeStyle=col;c.stroke()};
 c.font='12px system-ui';c.fillStyle='#acc3ce';
 for(let v of [lo,ref,hi]){
  c.fillText(v.toFixed(v===ref?1:0),1,y(v)+4);
  if(v===ref)c.setLineDash([4,4]);line(40,y(v),w-8,y(v),'#526572');c.setLineDash([]);
 }
 for(let i=0;i<=4;i++){
  let a=x(i/4);line(a,13,a,h-25,'#2b4251');c.fillText((i*d.ms/4000).toFixed(0)+'s',Math.min(a-6,w-30),h-6);
 }
 for(const [values,col] of rows){
  c.beginPath();c.strokeStyle=col;c.lineWidth=1.25;
  values.forEach(([u,v],i)=>i?c.lineTo(x(u),y(v)):c.moveTo(x(u),y(v)));c.stroke();
 }
 line(x(times[idx]/d.ms),8,x(times[idx]/d.ms),h-23,'#fff');
 canvas.onclick=e=>{slider.value=Math.max(0,times.findIndex(t=>t>=Math.min(1,(e.offsetX-40)/(w-48))*times.at(-1)));draw()};
}
function draw(){
 const n=+slider.value,a=d.input[n];
 const hit=hitches.indexOf(n);
 const reason=d.skipped.includes(n)?' · Skipped animation callback':'';
 $('#miss').textContent=hit===-1?hitches.length+' long intervals':(hit+1)+' of '+hitches.length+reason;
 const row=values=>values.map((v,i)=>[times[i]/d.ms,v]);
 const cmd=values=>d.input.map((j,i)=>[times[i]/d.ms,values[j]]);
 const phase=d.phases.filter(p=>p[2]<=n).at(-1)[0];
 showPasses(n+1);
 paint($('#timing'),[[row(d.elapsed),'#f1b979'],[row(d.cpu),'#8fc2fd'],[d.gpu.filter(([i])=>i>0).map(([i,v])=>[times[i-1]/d.ms,v]),'#7cd8bd']],0,50,1000/60,n);
 paint($('#controls'),[[cmd(d.pressure),'#8fc2fd'],[cmd(d.trim),'#7cd8bd'],[cmd(d.power),'#f1b979'],[d.wheel.length?cmd(d.wheel):[],'#e8a2ee']],-100,100,0,n);
 $('#readout').textContent=(times[n]/1000).toFixed(2)+' s · '+phase+' · Frame '+(n+1)+' · '+d.elapsed[n]+' ms · CPU '+d.cpu[n]+' ms · Pitch '+d.pressure[a]+'% · Trim rate '+d.trim[a]+'%'+(d.wheel.length?' · Wheel '+d.wheel[a]+'%':'')+' · Power '+d.power[a]+'%';
}
function showPasses(frame){
 const box=$('#sample');
 box.hidden=!d.passes.length;
 if(box.hidden)return;
 const [received,span,intervals]=d.gpu.reduce((a,b)=>Math.abs(b[0]-frame)<Math.abs(a[0]-frame)?b:a);
 $('summary').textContent='Nearest GPU sample · received at frame '+received+' · '+span+' ms';
 const rows=$('#passes');
 rows.replaceChildren();
 for(const [name,start,end] of [...intervals].sort((a,b)=>a[1]-b[1])){
  const row=document.createElement('div'),bar=document.createElement('i'),fill=document.createElement('b'),time=document.createElement('span');
  fill.style.marginLeft=(start/span*100)+'%';
  fill.style.width=((end-start)/span*100)+'%';
  bar.append(fill);
  time.textContent=(end-start).toFixed(2)+' ms';
  row.append(d.passes[name],bar,time);
  rows.append(row);
 }
}
function select(f){
 d=f;
 hitches=d.elapsed.map((ms,i)=>ms>17?i:-1).filter(i=>i>=0);
 $('#jumps').hidden=!hitches.length;
 let sum=0;times=d.elapsed.map(v=>sum+=v);
 let tick=0;d.input=d.ticks.map(k=>{const j=Math.min(d.pressure.length-1,Math.floor(tick/12));tick+=k;return j});
 slider.max=d.frames-1;slider.value=d.elapsed.indexOf(Math.max(...d.elapsed));
 for(const b of document.querySelectorAll('nav button'))b.setAttribute('aria-pressed',b.textContent===d.name);
 $('#source').textContent=d.backend+' · '+d.size+' · '+d.tier;
 $('#gtype').textContent=d.backend==='WebGPU'?'GPU span':'Fence latency';
 $('.stats').innerHTML=[[d.fps,'fps'],[d.frames.toLocaleString(),'frames'],[d.lost,'lost slots'],[Math.max(...d.elapsed)+' ms','worst interval'],[Math.max(...d.cpu)+' ms','peak CPU']].map(([v,k])=>'<div><b>'+v+'</b><small>'+k+'</small></div>').join('');
 $('#details').textContent='Touchdown at '+d.along+' ft · '+Math.abs(d.across)+' ft '+(d.across<0?'left':'right')+' · '+d.sink+' fpm';
 $('#meta').textContent='Physics fingerprint '+d.fingerprint+' · '+d.seconds+' s simulated'+(d.gs?' · Peak LOC '+d.loc+' and GS '+d.gs+' above 200 ft':'');
 draw();
}
for(const f of flights){const b=document.createElement('button');b.textContent=f.name;b.onclick=()=>select(f);$('nav').appendChild(b)}
slider.oninput=draw;window.onresize=draw;select(flights[0]);
</script></html>"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("traces", nargs="+", type=Path)
    parser.add_argument("--out", type=Path, default=Path("out/flights/report.html"))
    args = parser.parse_args()
    data = json.dumps([compact(p) for p in args.traces], separators=(",", ":")).replace("<", r"\u003c")
    args.out.write_text(HTML.replace("FLIGHT_DATA", data))
