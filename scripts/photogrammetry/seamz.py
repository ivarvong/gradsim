import cv2,json,numpy as np
from paths import PHOTOS,REPO,HERE,OUT
g=np.memmap(OUT+'/g_top.bin','f4',mode='r',shape=(1700,3200,3));P=PHOTOS+'/976-outside/';CS=json.load(open('camsout.json'))
F={'H':'right-front-low.BY-SA','E':'balcony-head-on','A':'high-front-left','B':'high-head-on'}
s0,s1=3,20;K=80;Kz=260;ss=np.arange(s0,s1,1/K);zz=np.arange(.35,.95,1/Kz)
S,Z=np.meshgrid(ss,zz);out=[]
for v,sd in(('E',-1),('E',1),('A',-1),('B',-1),('H',1)):
    q=np.array(g[((sd*Z+8.5)*100).astype(int),(S*100).astype(int)]);q[...,0]=S;q[...,2]=sd*Z
    c=CS[v];E=np.array(c['E']);p=q@E[:,:3].T+E[:,3];x=p[...,:2]/p[...,2:];r=(x**2).sum(-1,keepdims=True);x=(x*(1+(c.get('k1')or 0)*r+(c.get('k2')or 0)*r*r)*c['f']+c['pp']).astype('f4')
    o=cv2.remap(cv2.imread(P+F[v]+'.png',0),x[...,0],x[...,1],1).astype('f4');o=o-cv2.GaussianBlur(o,(0,0),25);o=cv2.GaussianBlur(o,(31,1),0);o=np.clip(128+o*5,0,255).astype('u1');o=cv2.cvtColor(o,8)
    for a in range(s0,s1):cv2.line(o,((a-s0)*K,0),((a-s0)*K,5),(0,255,255));cv2.putText(o,str(a),((a-s0)*K+2,12),0,.4,(0,255,255))
    for z in(.4,.5,.6,.7,.8,.9):cv2.putText(o,v+f'{z:.1f}',(0,int((z-.35)*Kz)+4),0,.35,(0,255,0))
    out.append(o)
cv2.imwrite(OUT+'/v.png',np.vstack(out))
