import sys;sys.argv=['x']
from le import *
def pt(c,s,h,zz): return proj(m,p,c,np.array([[s,y(s,h),zz]]))[0]
def r(q):
    sn,hn,pn,sm,hm,zm,pm=q;o=[]
    for (c,u,v,sg,w) in [('F',918.5,868,1,1.5),('F',984.6,868,-1,1.5),('E',939.6,977,1,1.5),('E',999.4,977,-1,1.5),('R',579,504,-1,1),('R',591.6,504,1,1)]: o+=list((pt(c,sn,hn,sg*pn)-(u,v))/w)
    for (c,us,v,sg,w) in [('F',(666.4,695.9,724),772.6,1,1.5),('F',(1233.1,1204.4,1174.9),766.3,-1,1.5),('E',(1353,1317,1281.6),766,-1,2),('R',(435,450,466.5),545,-1,1),('R',(746.8,730.8,715.2),541,1,1)]:
        for u,k in zip(us,(1,0,-1)): o+=list((pt(c,sm,hm,sg*(zm+k*pm))-(u,v))/w)
    o+=list((pt('T',sm,hm,-(zm+pm+.1))-(81,1168))/3)+list((pt('S',sm,hm,-(zm+pm+.1))-(922,639))/4)+list((pt('S',sm,hm,(zm+pm-.1))-(1078,605))/6)
    return np.array(o)
q=least_squares(r,[7,-2.6,.25,20,-2.6,2.5,.27],loss='soft_l1');J=q.jac;sd=np.sqrt(np.diag(np.linalg.inv(J.T@J)))
print('nose s h pitch | main s h z pitch',q.x.round(3),sd.round(3),'cost',q.cost);print(r(q.x).round(1))
print('ground slope deg',np.degrees(np.arctan2(q.x[4]-q.x[1],q.x[3]-q.x[0])))
