const HERE=new URL('.',import.meta.url).pathname,REPO=new URL('../../',import.meta.url).pathname,OUT=process.env.OUT??'/tmp';
// modelpts.mjs <repo> <out.json>: named points of the drawn airframe in the photographs' frame (s, h, |z|), for errors.py
import {writeFileSync} from 'node:fs';
const [R,O]=process.argv.slice(2),D=R+'/web/lab/hero/aircraft/sr71/',L=await import(D+'lines.js'),{skinAt}=await import(D+'shape.js');
const {FIN,NAC,TIP,nacCentre,GEAR,ELEVONS,hingeS,edgeZ,leZ,chineAt}=L,P={};
if(FIN.LT)Object.assign(P,{rLT:FIN.LT,rTT:FIN.TT,rLB:FIN.LB,rTB:FIN.TB});else{const at=(v,te)=>{const s=te?FIN.rootTE+(FIN.tipLE+FIN.tip-FIN.rootTE)*v/FIN.span:FIN.rootLE+(FIN.tipLE-FIN.rootLE)*v/FIN.span;return[s,NAC.h+v*Math.cos(FIN.cant),NAC.z-v*Math.sin(FIN.cant)]};Object.assign(P,{rLT:at(FIN.span),rTT:at(FIN.span,1),rLB:at(FIN.movRoot),rTB:at(FIN.movRoot,1)})}
const c=nacCentre(NAC.lip),e=nacCentre(NAC.exit),t=nacCentre(NAC.spikeTip);P.spike=NAC.spike?.tip??[NAC.spikeTip,t.h,t.z];
const plane=s=>L.hRef(s)-(L.droop?0:0);let x=10;while(leZ(x)<chineAt(x))x+=.005;P.crank=[x,plane(x),chineAt(x)];
P.tipF=[TIP.le,plane(TIP.le)-(L.droop?L.droop(TIP.le,TIP.z):0),TIP.z];const el=ELEVONS[0];P.elHI=el.hinge?[el.hinge[0][0],plane(el.hinge[0][0]),el.hinge[0][1]]:[hingeS(el,el.z0),0,el.z0];
const os=[];for(let s=.3;s<TIP.le+1.2;s+=.05){const z=Math.min(edgeZ(s),L.HALF_SPAN);os.push([s,plane(s)+(L.edgeRise?L.edgeRise(s):0)-(L.droop&&z>4?L.droop(s,z):0),z])}
if(L.tailRise||el.hinge)P.elHI[1]=skinAt(P.elHI[0],P.elHI[2]-.01).top;else P.elHI[1]=skinAt(P.elHI[0],P.elHI[2]).top;
P.cowl=[NAC.lip,c.h,c.z];P.exit=[NAC.exit,e.h,e.z];
const S=[.35,.5,1.2,1.5,2,2.5,3,4,5,6,7,8,9,10,11,12,13,14,15];
writeFileSync(O,JSON.stringify({P,rLip:NAC.rLip,rExit:NAC.rExit,gear:GEAR,edge:S.map(s=>[s,edgeZ(s)]),top:[1.03,2.33,4.2,4.92,8.4,14].map(s=>[s,skinAt(s,0).top]),bot:[1.1,1.53,3.08,5.35].map(s=>[s,skinAt(s,0).bot]),
 outline:os}));
