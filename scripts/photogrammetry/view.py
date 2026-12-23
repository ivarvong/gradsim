from edges import *
F=json.load(open('solids.json'))['F']
Pm={n:toM(X[n])[0] for n in ('paneLow','paneTop','sideLowF','sideTopF')}
IN=.03
def ln(a,b,inn): # inward shift: to the centre line and down/aft
    a,b=Pm[a].copy(),Pm[b].copy();n=np.array([.35,-.6,-.7]);n/=np.linalg.norm(n);return a+n*inn,b+n*inn
def resv(p,full=False):
    o=[];V=np.array([p[0],p[1],-.0145]);c,s=np.cos(p[2]),np.sin(p[2])
    for key,(a,b) in (('inner',('paneLow','paneTop')),('outer',('sideLowF','sideTopF'))):
        A,B=ln(a,b,IN)
        for sd,sg in (('L',-1),('R',1)):
            n=np.cross((A*[1,1,sg])-V,(B*[1,1,sg])-V);n/=np.linalg.norm(n)
            for r,d,ah in F[key+sd][:3]:
                h=-d*c+ah*s;f=ah*c+d*s;o.append(float(np.array([-f,h,r])@n))
    return np.degrees(o)
best=[]
for pit in (None,0.):
    f=(lambda q:np.r_[resv(q),q[2]*57.3/2]) if pit is None else (lambda q:resv([*q,0]))
    r=least_squares(f,[4.8,1.1,0][:3 if pit is None else 2]);print(r.x.round(3),r.fun.round(1))
