# The whole aircraft: the five cameras of out.py and three more from behind and the left (T, S, R), with the rudders free to have been
# turned differently on each day. World as in out.py: aft of the nose/boom joint, up, right (m).
import numpy as np,json,sys
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation as Ro
import out as O
SIZE=dict(O.SIZE,T=(1920,1195),S=(1920,699),R=(1200,803));cams=list(SIZE)
P={k:{c:dict(v) for c,v in d.items()} for k,d in O.P.items() if k not in('finLEtop','finTEtop','wingtip')}
def add(n,c,**k): P.setdefault(n,{}).setdefault(c,{}).update(k)
# rudder corners in the plane of the undeflected fin: L leading, T trailing edge; T tip, B base
for c,s,n,u,v,g in [
 ('T','L','rLT',737,127,1.5),('T','L','rTT',1170,31,1.5),('T','L','rTB',1236,386,3),('T','L','rLB',412,499,3),
 ('S','L','rLT',1403.5,60.5,2),('S','L','rTT',1695,23,2.5),('S','L','rTB',1761,224,5),
 ('D','L','rLT',1416.1,527.8,2),('D','L','rTT',1449.1,543.5,2),('D','L','rTB',1480.4,643,2.5),('D','L','rLB',1417.4,629.1,2.5),
 ('D','R','rLT',1027,546,2.5),('D','R','rTT',1087.8,558.3,2.5),('D','R','rTB',1075.2,658.3,3),
 ('E','R','rLT',586,28.5,2),('E','R','rTT',610.5,19,2),('E','R','rLB',515.5,258,2),('E','R','rTB',556,238.2,2),
 ('E','L','rLT',1417.5,24,2.5),('E','L','rLB',1506.5,249,2),('E','L','rTB',1424,232,2.5),
 ('F','R','rLT',653,290.4,1.5),('F','R','rTT',677,312.3,1.5),('F','R','rLB',594,432.3,1.5),('F','R','rTB',644.5,455.9,1.5),
 ('F','L','rLT',1233.5,278.6,1.5),('F','L','rTT',1193.6,306.4,1.5),('F','L','rLB',1310.9,415.2,1.5),('F','L','rTB',1227.4,451.8,1.5),
 ('R','L','rTT',286,82,1.5),('R','L','rLT',320,146,1.5),('R','L','rTB',225.5,248,1.5),('R','L','rLB',305,301,2),
 ('R','R','rLT',862.7,147,1.5),('R','R','rTB',994.5,236,2)]: add(n,c,**{s:(u,v,g)})
for c,s,n,u,v,g in [
 ('T','L','stubLE',340,580,2),('T','L','sTB',1240,432,2),('T','L','sTT',1237,391,3),
 ('S','L','stubLE',1169,315,3),
 ('D','L','stubLE',1408.7,659.1,3),('D','L','sLT',1409.6,633,2.5),('D','L','sTT',1497.8,647.4,2.5),('D','L','sTB',1500,657,4),
 ('E','R','stubLE',496.7,327.8,2),
 ('F','L','sLT',1296.7,423.3,2),
 ('R','L','sTT',192,239,1.5),('R','L','sTB',184.5,259,1.5),('R','L','stubLE',315.5,346,2),('R','L','sLT',316.5,311,3),
 ('R','R','sTT',1001,237.3,1.5),('R','R','sTB',1009,254.6,1.5),('R','R','stubLE',864.5,344,2),
 ('T','L','elOI',1075,991.5,1.5),('S','L','elOI',1785,527,3),('R','L','elOI',37,483,3),
 ('E','R','tipF',28,439,2),('A','R','tipF',31,401,2),('B','R','tipF',16,281,2),('T','L','tipF',545,990,60),

 ('T','L','elTE',1665,879,2.5),('T','L','elTO',1497,882,2.5),('T','L','elHI',1420,787,2.5),('R','L','elHI',519.5,396,2),('R','R','elHI',680,396,2),('R','R','elTE',659,454.6,2),('R','L','elTE',551,446,4),
 ('R','R','elTO',907.7,455.8,2),('R','L','elTO',294,448,4)]: add(n,c,**{s:(u,v,g)})
