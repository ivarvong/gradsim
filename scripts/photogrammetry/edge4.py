# The chine's edge z(s), h(s) from its outline on both sides in the photographs from above (A, E); F, low and head-on, checks.
from paths import PHOTOS,REPO,HERE,OUT
from tri import *
from edge3 import pj,href,L,R
CH=np.array(json.load(open(OUT+'/ch.json')));RI=np.array(json.load(open(OUT+'/ri.json')))
gz=lambda s:np.interp(s,CH[:,0],CH[:,1]);r=lambda s:np.interp(s,RI[:,0],RI[:,1])
G={('A',-1):[(2,10),(2.5,7),(3,7.5),(3.5,7),(4,6),(5,3),(6,1),(7,-1.5),(8,-4),(9,-6.5),(10,-8),(11,-9),(12,-9),(13,-9),(14,-7.5),(15,-5.5)],
('A',1):[(2.5,17),(3,16),(4,14),(5,12),(6,9.5),(7,6),(8,3),(9,1),(10,0),(10.8,-1)],
('E',-1):[(2,9),(3,7),(4,5.5),(5,4.5),(6,3),(7,2.5),(8,1),(9,-1.5),(10,-3),(11,-4.5),(12,-5),(13,-5.5),(14,-5.5),(15,-4.5)],
('E',1):[(3.3,7.5),(4,7.5),(5,6.5),(6,5.5),(7,4),(8,2.5),(9,.5),(10,-1),(11,-2),(12,-3),(13,-3.5),(14,-3.5),(15,-3)]}
W=24;K=6;obs={}
for (v,sd),g in G.items():
    st=np.load(fOUT+'/st_{v}{sd}.npy');g=np.array(g);ss=np.arange(g[0,0],g[-1,0]+.01,.25);o=[]
    for s in ss:
        j=int(round((s-.3)/.02));row=st[max(0,j-6):j+7].mean(0);d=abs(np.gradient(np.convolve(row,np.ones(5)/5,'same')));c=int((np.interp(s,g[:,0],g[:,1])+W)*K);a=slice(c-14,c+15);w=d[a]**4;o.append(((np.arange(c-14,c+15)*w).sum()/w.sum())/K-W)
    obs[v,sd]=(ss,np.array(o));print(v,sd,np.round(o,1).tolist())
def edge(s,z,h,sd):return np.array([[s,h,sd*z]])
print('   s   z      h-plane | resid px A- A+ E- E+ | A-pair-only, E-pair-only z,rise | F px off')
out=[]
for s in np.arange(2.5,15.01,.5):
    rows=[]
    z0=gz(s);h0=href(s)+r(s)
    for k,(v,sd) in enumerate(G):
        ss,o=obs[v,sd]
        if s<ss[0]-.01 or s>ss[-1]+.01:continue
        P=lambda s_,dz=0,dh=0:pj(v,np.array([[s_,href(s_)+r(s_)+dh,sd*(gz(s_)+dz)]]))[0]
        t=P(s+.05)-P(s-.05);n=np.array([-t[1],t[0]]);n/=np.linalg.norm(n);n*=np.sign(n@(P(s,.05)-P(s)))
        rows.append((k,n@(P(s,.01)-P(s))/.01,n@(P(s,0,.01)-P(s))/.01,np.interp(s,ss,o)))
    M=np.array(rows)
    def sol(M):
        x=np.linalg.lstsq(M[:,1:3],M[:,3],rcond=None)[0];return x,M[:,3]-M[:,1:3]@x
    x,re=sol(M);z,h=z0+x[0],h0+x[1];alt=[]
    for q in((0,1),(2,3)):
        m=M[np.isin(M[:,0],q)]
        if len(m)==2:y=sol(m)[0];alt.append((round(z0+y[0],3),round(r(s)+y[1],3)))
    f=[]
    for sd,F in((-1,R),(1,L)):
        p=pj('F',edge(s,z,h,sd))[0];f.append(round(p[1]-np.interp(p[0]*-sd,F[:,0]*-sd,F[:,1]),1))
    out.append((s,z,h-href(s)));print(f'{s:5.1f} {z:.3f} (was {z0:.3f}) rise {h-href(s):.3f} (was {r(s):.3f})',re.round(1),alt,f)
np.save(OUT+'/edge.npy',out)
