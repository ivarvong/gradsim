from plane2 import *;from rectify import frame
Z={'rpmR':(205.6,255.5,-6.1,44.2),'egtL':(154.8,203.1,80.8,129.7),'egtR':(204.2,254.4,81.1,129.8),'nozL':(152,202.2,130.5,180),'nozR':(203.5,253.9,130.9,180),'ffL':(151.7,201.4,184.4,235),'ffR':(203.3,254.4,185,235.2),'oilL':(151.1,201.4,235.5,286.9),'oilR':(202.2,254.2,235.6,286.9),'hydA':(97.8,147.4,188.9,240)}
o0,x0,y0,n0=frame(np.array([0,-.1264,.992]),625)
R4=[]
for a,b,t,u in Z.values():
    c=(a+b)/2,(t+u)/2
    P=[o0+p*x0+q*y0 for p,q in ((a,c[1]),(b,c[1]),(c[0],t),(c[0],u))];R4.append(np.array(P)/np.linalg.norm(P,axis=1)[:,None])
def h(x):
    n=np.array([x[0],x[1],np.sqrt(1-x[0]**2-x[1]**2)]);o=[]
    for r in R4:
        X=r/(r@n)[:,None]*630;o+=[(np.linalg.norm(X[0]-X[1])-x[8]*50)*.7,(np.linalg.norm(X[2]-X[3])-x[8]*50)*.7]   # read to 1 mm
    return np.r_[f(x[:8]),o]
q=least_squares(h,np.r_[r.x,1]);J_=q.jac;s=np.sqrt(2*q.cost/(len(q.fun)-9));e=s*np.sqrt(np.diag(np.linalg.inv(J_.T@J_)))
print('sigma',s,'pitch %.2f+-%.2f yaw %.2f+-%.2f'%(np.degrees(np.arcsin(-q.x[1])),np.degrees(e[1]),np.degrees(np.arcsin(q.x[0])),np.degrees(e[0])),'depths',(q.x[2:6]*1000).round(1),'+-',(e[2:6]*1000).round(1),'2in bezel OD at 630:',q.x[8]*50)
