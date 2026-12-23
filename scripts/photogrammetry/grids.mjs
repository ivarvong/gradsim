const HERE=new URL('.',import.meta.url).pathname,REPO=new URL('../../',import.meta.url).pathname,OUT=process.env.OUT??'/tmp';
// the skin sampled on flat maps: top (s,z), nacelles (s, angle), fins (s,h)
import {writeFileSync} from 'node:fs';
const R=REPO+'web/lab/hero/aircraft/sr71/';const L=await import(R+'lines.js'),{skinAt}=await import(R+'shape.js');
const put=(n,s0,s1,ds,t0,t1,dt,f)=>{const W=Math.round((s1-s0)/ds),H=Math.round((t1-t0)/dt),a=new Float32Array(W*H*3).fill(NaN);for(let j=0;j<H;j++)for(let i=0;i<W;i++){const q=f(s0+(i+.5)*ds,t0+(j+.5)*dt);if(q)a.set(q,(j*W+i)*3)}writeFileSync(`${OUT}/g_${n}.bin`,Buffer.from(a.buffer));writeFileSync(`${OUT}/g_${n}.json`,JSON.stringify({W,H,s0,ds,t0,dt}))};
put('top',0,32,.01,-8.5,8.5,.01,(s,z)=>{const k=skinAt(s,z);if(!(k.d>0.003))return null;const c=L.nacCentre(s),r=L.nacR(s);if(s>17.5&&s<29&&Math.abs(Math.abs(z)-c.z)<r)return null;return[s,k.top,z]});
for(const sd of[-1,1])put(sd<0?'nacL':'nacR',17.52,29,.01,-70,250,.6,(s,a)=>{const c=L.nacCentre(s),r=L.nacR(s),t=a*Math.PI/180;return[s,c.h+r*Math.sin(t),sd*(c.z+r*Math.cos(t))]});
for(const sd of[-1,1])put(sd<0?'finL':'finR',24,30,.005,.6,3.4,.005,(s,h)=>{const e=L.finAt(h);if(s<e.le[0]||s>e.te[0])return null;return[s,h,sd*(e.le[1]+.02)]});
