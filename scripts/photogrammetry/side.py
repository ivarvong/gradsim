# side-panel planes: rims of round 2 in instruments are circles of 49.6 mm (clamp) ; the inner edge lies on the main panel
from rectify import *
from scipy.optimize import least_squares
nm=np.array([np.sin(np.radians(.91)),-np.sin(np.radians(5.63)),.995]);nm/=np.linalg.norm(nm);D=628.
def fit(name,ell,seam,x0,seam_sigma=6.):
    rays=[ray(name,[(l,(t+b)/2),(r,(t+b)/2),((l+r)/2,t),((l+r)/2,b)]) if len(e)==5 else ray(name,e[0]) for e in ell for (l,r,t,b,*_) in [e if len(e)==5 else (0,0,0,0,0)]]
    sz=[e[4] if len(e)==5 else e[1] for e in ell]
    sr=ray(name,seam);S=sr/(sr@nm)[:,None]*D
    def f(p):
        o=[]
        for r,L in zip(rays,sz):
            X=r/(r@p)[:,None]
            # ellipse fitted through 4 tangency readings: use both diameters and the diagonal equality
            o+=[(np.linalg.norm(X[0]-X[1])-L),(np.linalg.norm(X[2]-X[3])-L)]
        o+=list((S@p-1)/np.linalg.norm(p)/seam_sigma)
        return np.array(o)
    r=least_squares(f,x0);p=r.x;d=1/np.linalg.norm(p);n=p*d
    A=json.load(open('axes.json'));Q=np.array([A['right'],A['down'],A['fwd']])
    print(name,'n',n.round(3),'d',round(d,1),'aircraft n',(Q@n).round(3),'angle to main',np.degrees(np.arccos(n@nm)).round(1),'res',r.fun.round(2))
    return n,d
# readings: extreme left, right, top, bottom of each bezel (px), outer diameter mm
fit('panel-detail',[(1537,1657,769,882,49.6),(1528,1653,888,1003,49.6)],[(1522,500),(1510,900)],[0,0,1/628])
fit('forward-view',[(1251,1311,622,675.5,49.6),(1246,1306,677,730,49.6)],[(1250,500),(1240,760)],[0,0,1/628])
fit('forward-view',[(505,566,783,835,49.6),([(504.5,732),(565.5,724),(507.5,784),(569,774.5)],0)][:1],[(664,500),(677,750)],[0,0,1/628])
