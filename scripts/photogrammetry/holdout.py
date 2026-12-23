# holdout.py: the camera of a photograph no part was measured from (right, front, low), from a few far-apart points of the model;
from paths import PHOTOS,REPO,HERE,OUT
# everything else in it is then a test.
import json,numpy as np
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation as Ro
P=json.load(open(OUT+'/mp_new.json'))['P'];M=json.load(open(OUT+'/mp_new.json'))
sg=lambda q,s:np.array(q,float)*[1,1,s]
O=[(sg(P['spike'],1),263,656,2),(sg(P['rLT'],-1),556,466,2),(sg(P['rTT'],-1),505,477,2),(sg(P['rLT'],1),165,439,2),(sg([3.61,.900,0],1),1318,534,3)]
LIP=(141,271,572,696);th=np.linspace(0,2*np.pi,73);c=np.array(P['cowl']);ring=np.c_[np.full(73,c[0]),c[1]+M['rLip']*np.sin(th),c[2]+M['rLip']*np.cos(th)]
S=(1920,1280)
def proj(p,Q):
    R=Ro.from_rotvec(p[3:6]).as_matrix()@B;q=(np.atleast_2d(Q)-p[:3])@R.T;x=q[:,:2]/q[:,2:];x=x*(1+p[7]*(x**2).sum(1)+p[10]*(x**2).sum(1)**2)[:,None];return x*np.exp(p[6])*1300+np.array(S)/2+p[8:10]*100
def look(a,b):
    f=np.array(b)-a;f/=np.linalg.norm(f);r=np.cross([0,1,0],f);r/=np.linalg.norm(r);d=-np.cross(f,r);return np.array([r,d,f])   # (s aft, h up, z right) is left-handed
def res(p):
    e=[((proj(p,q)[0]-(u,v))/g) for q,u,v,g in O];z=proj(p,ring);l=[(a-b)/2 for a,b in zip((z[:,0].min(),z[:,0].max(),z[:,1].min(),z[:,1].max()),LIP)]
    return np.r_[np.ravel(e),l,p[7]/.1,p[8:10]/.12,p[10]/.05]
best=None
for pos in((-2,-.3,9),(0,-.3,12),(-5,-.3,7),(2,-.5,9)):
    p0=np.r_[pos,0,0,0,0,0,0,0,0];B=look(np.array(pos,float),(9,.3,0))
    # handedness: image x to the right, y down
    assert np.linalg.det(B)<0 and B[1][1]<0
    r=least_squares(res,p0,loss='soft_l1',max_nfev=300,x_scale=[1,1,1]+[.1]*8)
    print(pos,r.cost,r.x[:3].round(2),np.exp(r.x[6])*1300,r.x[7].round(3))
    if best is None or r.cost<best[0]:best=(r.cost,r.x,B)
_,p,B=best;R=Ro.from_rotvec(p[3:6]).as_matrix()@B
for q,u,v,g in O:print(q.round(2),(u,v),(proj(p,q)[0]-(u,v)).round(1))
z=proj(p,ring);print('lip',np.round([z[:,0].min()-LIP[0],z[:,0].max()-LIP[1],z[:,1].min()-LIP[2],z[:,1].max()-LIP[3]],1),'det',np.linalg.det(R))
cs=json.load(open('camsout.json'));cs['H']={'file':'right-front-low.BY-SA','E':np.c_[R,-R@p[:3]].tolist(),'f':float(np.exp(p[6])*1300),'pp':[960+100*p[8],640+100*p[9]],'k2':float(p[10]),'size':[1920,1280],'k1':float(p[7])};json.dump(cs,open('camsout.json','w'))
