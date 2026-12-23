# Outside cameras: bundle adjustment with the jet's own symmetry. World: a aft of the nose cone's tip, h up, z right (m).
import numpy as np,json
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation as Ro
k=1920/1400;kd=1800/1400
SIZE={'E':(1920,1018),'F':(1920,1021),'B':(1920,1184),'A':(1920,1582),'D':(1800,1187)}
# name -> photo -> {side: (u,v,sigma)}; side R = the aircraft's right (+z), L left, C centre line
WT={'E':{'R':(28,439,2)},'A':{'R':(31,401,2)},'B':{'R':(16,281,2)}}
P={
'spike':{'E':{'R':(412.5,617.5,1),'L':(1556,614,1)},'F':{'R':(437.7,587,1.5)},'B':{'L':(1585,534,1.2)},'A':{'L':(1645.5,715.5,1)},'D':{'L':(912*kd,567*kd,4)}},
'finLEtop':{'E':{'R':(586,27.5,2),'L':(1417.5,24,2)},'F':{'R':(651.5,290.8,1.5),'L':(1233.5,278.5,1.5)},'D':{'R':(800*kd,426*kd,2.5),'L':(1100*kd,411*kd,2.5)}},
'stubLE':{'E':{'R':(496.5,328,2),'L':(1502.5,323.5,2)},'F':{'R':(579.6,476,4),'L':(1313,464,4)},'B':{'R':(471.5,182.5,2),'L':(1482.5,192.5,2)},'A':{'R':(493.7,286,2),'L':(1678.3,277.8,2)}},
'crank':{'E':{'R':(719,592.5,3),'L':(1245,590,3)},'B':{'R':(686,489.6,4),'L':(1256,494,4)},'A':{'L':(1250.7,668,4)}},
'postBase':{'E':{'C':(949,700,1)},'F':{'C':(944,338.6,1.2)},'B':{'C':(968.7,741,1.5)},'A':{'C':(506.7,1045,1.5)},'D':{'C':(335,628,2)}},
'postTop':{'F':{'C':(942.3,243,3)},'B':{'C':(968.8,628.7,2.5)},'A':{'C':(536.7,905,3)}},
'paneLow':{'E':{'R':(905,678,1),'L':(997.5,677.5,1)},'F':{'R':(877.7,345,1.2),'L':(1010.3,342,1.2)},'D':{'L':(395.6,626.7,2)}},
'paneTop':{'E':{'R':(944,634,1),'L':(956.5,630,1)},'F':{'R':(932.9,273.7,1.2),'L':(950.9,272.9,1.2)},'D':{'L':(379,601,2)}},
'sideLowF':{'E':{'R':(898.7,669,1),'L':(1005,669,1)},'F':{'R':(866.6,341.7,1.2),'L':(1022,340,1.2)}},
'sideLowA':{'E':{'R':(884.5,643,2),'L':(1021,641,2)},'F':{'R':(848.6,333.7,2),'L':(1038.6,332,2)}},
'sideTopA':{'E':{'R':(914.5,605,2),'L':(991.5,604,2)},'F':{'R':(891.4,274.9,3),'L':(987.7,269.4,3)}},
'sideTopF':{'E':{'R':(932.5,616,1.2),'L':(963.5,619,1.2)},'F':{'R':(925,265.7,1.5),'L':(958.6,265.7,1.5)},'D':{'L':(390,599,2.5)}},
'wingtip':{'D':{'L':(1360*kd,583*kd,3)},**WT},
'noseTip':{'F':{'C':(948,478,2)},'D':{'C':(68,679.5,3)},'A':{'C':(291,1512,2)},'B':{'C':(963.5,1074,1.5)}},
'finTEtop':{'E':{'R':(610,19,2)},'F':{'R':(677,312,1.5)},'D':{'R':(845*kd,433*kd,2.5),'L':(1128*kd,420*kd,6)}},
'foot':{'B':{'L':(1032.5,697.5,2),'R':(905.5,696,2)},'A':{'L':(624,999.3,2)}},
'sillFront':{'B':{'L':(1067,716,2),'R':(881,708.8,3)},'A':{'L':(665,1011.7,2)}},
'sillMid':{'B':{'L':(1078,672.5,2),'R':(858.8,672.5,2)},'A':{'L':(714,948.3,2)}},
'boomTip':{'B':{'C':(963.5,1152,1.5)},'F':{'C':(950.6,480.9,1.5)}},
}
# cowl lip circles: left,right,top,bottom of the ellipse
COWL={'E':{'R':(319,522.5,448,646.5,1),'L':(1454,1657.5,444,644.5,1)},'F':{'R':(383.5,555.4,479,649,1.2),'L':(1340.8,1513.8,464,633,2)},'B':{'R':(270,482.5,327.5,None,1.5),'L':(1465,1679,340.5,549.5,1.2)},'A':{'R':(145,389,474,None,2),'L':(1545.6,1806.7,472.8,724.4,1.5)}}
R_LIP=.7462   # cowl-lip radius, NASA TM X-3144
cams=list(SIZE);names=[n for n in P if n!='noseTip'];C=[n for n in names if 'C' in next(iter(P[n].values()))]
X0={'spike':(14.6,-.1,4.2),'finLEtop':(28.6,3.0,3.3),'stubLE':(24,.85,4.2),'crank':(16.5,0,1.9),'postBase':(4.7,.75,0),'postTop':(5.3,1.35,0),'paneLow':(5.2,.8,.45),'paneTop':(5.2,1.2,.06),'sideLowF':(5.3,.8,.5),'sideLowA':(5.9,.85,.6),'sideTopA':(6.2,1.25,.35),'sideTopF':(5.5,1.3,.1),'wingtip':(25.4,0,8.471),'finTEtop':(29.5,3,3.3),'boomTip':(-1,0,0),'sillMid':(4.8,.3,.45),'foot':(4.4,.3,.35),'sillFront':(4.5,.3,.45)}
# focal lengths from the lens marked in the file and the sensor's pitch; principal point: how far the crop can have moved it (px)
F0={'E':(8394,.02),'F':(2845,.02),'B':(5588,.02),'A':(6096,.02),'D':(3000,.6)}
PP={'E':(30,110),'F':(110,160),'B':(8,95),'A':(68,8),'D':(50,50)}
# camera start: position (a,h,z) and target
CAM0={'E':((-42,11,-1),(12,0,0)),'F':((-8,.2,.1),(10,0.2,0)),'B':((-20,8,0),(8,0,0)),'A':((-16,8,-4),(8,0,-1)),'D':((14,0,-30),(14,.3,0))}
def look(p,t):
    p,t=np.array(p,float),np.array(t,float);f=t-p;f/=np.linalg.norm(f);u=np.array([0,1,0.]);r=np.cross(u,f) ;r/=np.linalg.norm(r);r=-r if False else r
    d=-np.cross(f,r);  # down: (aft, up, right) is left-handed
    return np.array([r,d,f])
