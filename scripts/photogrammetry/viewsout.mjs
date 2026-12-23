const HERE=new URL('.',import.meta.url).pathname,REPO=new URL('../../',import.meta.url).pathname,OUT=process.env.OUT??'/tmp';
// The outside photographs' cameras in the drawn airframe's body axes, for a 16:9 still of the renderer: /root/work/viewsout.json
import {readFileSync,writeFileSync} from 'node:fs';const R=REPO+'web/lab/hero/aircraft/sr71/';const {hung,turned}=await import(R+'rig.js'),{S_CG}=await import(R+'lines.js');
const C=JSON.parse(readFileSync(HERE+'camsout.json')),o={},W=1600,H=900;
for(const [v,c] of Object.entries(C)){const E=c.E,n=a=>{const l=Math.hypot(...a);return a.map(x=>x/l)};
 // rows: right, down, forward over (s,h,z); position solves E p = 0
 const A=E.map(r=>r.slice(0,3)),b=E.map(r=>-r[3]);const det=(m)=>m[0][0]*(m[1][1]*m[2][2]-m[1][2]*m[2][1])-m[0][1]*(m[1][0]*m[2][2]-m[1][2]*m[2][0])+m[0][2]*(m[1][0]*m[2][1]-m[1][1]*m[2][0]);const D=det(A),p=[0,1,2].map(j=>det(A.map((r,i)=>r.map((x,k)=>k===j?b[i]:x)))/D);
 const k=Math.min(W/c.size[0],1e9),f=c.f*k,oy=(c.size[1]*k-H)/2,px=c.pp[0]*k,py=c.pp[1]*k-oy;const col=j=>{const m=[0,0,0];m[j]=1;return [0,1,2].map(i=>det(A.map((r,a)=>r.map((x,k)=>k===i?m[a]:x)))/D)};const d=q=>n(turned([-q[0],q[1],q[2]]));
 o[v]={eye:hung([S_CG-p[0],p[1],p[2]]),dir:d(col(2)),up:d(col(1).map(x=>-x)),tanX:W/2/f,tanY:H/2/f,centre:[2*px/W-1,1-2*py/H],k,oy,file:c.file};}
writeFileSync(OUT+'/viewsout.json',JSON.stringify(o));console.log(o.T,o.E.eye);
