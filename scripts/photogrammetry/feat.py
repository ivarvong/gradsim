# corners in one photograph's surface map followed into another's: the skin's height error where they meet
from paths import PHOTOS,REPO,HERE,OUT
import cv2,numpy as np;from ortho import ortho;from tri import *
import itertools
O={}
for v in 'ABE':
    o,ok,G=ortho(v,'top');g=cv2.cvtColor(o,cv2.COLOR_BGR2GRAY);cl=cv2.createCLAHE(4,(16,16)).apply(cv2.GaussianBlur(g,(0,0),1.2));O[v]=(cl,ok)
q=np.memmap(OUT+'/g_top.bin','f4',mode='r',shape=(1700,3200,3))
for a,b in [('A','B'),('A','E'),('B','E')]:
    ia,oa=O[a];ib,ob=O[b];m=(cv2.erode((oa&ob).astype('u1'),np.ones((25,25)))*255);m[:,:380]=0
    p=cv2.goodFeaturesToTrack(ia,4000,.01,6,mask=m);n,st,e=cv2.calcOpticalFlowPyrLK(ia,ib,p,None,winSize=(31,31),maxLevel=3);bk,s2,_=cv2.calcOpticalFlowPyrLK(ib,ia,n,None,winSize=(31,31),maxLevel=3)
    good=(st[:,0]>0)&(s2[:,0]>0)&(np.linalg.norm(p-bk,axis=2)[:,0]<.7)
    R=[]
    for P,N in zip(p[good][:,0],n[good][:,0]):
        i,j=np.round(P).astype(int),np.round(N).astype(int)
        if not(0<=j[1]<1700 and 0<=j[0]<3200):continue
        qa,qb=q[i[1],i[0]],q[j[1],j[0]]
        if np.isnan(qa).any() or np.isnan(qb).any():continue
        x,r=tri([(a,qa),(b,qb)]);c1,d1=ray(a,qa);c2,d2=ray(b,qb);ang=np.degrees(np.arccos(d1@d2))
        if max(r)<.02 and ang>3:
            k=q[min(1699,max(0,int((x[2]+8.5)*100))),min(3199,max(0,int(x[0]*100)))]
            if not np.isnan(k).any():R.append((x[0],x[2],x[1]-k[1],ang))
    R=np.array(R);print(a,b,len(R))
    for r in R[(R[:,0]<17.5)&(R[:,0]>4.5)]:print(a,b,r.round(3).tolist())
    for s0 in []:
        for z0,z1 in [(-6,-2.8),(-2.8,-1.9),(-1.9,-1.2),(-1.2,-.6),(-.6,.6),(.6,1.2),(1.2,1.9),(1.9,2.8),(2.8,6)]:
            w=(R[:,0]>=s0)&(R[:,0]<s0+3)&(R[:,1]>=z0)&(R[:,1]<z1)
            if w.sum()>=8:
                d=R[w,2];print(f'  s{s0}-{s0+3} z{z0}..{z1} n{w.sum()} dh med {np.median(d)*100:.1f} cm iqr {(np.percentile(d,75)-np.percentile(d,25))*100:.1f}')
