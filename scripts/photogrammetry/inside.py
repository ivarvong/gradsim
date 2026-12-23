# outside-solved corners projected into the forward view from the chosen viewpoint
from paths import PHOTOS,REPO,HERE,OUT
from edges import *
import plane
from plane import J,IX
Qq=np.array(json.load(open('joint.json'))['Q'])
import sys
s0,h0=[float(x) for x in sys.argv[1:3]];pit=np.radians(float(sys.argv[3])) if len(sys.argv)>3 else 0
im=cv2.imread(PHOTOS+'/976-cockpit/forward-view.png');im=np.clip(im.astype(float)*1.6,0,255).astype(np.uint8);sv=json.load(open('solids.json'))['F']
def px(s,h,z):
    a=s0-s;d=-(h-h0);r=z+.0145;a,d=a*np.cos(pit)-d*np.sin(pit),d*np.cos(pit)+a*np.sin(pit);c=np.array(J['R'][0])@(Qq.T@np.array([r,d,a]));return (960+675.5*c[0]/c[2],540+675.5*c[1]/c[2]) if c[2]>.02 else None
C={n:toM(X[n])[0] for n in ('postBase','postTop','paneLow','paneTop','sideLowF','sideTopF','sideLowA','foot','sillFront','sillMid') if n in X}
for n,p in C.items():
    for sg in ((1,-1) if p[2] else (1,)):
        q=px(p[0],p[1],p[2]*sg)
        if q and -500<q[0]<2400: 
            if sg==1: print(n,p.round(3),np.round(q))
            cv2.circle(im,tuple(int(v) for v in q),7,(0,255,255),2);cv2.putText(im,n,(int(q[0])+8,int(q[1])),0,.6,(0,255,0),2)
for a,b in (('paneLow','paneTop'),('sideLowF','sideTopF'),('sideLowF','sideLowA')):
    for sg in (1,-1):
        P=[px(*( (C[a]*(1-t)+C[b]*t)*[1,1,sg])) for t in np.linspace(0,1,30)];P=[p for p in P if p]
        cv2.polylines(im,[np.array(P,np.int32)],False,(255,200,0),2)
cv2.imwrite(OUT+'/inside.png',im[:760])