if 'T' in P['tipF']: del P['tipF']['T']
COWL={c:{s:list(v) for s,v in d.items()} for c,d in O.COWL.items()}
# the ejector's exit, a circle of free radius: left, right, top, bottom
EXIT={'T':{'L':(1048,1188,543,900,2)},'R':{'L':(105.5,241,314,453,1.5),'R':(951,1091,311,452.7,1.5)},'S':{'L':(None,1726,304.5,None,4)}}
F0=dict(O.F0,T=(2000,.02),S=(1410,.02),R=(915,.04));PP=dict(O.PP,T=(12,120),S=(15,300),R=(12,12))
CAM0=dict(O.CAM0);PRE={}
names=[n for n in P if n!='noseTip'];C=[n for n in names if 'C' in next(iter(P[n].values()))];RUD=('rLT','rTT','rTB','rLB')
X0={'rLT':(29.6,3.4,-3.4),'rTT':(31.9,3.4,-3.4),'rTB':(31.4,1.6,-4),'rLB':(27.6,1.6,-3.9),'sTB':(31.4,1.3,-4),'sTT':(31.4,1.5,-4),'sLT':(27.6,1.6,-3.9),'tipTE':(28.6,-2.2,8.4),'tipF':(27.3,-.2,8.47),'elOI':(29.35,-3.,5.7),'elHI':(28.7,-2.1,.75),'elTE':(30.3,-.1,1),'elTO':(29.9,-.1,2.9)}
DEFL=[('E','R'),('E','L'),('F','R'),('F','L'),('D','R'),('D','L'),('R','R'),('R','L')]   # T, S and the rest of 2024: taken as straight
look=O.look
def side(x,s): return x*np.array([1,1,{'R':1,'L':-1,'C':1}[s]])
class M:
    def __init__(m): m.i={};m.n=0
    def add(m,k,v): v=list(np.atleast_1d(v));m.i[k]=(m.n,m.n+len(v));m.n+=len(v);return v
def build(cs):
    m=M();p=[]
    r=np.load('out.npy');Xo,cw,tilt,K=O.unpack(r)
    for n in names:
        x=Xo.get(n);x=np.array(X0[n] if x is None else x,float);x[2]=abs(x[2]);p+=m.add(n,x[:2] if n in C or n in('tipF',) else x)
    p+=m.add('cowl',[*cw,*tilt]);p+=m.add('exit',[32.1,.05,4.2,0,0,.72]);p+=m.add('hinge',[29.3])
    p+=m.add('defl',[0.]*len(DEFL))
    for c in cs: p+=m.add('K'+c,list(K[c])+[0.] if c in K else PRE[c])
    p+=m.add('k1',[0.]);return m,np.array(p,float)
BASE=dict(O.BASE)
def camK(m,p,c): a,b=m.i['K'+c];return p[a:b]
def proj(m,p,c,Q):
    K=camK(m,p,c);pos=K[:3]*10;Rm=Ro.from_rotvec(K[3:6]).as_matrix()@BASE[c];q=(np.atleast_2d(Q)-pos)@Rm.T
    x=q[:,:2]/q[:,2:]
    if c=='R': x=x*(1+p[m.i['k1'][0]]*(x**2).sum(1))[:,None]
    return x*np.exp(K[6])*F0[c][0]+K[7:9]*100+np.array(SIZE[c])/2
