# One symmetric cockpit: aircraft axes (right,down,fwd), camera at 0. Unknowns: lean T, main depth D, side angle phi, seams' lateral xl,xr, console height/width.
from plane2 import *
from plane3 import Z,o0,x0,y0
A=json.load(open('axes.json'));Q=np.array([A['right'],A['down'],A['fwd']])
def aray(n,p): return ray(n,p)@Q.T
main=[]                                   # (rays, pairs)
for k,(p,c) in G.items(): main.append((aray('panel-detail',p),c,1/.6))
sqs=[(aray('panel-detail',p)) for p in S.values()]
for a,b,t,u in Z.values():
    c=(a+b)/2,(t+u)/2;P=np.array([o0+p*x0+q*y0 for p,q in ((a,c[1]),(b,c[1]),(c[0],t),(c[0],u))]);main.append((P@Q.T,[(0,1,49.6),(2,3,49.6)],1/1.0))
def ell(name,e): l,r,t,b=e;return aray(name,[(l,(t+b)/2),(r,(t+b)/2),((l+r)/2,t),((l+r)/2,b)])
right=[ell('panel-detail',(1537,1657,769,882)),ell('panel-detail',(1528,1653,888,1003)),ell('forward-view',(1251,1311,622,675.5)),ell('forward-view',(1246,1306,677,730))]
left=[ell('forward-view',(505,566,783,835))]
cab=aray('forward-view',[(504.5,731.5),(565.8,723.5),(508.3,784),(570,773.5)]);cabp=[(0,1,s2),(2,3,s2),(0,2,s2),(1,3,s2)]
seamR=aray('panel-detail',[(1522,500),(1513,800),(1505,1050)]);seamL=aray('panel-detail',[(307,560),(317,800),(326,1050)])
def nrm(phi,T): return np.array([np.sin(phi)*np.cos(T),np.sin(T),np.cos(phi)*np.cos(T)])
def hit(r,n,d): return r/(r@n)[:,None]*d
def seg(X,c,w): return [(np.linalg.norm(X[a]-X[b])-L)*w for a,b,L in c]
def res(p,full=False):
    T,D,phi,dl,dr,x1,x2=p[0],p[1]*100,p[2],p[3]*100,p[4]*100,p[5]*50,p[6]*50;yaw=p[7]
    n=nrm(yaw,T);o=[]
    off=p[8:8+len(main)]*10
    for (r,c,w),k in zip(main,off): o+=seg(hit(r,n,D+k),c,w)
    o+=list(off/6)                                   # instruments stand proud of the plate by some mm
    for r,s,k in zip(sqs,(x1,x2),(0,0)): o+=seg(hit(r,n,D+k),[(0,1,s),(2,3,s),(0,2,s),(1,3,s)],1/.6)
    nr,nl=nrm(phi,T),nrm(-phi,T)
    for r in right: o+=seg(hit(r,nr,dr),[(0,1,49.6),(2,3,49.6)],1/1.3)
    for r in left: o+=seg(hit(r,nl,dl),[(0,1,49.6),(2,3,49.6)],1/1.3)
    o+=seg(hit(cab,nl,dl),cabp,1/1.0)
    for r,m,d in ((seamR,nr,dr),(seamL,nl,dl)): o+=list((hit(r,n,D)@m-d)/6)
    o+=[yaw/np.radians(.5)]
    return np.array(o)
p0=np.r_[np.radians(16),6.25,np.radians(25),6.7,6.7,1.52,1.46,0,np.zeros(len(main))]
r=least_squares(res,p0);J=r.jac;s=np.sqrt(2*r.cost/max(1,len(r.fun)-len(p0)));e=s*np.sqrt(np.diag(np.linalg.pinv(J.T@J)))
if __name__=='__main__':
    print('chi',s);lab=['lean','D','phi','dl','dr','asi sq','tdi sq','yaw'];sc=[57.296,100,57.296,100,100,50/25.4,50/25.4,57.296]
    for l,v,ee,k in zip(lab,r.x,e,sc): print(l,round(v*k,3),'+-',round(ee*k,3))
    print('proud mm',dict(zip(list(G)+list(Z),(r.x[8:]*10).round(1))))
    f=r.fun[-(8+2+4+6+1):];print('right',f[:8].round(1),'left',f[8:10].round(1),'cabin',f[10:14].round(1),'seams',f[14:20].round(1))
    json.dump(dict(Q=Q.tolist(),lean=r.x[0],D=r.x[1]*100,phi=r.x[2],dl=r.x[3]*100,dr=r.x[4]*100,yaw=r.x[7]),open('joint.json','w'))
