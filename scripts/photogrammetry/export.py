from dials import pt,ray,proj,json,np
exec(open('items.py').read());exec(open('texts.py').read())
J=json.load(open('joint.json'));Q=np.array(J['Q']);T_=J['lean']
def nrm(phi,T): return np.array([np.sin(phi)*np.cos(T),np.sin(T),np.cos(phi)*np.cos(T)])
con_h=-1
H=dict(RC=427.3,LC=444.1)
cam=lambda v:np.array(v)@Q.T
pn=Q@np.array([0,0,1.]);
PL={'M':(nrm(0,T_),J['D']),'S':(nrm(0,T_),J['D']-45),'R':(nrm(J['phi'],T_),J['dr']),'L':(nrm(-J['phi'],T_),J['dl']),'RC':(np.array([0,1,0]),H['RC']),'LC':(np.array([0,1,0]),H['LC'])}
def aray(c,u,v):
    p,q=pt(c,u,v);return (ray(p,[q])@Q.T)[0]
def hit(pl,c,u,v): n,d=PL[pl];r=aray(c,u,v);return r/(r@n)*d
# pedestal and lower-left strip: hang from the panels' lower edges
b=hit('M','fv',960,772);PL['P']=(pn,b@pn)
b=hit('L','e3',620,1340);m=np.array([-.30,.80,.52]);m/=np.linalg.norm(m);PL['B']=(m,b@m)
PL['Q']=(np.array([0,1,0.]),424.)
xn=np.cross([0,0,1.],[1,.39,0]);xn/=np.linalg.norm(xn);xn=xn if xn[1]>0 else -xn;q=aray('ls',1276,384);PL['X']=(xn,float((q/q[0]*-470)@xn))
adi=hit('M','c5',517.5,545);hs=hit('M','c6',515,428);sl=np.mean([hit('M','pd',*p)[0] for p in ((307,560),(326,1050))]);sr=np.mean([hit('M','pd',*p)[0] for p in ((1522,500),(1505,1050))])
print('lateral mm: ADI %.1f HSI %.1f seams mean %.1f consoles mean %.1f'%(adi[0],hs[0],(sl+sr)/2,(np.mean([.688,1.0297])*427.3-np.mean([.5808,.9096])*444.1)/2))
F={}
for k,(n,d) in PL.items():
    r=np.array([1,0,0.]);x=r-n*(r@n);x/=np.linalg.norm(x);y=np.cross(n,x)     # x right, y down, n away
    F[k]=(n*d,x,y,n)
def uv(pl,c,u,v): o,x,y,n=F[pl];X=hit(pl,c,u,v)-o;return round(float(X@x),1),round(float(X@y),1)
def size(pl,c,u,v,du): a=uv(pl,c,u-du/2,v);b=uv(pl,c,u+du/2,v);return round(float(np.hypot(a[0]-b[0],a[1]-b[1])),1)
def box(pl,c,l,t,r,b):
    q=[uv(pl,c,l,(t+b)/2),uv(pl,c,r,(t+b)/2),uv(pl,c,(l+r)/2,t),uv(pl,c,(l+r)/2,b)];return [round((q[0][0]+q[1][0])/2,1),round((q[2][1]+q[3][1])/2,1),round(np.hypot(q[1][0]-q[0][0],q[1][1]-q[0][1]),1),round(np.hypot(q[3][1]-q[2][1],q[3][0]-q[2][0]),1)]
D={'gauges':[],'toggles':[],'lamps':[],'knobs':[],'buttons':[],'texts':[],'lines':[],'rings':[],'plates':{}}
for id,pl,c,l,t_,r,b,fl,kind in G:
    if c=='oz': 
        p=pt(c,l,t_)[1];q=pt(c,r,b)[1];c,l,t_,r,b='pd',p[0],p[1],q[0],q[1]
        a=pt('oz',*G[[g[0] for g in G].index(id)][3:5])[1]
        g=[g for g in G if g[0]==id][0];L_=pt('oz',g[3],(g[4]+g[6])/2)[1];R1=pt('oz',g[5],(g[4]+g[6])/2)[1];T1=pt('oz',(g[3]+g[5])/2,g[4])[1];B1=pt('oz',(g[3]+g[5])/2,g[6])[1];l,r,t_,b=L_[0],R1[0],T1[1],B1[1]
    D['gauges'].append([id,pl,*box(pl,c,l,t_,r,b),(box(pl,c,*fl) if fl else 0),kind])
for pl,c,u,v,th,s in T: D['toggles'].append([pl,*uv(pl,c,u,v),th,s])
for pl,c,u,v,k in P: D['lamps'].append([pl,*uv(pl,c,u,v),k])
for pl,c,u,v,d,a,k in K: D['knobs'].append([pl,*uv(pl,c,u,v),size(pl,c,u,v,d),a,k])
for pl,c,l,t_,r,b,f,w,i in B: D['buttons'].append([pl,*box(pl,c,l,t_,r,b),f,w,i])
for pl,c,u,v,s,h,rot in X: D['texts'].append([pl,*uv(pl,c,u,v),s,h]+([rot] if rot else []))
for pl,c,w,ps in W: D['lines'].append([pl,w,[uv(pl,c,*p) for p in ps]])
for pl,c,u,v,r,a,b in R_: D['rings'].append([pl,*uv(pl,c,u,v),round(size(pl,c,u,v,2*r)/2,1),a,b])
for k,ps in O.items(): D['plates'][k]=[uv(k,*p) for p in ps]
CL=(adi[0]+hs[0])/2;D['centre']=round(CL,1)
D['planes']={k:[[round(float(q),6) for q in w] for w in f] for k,f in F.items()}
json.dump(D,open('layout.json','w'));print({k:len(v) for k,v in D.items() if hasattr(v,'__len__')})
for g in D['gauges']: print(g)
print(D['plates'])
