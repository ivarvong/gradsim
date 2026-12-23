# side3.py: the canopies flattened (station across, distance down the skin from the crown) from three photographs: H (right), D and E (left mirrored)
from paths import PHOTOS,REPO,HERE,OUT
import cv2,json,numpy as np
from tri import C
import sys
g=np.memmap(OUT+'/g_top.bin','f4',mode='r',shape=(1700,3200,3));P=PHOTOS+'/976-outside/'
F={'H':'right-front-low.BY-SA','D':'side-left-full','E':'balcony-head-on','A':'high-front-left','F':'low-head-on-gear'}
CS=json.load(open('camsout.json'));K=280
ss=np.arange(4.2,6.6,1/K);L=1.35;out=[]
zz=np.arange(0,1.6,.01)
T=np.zeros((int(L*K),len(ss),3))
for i,s in enumerate(ss):
    j=int(s*100);h=np.array(g[850+np.arange(160),j,1]);z=(np.arange(160)+.5)/100;d=np.r_[0,np.cumsum(np.hypot(np.diff(z),np.diff(h)))]
    t=np.arange(T.shape[0])/K;T[:,i]=np.c_[np.full(len(t),s),np.interp(t,d,h),np.interp(t,d,z)]
def proj(c,Q):
    E=np.array(c['E']);q=Q@E[:,:3].T+E[:,3];x=q[...,:2]/q[...,2:];r=(x**2).sum(-1,keepdims=True);x=x*(1+(c.get('k1')or 0)*r+(c.get('k2')or 0)*r*r);return x*c['f']+c['pp']
for v,sd in(('H',1),('E',1),('E',-1),('A',-1),('D',-1)):
    im=cv2.imread(P+F[v]+'.png');q=proj(CS[v],T*[1,1,sd]).astype('f4');o=cv2.remap(im,q[...,0],q[...,1],cv2.INTER_CUBIC);o=np.clip((o/ max(80,np.percentile(o,96)))**.7*255,0,255).astype('u1')
    for s in np.arange(4.5,6.6,.5):
        x=int((s-4.2)*K);cv2.line(o,(x,0),(x,8),(0,255,255),1);cv2.putText(o,f'{s:.1f}',(x+2,12),0,.4,(0,255,255),1)
    out.append(o)
while len(out)<6: out.append(out[0]*0)
for o in out:
  for d in(.2,.4,.6,.8,1,1.2): cv2.putText(o,str(d),(0,int(d*K)+4),0,.4,(0,255,0),1)
cv2.imwrite(OUT+"/v.png",np.vstack([np.hstack(out[i:i+2]) for i in(0,2,4)]))
