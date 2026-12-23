const HERE=new URL('.',import.meta.url).pathname,REPO=new URL('../../',import.meta.url).pathname,OUT=process.env.OUT??'/tmp';
// CPU raster of the cockpit through a recovered camera. usage: raster.mjs view out.png [hide regex]
import {readFileSync,writeFileSync} from 'node:fs';
const {createCanvas}=await import(process.env.GPU_NODE+'/node_modules/@napi-rs/canvas/index.js');globalThis.OffscreenCanvas=class{constructor(w,h){return createCanvas(w,h)}};
const R=REPO+'web/lab/hero/aircraft/sr71/';
const {buildData,attachModel}=await import(R+'build.js');const C=await import(R+'cockpit.js');const {poseMatrices}=await import(REPO+'web/lab/hero/aircraft/geom/pose.js');
const pano=JSON.parse(readFileSync(HERE+'pano.json')),J=JSON.parse(readFileSync(HERE+'joint.json')),Q=J.Q;
const [view,out,hide='ckShell|ckSeat|Glass']=process.argv.slice(2),n=pano.names.indexOf(view),f=pano.f[n],Rn=pano.R[n],W=1920,H=1080;
const d=attachModel(buildData({only:'cockpit'})),art=d.meta.art(),cv=art.canvas,AW=cv.width,AH=cv.height,tex=cv.getContext('2d').getImageData(0,0,AW,AH).data;
const zb=new Float32Array(W*H).fill(1e9),px=new Float32Array(W*H*3);
const V=C.VIEWPOINT;
const v0={airspeed:0,altitude:0,vsi:0,pitch:0,bank:0,heading:0,aoa:0,g:1,cip:14.7,trim:0,sr:{cit:15,fuel:2400,cg:19,left:{rpm:0,egt:0,nozzle:1,spike:0,bypass:0,fuelFlow:0},right:{rpm:0,egt:0,nozzle:1,spike:0,bypass:0,fuelFlow:0}}};
const pose=poseMatrices(d.parts,{dial:C.dialAngles(v0),gear:1,controls:{throttle:0,pitch:0,roll:0,yaw:0}});
const lin=x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4,srgb=x=>255*(x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055);
const L1=[-.55,.75,-.35],L2=[-.4,.5,.75],nl=v=>{const l=Math.hypot(...v);return v.map(x=>x/l)};const l1=nl(L1),l2=nl(L2);
const hid=new RegExp(hide);let near=.03;
for(const p of d.parts){if(hid.test(p.name))continue;const m=pose[p.name],N=p.positions.length/3,S=new Float64Array(N*3);
 for(let k=0;k<N;k++){let x=p.positions[k*3],y=p.positions[k*3+1],z=p.positions[k*3+2];if(m){[x,y,z]=[0,1,2].map(i=>m[i]*x+m[4+i]*y+m[8+i]*z+m[12+i])}
  const a=x-V[0],dn=-(y-V[1]),r=z-V[2];const c=[0,1,2].map(i=>Q[0][i]*r+Q[1][i]*dn+Q[2][i]*a);const q=[0,1,2].map(i=>Rn[i][0]*c[0]+Rn[i][1]*c[1]+Rn[i][2]*c[2]);S[k*3]=q[0];S[k*3+1]=q[1];S[k*3+2]=q[2]}
 for(let t=0;t<p.indices.length;t+=3){const T=[p.indices[t],p.indices[t+1],p.indices[t+2]];const at=q=>({c:[S[q*3],S[q*3+1],S[q*3+2]],n:[0,1,2].map(j=>p.normals[q*3+j]),u:[p.uvs[q*4],p.uvs[q*4+1]]});let poly=T.map(at);const m0=p.ids[T[0]*4];
  if(poly.some(q=>q.c[2]<near)){const o=[];poly.forEach((q,i)=>{const r=poly[(i+1)%3],qi=q.c[2]>=near,ri=r.c[2]>=near;if(qi)o.push(q);if(qi!==ri){const h=(near-q.c[2])/(r.c[2]-q.c[2]),mx=(x,y)=>x.map((v,j)=>v+(y[j]-v)*h);o.push({c:mx(q.c,r.c),n:mx(q.n,r.n),u:mx(q.u,r.u)})}});poly=o}
  for(let e=1;e+1<poly.length;e++){const G=[poly[0],poly[e],poly[e+1]],[A0,B0,C0]=G.map(q=>[960+f*q.c[0]/q.c[2],540+f*q.c[1]/q.c[2]]);const za=G[0].c[2],zb_=G[1].c[2],zc=G[2].c[2];
  const [ax,ay]=A0,[bx,by]=B0,[cx,cy]=C0,A=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);if(Math.abs(A)<1e-9)continue;
  const mat=d.materials[m0];const col=mat.baseColor,isArt=mat.kind==='art';
  const x0=Math.max(0,Math.ceil(Math.min(ax,bx,cx)-.5)),x1=Math.min(W-1,Math.floor(Math.max(ax,bx,cx)-.5)),y0=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)),y1=Math.min(H-1,Math.floor(Math.max(ay,by,cy)-.5));
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){const X=x+.5,Y=y+.5;const wa=((bx-X)*(cy-Y)-(by-Y)*(cx-X))/A,wb=((cx-X)*(ay-Y)-(cy-Y)*(ax-X))/A,wc=1-wa-wb;if(wa<0||wb<0||wc<0)continue;
   const iz=wa/za+wb/zb_+wc/zc,z=1/iz,i=y*W+x;if(z>=zb[i])continue;zb[i]=z;const g=[wa*z/za,wb*z/zb_,wc*z/zc];
   let nx=0,ny=0,nz=0;G.forEach((q,j)=>{nx+=g[j]*q.n[0];ny+=g[j]*q.n[1];nz+=g[j]*q.n[2]});const ll=Math.hypot(nx,ny,nz)||1;
   const sh=.35+.75*Math.max(0,(nx*l1[0]+ny*l1[1]+nz*l1[2])/ll)+.35*Math.max(0,(nx*l2[0]+ny*l2[1]+nz*l2[2])/ll);
   let R_=col[0],G_=col[1],B_=col[2];if(isArt){let u=0,v=0;G.forEach((q,j)=>{u+=g[j]*q.u[0];v+=g[j]*q.u[1]});
     // box filter 2x2..: footprint ~ 1/(px per texel)
     const s=Math.max(1,Math.round(z*1000/f*3)),tx=Math.floor(u*AW-s/2+.5),ty=Math.floor(v*AH-s/2+.5);let n0=0;R_=G_=B_=0;for(let j=0;j<s;j++)for(let k=0;k<s;k++){const o=4*(Math.min(AH-1,Math.max(0,ty+j))*AW+Math.min(AW-1,Math.max(0,tx+k)));R_+=lin(tex[o]/255);G_+=lin(tex[o+1]/255);B_+=lin(tex[o+2]/255);n0++}R_/=n0;G_/=n0;B_/=n0}
   else if(mat.metallic){R_*=.5;G_*=.5;B_*=.5}
   px[i*3]=R_*sh;px[i*3+1]=G_*sh;px[i*3+2]=B_*sh}
 }}}
const o=createCanvas(W,H),c=o.getContext('2d'),im=c.createImageData(W,H);for(let i=0;i<W*H;i++){for(let k=0;k<3;k++)im.data[i*4+k]=Math.min(255,srgb(Math.min(1,px[i*3+k]*2.2)));im.data[i*4+3]=255}
c.putImageData(im,0,0);writeFileSync(out,o.toBuffer('image/png'));
