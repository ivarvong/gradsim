# errors.py: how far the drawn airframe lies from the photographs, part by part: the drawing's named points thrown into each
from paths import PHOTOS,REPO,HERE,OUT
# photograph by its recovered camera against the pixel clicked there, before (base branch) and after; px of the photograph and cm.
import json,numpy as np
from tri import *
import out as O,out2 as O2
C2=json.load(open('camsout.json'));H=json.load(open(OUT+'/mp_new.json'));B=json.load(open(OUT+'/mp_old.json'))
def pj(v,q):
    c=C2[v];E=np.array(c['E']);p=E[:,:3]@q+E[:,3];x=p[:2]/p[2];x=x*(1+(c.get('k1')or 0)*(x@x));return np.array([c['f']*x[0]+c['pp'][0],c['f']*x[1]+c['pp'][1]]),c['f']/p[2]
sd={'R':1,'L':-1};G={'fins':('rLT','rTT','rLB','rTB'),'spike tips':('spike',),'elevon hinge, inner end':('elHI',)}
STRAIGHT='TS'
def pts(names,M):
    r=[]
    for n in names:
        for v,d in O2.P.get(n,{}).items():
            if n[0]=='r' and v not in STRAIGHT: continue
            for s,(x,y,_) in d.items():
                q=np.array(M['P'][n],float);q[2]*=sd[s];p,k=pj(v,q);r.append((np.hypot(p[0]-x,p[1]-y),k))
    return np.array(r)
def rim(D,n,M,r0):
    r=[];th=np.linspace(0,2*np.pi,73)
    for v,d in D.items():
        for s,(*l,_) in d.items():
            c=np.array(M['P'][n],float);c[2]*=sd[s];Q=np.array([pj(v,c+M[r0]*np.array([0,np.sin(t),np.cos(t)]))[0] for t in th]);k=pj(v,c)[1]
            for a,b in zip((Q[:,0].min(),Q[:,0].max(),Q[:,1].min(),Q[:,1].max()),l):
                if b is not None:r.append((abs(a-b),k))
    return np.array(r)
def row(n,b,a):
    f=lambda r:f'{np.median(r[:,0]):6.1f} px {np.median(r[:,0]/r[:,1])*100:6.1f} cm (worst {np.max(r[:,0]):5.1f} px)'
    print(f'{n:28s} n={len(a):3d} | before {f(b)} | after {f(a)}')
for n,k in G.items(): row(n,pts(k,B),pts(k,H))
row('inlet lips',rim(O2.COWL,'cowl',B,'rLip'),rim(O2.COWL,'cowl',H,'rLip'));row('exhaust rims',rim(O2.EXIT,'exit',B,'rExit'),rim(O2.EXIT,'exit',H,'rExit'))
def line(n,M):
    r=[]
    for v,d in O2.P[n].items():
        for s,(x,y,_) in d.items():
            Q=np.array([(*pj(v,np.array(q)*[1,1,sd[s]])[0],pj(v,np.array(q)*[1,1,sd[s]])[1]) for q in M['outline']]);a,b=Q[:-1,:2],Q[1:,:2];e=b-a;t=np.clip(((np.array([x,y])-a)*e).sum(1)/((e*e).sum(1)+1e-9),0,1);d2=np.hypot(*(a+e*t[:,None]-[x,y]).T);i=d2.argmin();r.append((d2[i],Q[i,2]))
    return np.array(r)
row('wing: the crank',line('crank',B),line('crank',H));row('wing: the tip',line('tipF',B),line('tipF',H))
m=np.load(OUT+'/edge.npy');z=lambda s:np.interp(s,m[:,0],m[:,1])
for w,s0,s1 in(('chine edge, 2.5 to 15 m',2.5,15),):
    r=[[abs(e[1]-z(e[0]))*100 for e in M['edge'] if s0<=e[0]<=s1] for M in(B,H)];print(f'{w:28s} n={len(r[0]):3d} | before {np.median(r[0]):6.1f} cm (worst {max(r[0]):.1f}) | after {np.median(r[1]):6.1f} cm (worst {max(r[1]):.1f})')
print('gear',B['gear'],H['gear'])
