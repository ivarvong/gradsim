const HERE=new URL('.',import.meta.url).pathname,REPO=new URL('../../',import.meta.url).pathname,OUT=process.env.OUT??'/tmp';
// The cockpit this one replaces against the measurements: each needle's pivot, after the best shift of the whole panel (its eye stood elsewhere).
const old=await import(process.env.BEFORE+'/web/lab/hero/aircraft/sr71/build.js'),oc=await import(process.env.BEFORE+'/web/lab/hero/aircraft/sr71/cockpit.js'),nw=await import(REPO+'web/lab/hero/aircraft/sr71/build.js'),nc=await import(REPO+'web/lab/hero/aircraft/sr71/cockpit.js');
const F=await import(process.env.BEFORE+'/web/aircraft/sr71-faces.js');const {PANEL_976}=await import(REPO+'web/aircraft/sr71-faces.js');
const piv=(d,strip)=>{const o={};for(const p of d.parts)if(p.name.startsWith('ckN_')){const h=[p.anim].flat()[0].hinge;o[p.name.slice(4)]=h.point}return o};
const a=piv(old.buildData({only:'cockpit'})),b=piv(nw.buildData({only:'cockpit'}));
console.log('old ids',Object.keys(a).join(' '));
const map={altimeter:'altimeter_100',clock:'clock_hour',spikeL:'spike',spikeR:'spike',bypassL:'byp',bypassR:'byp'};
const rows=Object.keys(a).map(k=>[k,b[k]?k:Object.keys(b).find(n=>n===map[k]||n.split('_')[0]===k)]).filter(([k,n])=>n);
const rel=(p,V)=>[p[2]-V[2],p[1]-V[1],p[0]-V[0]].map(x=>x*1000);
const A=rows.map(([k])=>rel(a[k],oc.EYE)),B=rows.map(([k,n])=>rel(b[n],nc.VIEWPOINT)),med=(v)=>{v=[...v].sort((x,y)=>x-y);return v[v.length>>1]};
const T=[0,1,2].map(j=>med(A.map((p,i)=>B[i][j]-p[j])));const e=A.map((p,i)=>Math.hypot(...p.map((x,j)=>x+T[j]-B[i][j])));
rows.forEach(([k,n],i)=>console.log(k.padEnd(10),n.padEnd(14),'off by',e[i].toFixed(0),'mm',A[i].map((x,j)=>(x+T[j]-B[i][j]).toFixed(0)).join(' ')));
console.log('shift',T.map(x=>x.toFixed(0)),'median',med(e).toFixed(0),'worst',Math.max(...e).toFixed(0));
const D0=F.GAUGES,D1=PANEL_976;
