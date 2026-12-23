# common normal, one depth per instrument (known screw patterns); squares of unknown size also hold the normal
from plane import *
S={'asi':[(596.4,344),(773.2,346),(599.4,519),(775,519)],'tdi':[(612.6,565),(778.6,565),(614,727.4),(780,728)]}
def f(x):
    n=np.array([x[0],x[1],np.sqrt(1-x[0]**2-x[1]**2)]);o=[]
    for k,(g,(p,c)) in enumerate(G.items()):
        X=P3('panel-detail',p,n/(x[2+k]*1000));o+=[np.linalg.norm(X[a]-X[b])-L for a,b,L in c]
    for k,p in enumerate(S.values()):
        X=P3('panel-detail',p,n/624);s=x[6+k]*100;o+=[np.linalg.norm(X[a]-X[b])-s*m for a,b,m in ((0,1,1),(2,3,1),(0,2,1),(1,3,1),(0,3,2**.5),(1,2,2**.5))]
    return np.array(o)
r=least_squares(f,[0,-.13,.62,.62,.62,.62,.76,.73]);dof=len(r.fun)-len(r.x);s=np.sqrt(2*r.cost/dof);cov=np.linalg.inv(r.jac.T@r.jac)*s*s;e=np.sqrt(np.diag(cov))
print('sigma mm',s);print('normal',r.x[:2],'+-deg',np.degrees(e[:2]),'pitch',np.degrees(np.arcsin(-r.x[1])),'yaw',np.degrees(np.arcsin(r.x[0])))
print('depths mm',dict(zip(G,(r.x[2:6]*1000).round(1))),'+-',(e[2:6]*1000).round(1));print('squares in',r.x[6:]*100/IN)
