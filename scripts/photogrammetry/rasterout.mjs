const HERE=new URL('.',import.meta.url).pathname,REPO=new URL('../../',import.meta.url).pathname,OUT=process.env.OUT??'/tmp';
// CPU raster of the airframe through an outside photograph's recovered camera: rasterout.mjs <E|F|B|A|D> out.png [x0 y0 x1 y1 scale]
import {readFileSync,writeFileSync} from 'node:fs';
const {createCanvas}=await import(process.env.GPU_NODE+'/node_modules/@napi-rs/canvas/index.js');globalThis.OffscreenCanvas=class{constructor(w,h){return createCanvas(w,h)}};
const MODEL=process.env.MODEL??REPO+'';
const {buildData}=await import(MODEL+'web/lab/hero/aircraft/sr71/build.js');const {S_CG}=await import(MODEL+'web/lab/hero/aircraft/sr71/lines.js');const {poseMatrices}=await import(MODEL+'web/lab/hero/aircraft/geom/pose.js');
const cs=JSON.parse(readFileSync(HERE+'camsout.json'));
if(process.env.CAM){const [ps,ph,pz,ts,th,tz,f]=process.env.CAM.split(',').map(Number);const n=a=>{const l=Math.hypot(...a);return a.map(x=>x/l)},X=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
 const F=n([ts-ps,th-ph,tz-pz]),Rr=n(X([0,1,0],F)),U=X(F,Rr);cs.X={E:[Rr,U.map(x=>-x),F].map(r=>[...r,-(r[0]*ps+r[1]*ph+r[2]*pz)]),f,pp:[800,450],size:[1600,900]};}
const [v,out,x0=0,y0=0,x1,y1,sc=1]=process.argv.slice(2),c=cs[v],S=+sc,X0=+x0,Y0=+y0,W=Math.round(((+x1||c.size[0])-X0)*S),H=Math.round(((+y1||c.size[1])-Y0)*S);
const d=buildData({detail:1});
// how the museum's aircraft stood in each picture: rudders as solved (out2.py), elevons hanging
const ST={E:[-7,1.1],F:[-6.8,1.6],D:[-4.5,1.3],R:[-7,1.4],T:[0,0],S:[0,0],A:[0,0],B:[0,0],H:[-7,1.1]}[v]??[0,0],DR=Math.PI/180,DROOP=v==='X'?0:v==='T'||v==='S'?28:v==='D'?+(process.env.EL??20):+(process.env.EL??25);
for(const p of d.parts){if(/^rudder/.test(p.name))p.anim.input=p.name;if(/^elevon/.test(p.name)){p.anim.clamp=[-1,1];}}
const pose=poseMatrices(d.parts,{gear:1,controls:{},rudderL:-ST[0]*DR,rudderR:-ST[1]*DR,elevonL:DROOP*DR,elevonR:DROOP*DR,canopy:{pilot:0,rso:0}}),zb=new Float32Array(W*H).fill(1e9),px=new Uint8ClampedArray(W*H*4);
for(let i=3;i<px.length;i+=4)px[i]=255;const L=[.45,.8,-.3];
for(const p of d.parts){if(p.only==='cockpit'||/gearDoorsUp|flame|chute/i.test(p.name))continue;const m=pose[p.name],N=p.positions.length/3,Q=new Float64Array(N*3),glass=/glass/i.test(p.name);
 for(let k=0;k<N;k++){let x=p.positions[k*3],y=p.positions[k*3+1],z=p.positions[k*3+2];if(m)[x,y,z]=[0,1,2].map(i=>m[i]*x+m[4+i]*y+m[8+i]*z+m[12+i]);const q=c.E.map(r=>r[0]*(S_CG-x)+r[1]*y+r[2]*z+r[3]);let u0=q[0]/q[2],v0=q[1]/q[2];const r2=u0*u0+v0*v0,kk=1+(c.k1||0)*r2+(c.k2||0)*r2*r2;u0*=kk;v0*=kk;Q[k*3]=((c.f*u0+c.pp[0])-X0)*S;Q[k*3+1]=((c.f*v0+c.pp[1])-Y0)*S;Q[k*3+2]=q[2]}
 const I=p.indices;for(let t=0;t<I.length;t+=3){const [a,b,e]=[I[t]*3,I[t+1]*3,I[t+2]*3];const ax=Q[a],ay=Q[a+1],bx=Q[b],by=Q[b+1],cx=Q[e],cy=Q[e+1],A=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);if(!A||Q[a+2]<.2||Q[b+2]<.2||Q[e+2]<.2)continue;
  const xa=Math.max(0,Math.ceil(Math.min(ax,bx,cx)-.5)),xb=Math.min(W-1,Math.floor(Math.max(ax,bx,cx)-.5)),ya=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)),yb=Math.min(H-1,Math.floor(Math.max(ay,by,cy)-.5));if(xa>xb||ya>yb)continue;
  const n=[0,1,2].map(j=>p.normals[a+j]+p.normals[b+j]+p.normals[e+j]),l=Math.hypot(...n)||1,g=(glass?150:40)+90*Math.max(0,(n[0]*L[0]+n[1]*L[1]+n[2]*L[2])/l)+20*Math.abs(n[2]/l);
  for(let y=ya;y<=yb;y++)for(let x=xa;x<=xb;x++){const u=x+.5,w=y+.5,wa=((bx-u)*(cy-w)-(by-w)*(cx-u))/A,wb=((cx-u)*(ay-w)-(cy-w)*(ax-u))/A,wc=1-wa-wb;if(wa<0||wb<0||wc<0)continue;const z=wa*Q[a+2]+wb*Q[b+2]+wc*Q[e+2],i=y*W+x;if(z>=zb[i])continue;zb[i]=z;px[i*4]=px[i*4+1]=px[i*4+2]=g;if(glass)px[i*4]=60}}}
const cv=createCanvas(W,H),k=cv.getContext('2d'),im=k.createImageData(W,H);im.data.set(px);k.putImageData(im,0,0);writeFileSync(out,cv.toBuffer('image/png'));