def X(m,p,n,c,s):
    a,b=m.i[n];v=p[a:b]
    x=np.array([*v,0.]) if n in C else np.array([*v,8.471]) if n in('tipF',) else v.copy()
    if n in RUD and (c,s) in DEFL:
        g=lambda k:p[slice(*m.i[k])]
        # the hinge: across the base's line in the fin's plane, at one station of it
        lb,tb,lt=g('rLB'),g('rTB'),g('rLT');t=(p[m.i['hinge'][0]]-lb[0])/(tb[0]-lb[0]);h=lb+(tb-lb)*t
        u=(tb-lb)/np.linalg.norm(tb-lb);w=lt-lb;w=w-u*(w@u);w/=np.linalg.norm(w)
        d=p[m.i['defl'][0]+DEFL.index((c,s))];x=h+Ro.from_rotvec(w*d*(1 if s=='R' else -1)).apply(x-h)
    return side(x,s)
th=np.linspace(0,2*np.pi,49)
def circ(v,r,s):
    n=np.array([1,v[3],v[4]]);n/=np.linalg.norm(n);u=np.cross(n,[0,0,1.]);u/=np.linalg.norm(u);w=np.cross(n,u)
    return side(v[:3]+r*(np.cos(th)[:,None]*u+np.sin(th)[:,None]*w),s)
def res(p,m,cs,full=False,hold=()):
    o=[];lab=[]
    for n in P:
        for c in P[n]:
            if c not in cs: continue
            for s,(u,v,g) in P[n][c].items():
                x=np.zeros(3) if n=='noseTip' else X(m,p,n,c,s);e=proj(m,p,c,x)[0]-(u,v);lab.append((n,c,s,*e.round(1),g))
                if (n,c) in hold: e=e*0
                o+=list(e/g)
    for nm,D in (('cowl',COWL),('exit',EXIT)):
        v=p[slice(*m.i[nm])];r=O.R_LIP if nm=='cowl' else v[5]
        for c in D:
            if c not in cs: continue
            for s,(*l,g) in D[c].items():
                q=O.ext(proj(m,p,c,circ(v,r,s)));e=[0. if t is None else a-t for a,t in zip(q,l)];o+=list(np.array(e)/g);lab.append((nm,c,s,*np.round(e,1),g))
    for c in cs: K=camK(m,p,c);o+=[K[6]/F0[c][1],K[7]*100/PP[c][0],K[8]*100/PP[c][1]]
    o+=list(p[slice(*m.i['cowl'])][3:5]/.05)+list(p[slice(*m.i['exit'])][3:5]/.05)+[p[m.i['k1'][0]]/.12,(p[m.i['hinge'][0]]-29.3)/1.]+list(p[slice(*m.i['defl'])]/.35)
    g=lambda k:p[slice(*m.i[k])]
    # stated: the rudder's base and the stub's top are one line, and the rudder's plane is the stub's (flat fin)
    lb,tb,lt=g('rLB'),g('rTB'),g('rLT');nv=np.cross(tb-lb,lt-lb);nv/=np.linalg.norm(nv)
    o+=[(g(k)-lb)@nv/.02 for k in('rTT','sTT','sTB','sLT','stubLE')]
    # the all-moving tail's published chords and span (Kock, NASA CP-2054 Table I): scale along the aircraft
    tt=g('rTT');ub=(tb-lb)/np.linalg.norm(tb-lb);w=(lt+tt)/2-(lb+tb)/2;w=w-ub*(w@ub)
    o+=[(np.linalg.norm(tb-lb)-4.512)/.015,(np.linalg.norm(tt-lt)-2.387)/.015,(np.linalg.norm(w)-1.892)/.015]
    # level: where the frame's nose-to-tail axis points is free (nothing measured depends on it); hold it to the crank and the inner elevon
    o+=[(g('crank')[1]+.0571*g('crank')[0]+.31)/.002,(g('stubLE')[1]+.0571*g('stubLE')[0]+.31-.98)/.002]
    o+=list((g('sTT')-tb)/.04)+list((g('sLT')-lb)/.05)
    return lab if full else np.array(o)
