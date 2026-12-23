# rectified dial sheets with a clock-angle ring, to read scales
from paths import PHOTOS,REPO,HERE,OUT
import cv2,numpy as np,sys
from plane import *;from rectify import ortho,frame
exec(open('items.py').read());J2=json.load(open('joint.json'));Q=np.array(J2['Q'])
def pt(c,u,v):
    if c=='oz': o,x,y,n=frame(np.array([0,-.1264,.992]),625);X=o+u*x+v*y;return 'panel-detail',proj('panel-detail',X)[0]
    p,a,b,s=CROPS[c];return p,np.array([a+u/s,b+v/s])
def nrm(phi,T): return np.array([np.sin(phi)*np.cos(T),np.sin(T),np.cos(phi)*np.cos(T)])
T_=J2['lean'];PL={'M':(nrm(0,T_),J2['D']),'S':(nrm(0,T_),J2['D']-45),'R':(nrm(J2['phi'],T_),J2['dr']),'L':(nrm(-J2['phi'],T_),J2['dl'])}
tiles=[]
S=330
for g in G:
    id,pl,c,l,t,r,b=g[:7]
    if pl not in PL or id in ('tdi',): continue
    n,d=PL[pl];nc=n@Q;nm,_=pt(c,l,t)
    e=[pt(c,*q)[1] for q in ((l,(t+b)/2),(r,(t+b)/2),((l+r)/2,t),((l+r)/2,b))]
    X=ray(nm,e);X=X/(X@nc)[:,None]*d;cen=X.mean(0);R=(np.linalg.norm(X[0]-X[1])+np.linalg.norm(X[2]-X[3]))/4
    x=np.cross([0,1,0],nc);xx=Q[0]-nc*(Q[0]@nc);xx/=np.linalg.norm(xx);yy=np.cross(nc,xx)
    im=cv2.imread(PHOTOS+'/976-cockpit/'+nm+'.png')
    k=S/2/(R*1.18);a=ortho(im,nm,cen,xx,yy,-S/2/k,S/2/k,-S/2/k,S/2/k,k)[:S,:S];a=np.clip(255*(a/255.)**.65,0,255).astype(np.uint8);a=cv2.resize(a,(S,S))
    for A in range(0,360,10):
        th=np.radians(A);p=lambda q:(int(S/2+q*R*k*np.sin(th)),int(S/2-q*R*k*np.cos(th)));cv2.line(a,p(1.02),p(1.10 if A%30 else 1.17),(0,255,255),1)
    cv2.putText(a,'%s d%.1f'%(id,2*R),(3,13),0,.45,(0,255,0),1);tiles.append(a)
W=5
while len(tiles)%W: tiles.append(np.zeros_like(tiles[0]))
rows=[np.hstack(tiles[i:i+W]) for i in range(0,len(tiles),W)]
h=(len(rows)+1)//2;cv2.imwrite(OUT+'/dials1.png',np.vstack(rows[:h]));cv2.imwrite(OUT+'/dials2.png',np.vstack(rows[h:]))
