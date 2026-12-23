# the red walkway line, seen in three photographs, as a curve in space: how high the skin under it really is
from paths import PHOTOS,REPO,HERE,OUT
import numpy as np;from ortho import ortho;from tri import *
q=np.memmap(OUT+'/g_top.bin','f4',mode='r',shape=(1700,3200,3))
def line(v,sd,s0,s1):
    o,ok,G=ortho(v,'top',.25);f=o.astype(float);red=(f[...,2]-np.maximum(f[...,0],f[...,1]))*ok;P=[]
    for s in np.arange(s0,s1,.05):
        i=int(s*100);c=red[:,i-3:i+4].mean(1);z=(np.arange(1700)+.5)*.01-8.5;m=(z*sd>.9)&(z*sd<2.3);w=np.where(m,np.maximum(c-np.median(c[m])-7,0),0)
        if w.max()<6:continue
        k=w.argmax();a=slice(max(0,k-10),k+11);zz=(w[a]*z[a]).sum()/w[a].sum();P.append(q[int((zz+8.5)*100),i].tolist())
    return P
def closest(c1,d1,c2,d2):
    A=np.stack([d1,-d2],1);t,*_=np.linalg.lstsq(A,c2-c1,rcond=None);return c1+d1*t[0],c2+d2*t[1]
for sd,(a,b) in ((-1,('A','E')),(-1,('A','B')),(1,('E','B')),(-1,('E','B'))):
    PA=line(a,sd,13.8,28.6);PB=line(b,sd,13.8,28.6);out={}
    RB=[ray(b,p) for p in PB if not np.isnan(p).any()]
    for p in PA:
        if np.isnan(p).any():continue
        c1,d1=ray(a,p);best=None
        for c2,d2 in RB:
            x,y=closest(c1,d1,c2,d2);g=np.linalg.norm(x-y)
            if best is None or g<best[0]:best=(g,(x+y)/2,np.degrees(np.arccos(d1@d2)))
        if best and best[0]<.02:
            x=best[1];k=q[int((x[2]+8.5)*100),int(x[0]*100)];out.setdefault(int(x[0]),[]).append((x[1]-k[1],x[2]))
    print(sd,a,b,{s:(round(float(np.median([u for u,_ in v]))*100,1),round(float(np.median([z for _,z in v])),2),len(v)) for s,v in sorted(out.items())})