# starting cameras for the new views, from points already roughly known
for c,pos,tgt in (('T',(37,.8,-14),(29.5,1,-4)),('S',(28,-.2,-17),(26,.5,-4)),('R',(50,-.2,0),(20,1,0))): BASE[c]=look(np.array(pos,float),np.array(tgt,float));PRE[c]=[pos[0]/10,pos[1]/10,pos[2]/10,0,0,0,0,0,0,0.]
from scipy.optimize._numdiff import approx_derivative,group_columns
def solver(p,m,cs,fs,n,hold=()):
    f=lambda q:res(q,m,cs,False,hold);rg=np.random.default_rng(1);q=p+rg.normal(size=len(p))*1e-3
    S=np.abs(approx_derivative(f,q,'2-point',abs_step=1e-5))>0;G=(S,group_columns(S))
    return least_squares(f,p,jac=lambda q:approx_derivative(f,q,'2-point',sparsity=G).toarray(),loss='linear' if fs is None else 'soft_l1',f_scale=fs or 1,x_scale='jac',max_nfev=n)
if __name__=='__main__':
    cs=cams;m,p=build(cs);rows=lambda f:None
    import os
    if '--cold' in sys.argv or not os.path.exists('out2.npz'):
        from scipy.optimize import differential_evolution
        for c in 'TSR':
            a,b=m.i['K'+c];tr=[(n,s_,uv) for n in P if c in P[n] for s_,uv in P[n][c].items() if n not in('tipF','noseTip')]
            def f(k):
                q=np.r_[p[:a],k,p[b:]];K=k;pos=K[:3]*10;Rm=Ro.from_rotvec(K[3:6]).as_matrix()@BASE[c];o=[]
                for n,s_,(u,v,g) in tr:
                    x=(X(m,p,n,c,s_)-pos)@Rm.T;d=np.array([(u-SIZE[c][0]/2),(v-SIZE[c][1]/2),F0[c][0]]);d/=np.linalg.norm(d);o+=list((x/np.linalg.norm(x)-d)*F0[c][0]/10)
                return np.array(o+list(K[6:]*100))
            best=None
            for dp in [(0,0,0),(5,0,-6),(-4,0,5),(0,2,-5),(8,1,0),(-3,-2,-3)]:
                k0=p[a:b].copy();k0[:3]+=np.array(dp)/10
                r=least_squares(f,k0,loss='soft_l1',f_scale=3,max_nfev=60);best=r if best is None or r.cost<best.cost else best
            p[a:b]=best.x;print(c,'alone',round(best.cost,1),'pos',(best.x[:3]*10).round(1),'rot',best.x[3:6].round(2))
    else:
        z=np.load('out2.npz')
        for k in m.i:
            if k in z and len(z[k])==m.i[k][1]-m.i[k][0]: p[slice(*m.i[k])]=z[k]
    for fs in (None,15,2): r=solver(p,m,cs,fs,40);p=r.x;print(fs,r.cost,r.nfev,flush=True)
    J=r.jac;sg=np.sqrt(2*r.cost/(len(r.fun)-len(p)));sd=np.sqrt(np.diag(np.linalg.pinv(J.T@J)))*sg;print('chi',sg,len(r.fun),len(p))
    np.savez('out2.npz',**{k:p[slice(*m.i[k])] for k in m.i})
    for n in list(names)+['cowl','exit','hinge']:
        a,b=m.i[n];v=p[a:b].copy()
        if len(v)>1: v[1]+=.0571*v[0]+.31
        print('%-9s'%n,v.round(3),'+-',sd[a:b].round(3))
    print('defl deg',dict(zip(map(''.join,DEFL),np.degrees(p[slice(*m.i['defl'])]).round(1))),'k1',p[m.i['k1'][0]])
    for c in cs: K=camK(m,p,c);print(c,'pos',(K[:3]*10).round(2),'f',round(float(np.exp(K[6])*F0[c][0])),'pp',(K[7:9]*100+np.array(SIZE[c])/2).round())
    for l in res(p,m,cs,True):
        if max(abs(x) for x in l[3:-1])>2.5*l[-1]: print('  ',l)
