from dials import *
from paths import PHOTOS,REPO,HERE,OUT
rows=[];K=4
SKIP=('tdi','hsi','adi','stby','aoa','egtL','egtR','clock','rpmL','nozL','ffL','oilL','hydL','oxyS','oxyB')
for g in G:
    id,pl,c,l,t,r,b=g[:7]
    if pl not in PL or id in SKIP: continue
    n,d=PL[pl];nc=n@Q;nm,_=pt(c,l,t);e=[pt(c,*q)[1] for q in ((l,(t+b)/2),(r,(t+b)/2),((l+r)/2,t),((l+r)/2,b))]
    X=ray(nm,e);X=X/(X@nc)[:,None]*d;cen=X.mean(0);R=(np.linalg.norm(X[0]-X[1])+np.linalg.norm(X[2]-X[3]))/4
    cen=cen+np.array(HUB.get(id,(0,0)))@np.array([[1,0,0],[0,1,0]])*R if 'HUB' in globals() else cen
    xx=Q[0]-nc*(Q[0]@nc);xx/=np.linalg.norm(xx);yy=np.cross(nc,xx)
    im=cv2.imread(PHOTOS+'/976-cockpit/'+nm+'.png')
    A=np.radians((np.arange(360*K)/K+180));rr=np.linspace(1.0,.45,74)*R
    P3_=cen+rr[:,None,None]*(np.sin(A)[None,:,None]*xx-np.cos(A)[None,:,None]*yy)
    q=proj(nm,P3_.reshape(-1,3)).reshape(P3_.shape[:2]+(2,)).astype(np.float32);a=cv2.remap(im,q[...,0],q[...,1],2);a=np.clip(255*(a/255.)**.65,0,255).astype(np.uint8)
    for x in range(0,360,10): cv2.line(a,(x*K,0),(x*K,5 if x%30 else 11),(0,255,255),1)
    for x in range(0,360,30): cv2.putText(a,str((x+180)%360),(x*K+2,12),0,.38,(0,255,255),1)
    cv2.putText(a,id,(2,70),0,.5,(0,255,0),1);rows.append(a);rows.append(np.zeros((4,360*K,3),np.uint8))
h=len(rows)//2//2*2;cv2.imwrite(OUT+'/pol1.png',np.vstack(rows[:h]));cv2.imwrite(OUT+'/pol2.png',np.vstack(rows[h:]))
