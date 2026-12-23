# The chine's edge in space: each outline point of the photograph from above (A), on its ray, where it also lies on the edge's
# line in the low head-on photograph (F); E is the check.
from tri import *
L=np.array([(932.5,476),(857,476),(755,484),(726,486),(690,489),(655,493),(626,497),(605,502.5),(595,507),(585,511),(581,516)],float)
R=np.array([(965,476),(1027.5,473),(1157.5,479),(1190,477.5),(1227,480.5),(1265,486),(1290,493),(1300,495),(1310,501),(1312,506)],float)
def pj(v,q):
    E=np.array(C[v]['E']);p=(E[:,:3]@q.T).T+E[:,3];c=C[v];return np.c_[c['f']*p[:,0]/p[:,2]+c['pp'][0],c['f']*p[:,1]/p[:,2]+c['pp'][1]]
a=lambda X,Y:(150+X/2.8,1290+(Y-812)/2.8)
AR=[(510,1375),(600,1335),(690,1295),(735,1262),(850,1175),(1000,1145),(1080,1115),(1150,1080),(1250,1025),(1320,985),(1400,940)]
AL=[(375,1430),(365,1385),(340,1335),(300,1290),(280,1260),(160,1110),(150,1080),(130,1020),(105,950),(90,900),(78,850),(72,815)]
href=lambda s:.0201*(15.45-s)
if __name__=='__main__':
  for v in 'AEF':
    E=np.array(C[v]['E']);print(v,'camera',(-np.linalg.inv(E[:,:3])@E[:,3]).round(2))
  for sd,P,F in((-1,AR,R),(1,AL,L)):
    print('side',sd)
    for X,Y in P:
        o,d=pray('A',*a(X,Y));t=np.arange(3,40,.002);q=o+d*t[:,None];q=q[(q[:,0]>-.2)&(q[:,0]<9)&(q[:,2]*sd>0)&(abs(q[:,1])<.8)]
        if len(q)<5:print('none');continue
        f=pj('F',q);y=np.interp(f[:,0]*(1 if sd<0 else -1),(F[:,0]*(1 if sd<0 else -1)),F[:,1]);g=f[:,1]-y;k=np.where(np.sign(g[:-1])!=np.sign(g[1:]))[0]
        e=pj('E',q)
        print((X,Y),[('s z',q[i,[0,2]].round(3),'rise %.3f'%(q[i,1]-href(q[i,0])),'E px',e[i].round(1)) for i in k])
