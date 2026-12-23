# strips.py: photo unrolled along the model's chine edge: rows = station, columns = px across the edge (outboard to the right).
from paths import PHOTOS,REPO,HERE,OUT
import sys,cv2
from tri import *
from edge3 import pj,href
P=PHOTOS+'/976-outside/';N={'A':'high-front-left','E':'balcony-head-on','B':'high-head-on'}
CH=np.array(json.load(open(OUT+'/ch.json')));RI=np.array(json.load(open(OUT+'/ri.json')))
g=lambda s:np.interp(s,CH[:,0],CH[:,1]);r=lambda s:np.interp(s,RI[:,0],RI[:,1])
def edge(s,sd):return np.c_[s,href(s)+r(s),sd*g(s)]
s=np.arange(0.3,16,.02);W=24;K=6
out=[]
for v,sd in(('A',-1),('A',1),('E',-1),('E',1)):
    im=cv2.cvtColor(cv2.imread(P+N[v]+'.png'),cv2.COLOR_BGR2GRAY).astype('f4');im=cv2.GaussianBlur(im,(0,0),.7)
    p=pj(v,edge(s,sd));q=pj(v,edge(s,sd)+[0,0,sd*.05]);t=np.gradient(p,axis=0);n=np.c_[-t[:,1],t[:,0]];n/=np.linalg.norm(n,axis=1)[:,None];n*=np.sign((n*(q-p)).sum(1))[:,None]
    u=np.arange(-W,W,1/K);X=p[:,None]+n[:,None]*u[None,:,None];st=cv2.remap(im,X[...,0].astype('f4'),X[...,1].astype('f4'),1)
    np.save(fOUT+'/st_{v}{sd}.npy',st);st=np.clip((st/ max(60,np.percentile(st,97)))**.6*255,0,255).astype('u1');st=cv2.cvtColor(st,8);st[:,W*K]=(0,0,255)
    for k in range(-20,21,5):st[::8,W*K+k*K]=(0,255,255)
    for a in range(1,16):
        j=int(round((a-.3)/.02));st[j,:40]=(0,255,0);cv2.putText(st,str(a),(2,j-3),0,.5,(0,255,0),1)
    out.append(st)
cv2.imwrite(OUT+'/v.png',np.hstack(out))