# handedness: world (a,h,z) = (aft, up, right): aft x up = (1,0,0)x(0,1,0) = +z = right?  aft x up = aircraft's ... keep det(+1)
def unpack(p):
    X={};i=0
    for n in names:
        if n in C: X[n]=np.array([p[i],p[i+1],0.]);i+=2
        elif n=='wingtip': X[n]=np.array([p[i],p[i+1],8.471]);i+=2
        else: X[n]=np.array(p[i:i+3]);i+=3
    cw=np.array(p[i:i+3]);tilt=p[i+3:i+5];i+=5
    K={}
    for c in cams: K[c]=p[i:i+9];i+=9
    return X,cw,tilt,K
def proj(K,c,Q):
    pos=K[c][:3]*10;R=Ro.from_rotvec(K[c][3:6]).as_matrix()@BASE[c];q=(np.atleast_2d(Q)-pos)@R.T
    return q[:,:2]/q[:,2:]*np.exp(K[c][6])*F0[c][0]+K[c][7:9]*100+np.array(SIZE[c])/2
BASE={c:look(*CAM0[c]) for c in cams}
def side(x,s): return x*np.array([1,1,{'R':1,'L':-1,'C':1}[s]])
th=np.linspace(0,2*np.pi,49)
def circle(cw,tilt,s):
    n=np.array([1,tilt[0],tilt[1]]);n/=np.linalg.norm(n);u=np.cross(n,[0,0,1.]);u/=np.linalg.norm(u);v=np.cross(n,u)
    return side(cw+R_LIP*(np.cos(th)[:,None]*u+np.sin(th)[:,None]*v),s)
