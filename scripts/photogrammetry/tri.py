import numpy as np,json
from paths import PHOTOS,REPO,HERE,OUT
from ortho import C
import sys
def ray(v,q):
    E=np.array(C[v]['E']);R=E[:,:3];c=-np.linalg.inv(R)@E[:,3];d=np.array(q)-c;return c,d/np.linalg.norm(d)
def tri(obs):
    A=0;b=0
    for v,q in obs:
        c,d=ray(v,q);P=np.eye(3)-np.outer(d,d);w=1/np.linalg.norm(np.array(q)-c)**2;A=A+w*P;b=b+w*P@c
    x=np.linalg.solve(A,b);return x,[round(float(np.linalg.norm((np.eye(3)-np.outer(d,d))@(x-c))),3) for c,d in (ray(v,q) for v,q in obs)]
def top(s,z):
    g=json.load(open(OUT+'/g_top.json'));q=np.memmap(OUT+'/g_top.bin','f4',mode='r',shape=(g['H'],g['W'],3));return q[int((z+8.5)*100),int(s*100)].tolist()
def pray(v,x,y):
    c=C[v];E=np.array(c['E']);R=E[:,:3];o=-np.linalg.inv(R)@E[:,3];d=np.linalg.inv(R)@np.array([(x-c['pp'][0])/c['f'],(y-c['pp'][1])/c['f'],1]);return o,d/np.linalg.norm(d)
def ptri(obs):
    A=0;b=0
    for v,x,y in obs:
        c,d=pray(v,x,y);P=np.eye(3)-np.outer(d,d);A=A+P;b=b+P@c
    X=np.linalg.solve(A,b);return X.round(3),[round(float(np.linalg.norm((np.eye(3)-np.outer(d,d))@(X-c))),3) for c,d in (pray(*o) for o in obs)]
_g=None
def hit(v,x,y,t0=2,t1=60):
    global _g
    if _g is None:_g=np.memmap(OUT+'/g_top.bin','f4',mode='r',shape=(1700,3200,3))
    c,d=pray(v,x,y)
    for t in np.arange(t0,t1,.01):
        q=c+d*t;i,j=int((q[2]+8.5)*100),int(q[0]*100)
        if 0<=i<1700 and 0<=j<3200:
            k=_g[i,j]
            if q[1]<k[1] and q[1]>k[1]-.15:return q.round(3)
