const HERE=new URL('.',import.meta.url).pathname,REPO=new URL('../../',import.meta.url).pathname,OUT=process.env.OUT??'/tmp';
// the forebody's and spine's upper section against what the photographs say of it
const R=process.env.MODEL??REPO+'';const {skinAt}=await import(R+'web/lab/hero/aircraft/sr71/shape.js');
export const T=[...[[.35,.954],[.45,.904],[.55,.766],[.65,.658],[.75,.58],[.85,.518],[.95,.447],[1.05,.372],[1.15,.297],[1.25,.222],[1.35,.135]].map(([h,z])=>[4.85,z,h]),
 [5.74,1.02,.34],[9.1,1.67,0.220],[9.5,1.41,0.312],[9.5,1.28,0.383],[11.1,1.45,0.180],
 [14.2,1.35,0.159],[14.2,1.25,0.267],[14.9,1.58,0.152],[14.95,1.29,0.167],[15.9,1.1,0.278],[15.7,1.3,0.110],[16.3,1.5,0.171],[16.1,1.21,0.164],
 [17.5,1.62,.07],[18.5,1.54,.063],[19.5,1.43,.078],[20.5,1.37,.083],[21.5,1.34,.075],[22.5,1.29,.07],[24.5,1.21,0.018],[26.5,1.16,-0.055]];
for(const t of T){const h=t[2];const k=skinAt(t[0],t[1]);console.log(t[0],t[1],'want',h.toFixed(3),'model',k.top.toFixed(3),'off',((k.top-h)*100).toFixed(1))}