def peak(y):   # maximum of samples round a closed curve, refined by a parabola
    y=y[:-1];k=int(np.argmax(y));a,b,c=y[k-1],y[k],y[(k+1)%len(y)];d=a-2*b+c;return b-(a-c)**2/(8*d) if d<-1e-12 else b
def ext(q): return -peak(-q[:,0]),peak(q[:,0]),-peak(-q[:,1]),peak(q[:,1])
def res(p,full=False):
    X,cw,tilt,K=unpack(p);X=dict(X,noseTip=np.zeros(3));o=[];lab=[]
    for n in P:
        for c in P[n]:
            for s,(u,v,sg) in P[n][c].items():
                e=(proj(K,c,side(X[n],s))[0]-(u,v))/sg;o+=list(e);lab.append((n,c,s,*(e*sg).round(1)))
    for c in COWL:
        for s,(l,r,t,b,sg) in COWL[c].items():
            q=ext(proj(K,c,circle(cw,tilt,s)));e=[q[0]-l,q[1]-r,q[2]-t]+([q[3]-b] if b else []);o+=list(np.array(e)/sg);lab.append(('cowl',c,s,*np.round(e,1)))
    for c in cams: o+=[K[c][6]/F0[c][1],K[c][7]*100/PP[c][0],K[c][8]*100/PP[c][1]]
    o+=[(tilt[0])/.05,(tilt[1])/.05]
    o+=[(X['wingtip'][0]-25.4)/3]
    return lab if full else np.array(o)
def start():
    p=[]
    for n in names: p+=list(X0[n][:2] if n in C or n=='wingtip' else X0[n])
    p+=[16.0,-.1,4.2,0,0]
    for c in cams: p+=[*(np.array(CAM0[c][0])/10),0,0,0,0,0,0]
    return np.array(p,float)

def report(r):
    X,cw,tilt,K=unpack(r.x)
    for n,x in X.items(): print('%-9s'%n,x.round(3))
    print('cowl',cw.round(3),'tilt deg',np.degrees(tilt).round(2))
    for c in cams: print(c,'pos',(K[c][:3]*10).round(2),'f',round(float(np.exp(K[c][6])*F0[c][0])),'pp',(K[c][7:9]*100+np.array(SIZE[c])/2).round())
    for l in res(r.x,True): 
        if max(abs(x) for x in l[3:])>4: print('  ',l)
def solve(loss='soft_l1'):
    p=start();m=len(p)-9*len(cams)
    # cameras first, points held
    q=least_squares(lambda c:res(np.r_[p[:m],c]),p[m:],loss='soft_l1',f_scale=20,x_scale='jac',max_nfev=60);p[m:]=q.x;print('cams only',q.cost)
    for fs in (20,2): r=least_squares(res,p,loss=loss,f_scale=fs,x_scale='jac',max_nfev=50);p=r.x;print(fs,r.cost,r.nfev)
    return r
if __name__=='__main__':
    r=solve();print('cost',r.cost,len(r.fun),len(r.x));report(r);np.save('out.npy',r.x)
    J=r.jac;sg=np.sqrt(2*r.cost/(len(r.fun)-len(r.x)));cov=np.linalg.pinv(J.T@J)*sg**2;e=np.sqrt(np.diag(cov));X=unpack(e)[0];print('chi',sg);print({n:x.round(3).tolist() for n,x in X.items()})
