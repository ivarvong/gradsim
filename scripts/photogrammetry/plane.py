import json,numpy as np
from scipy.optimize import least_squares
J=json.load(open('pano.json'));IX={n:i for i,n in enumerate(J['names'])};C=np.array([960,540.])
def ray(n,p):  # direction in the frame of forward-view: x right, y down, z ahead
    p=np.atleast_2d(np.asarray(p,float));i=IX[n];v=np.c_[(p-C)/J['f'][i],np.ones(len(p))]@np.array(J['R'][i]);return v/np.linalg.norm(v,axis=1)[:,None]
def proj(n,X):
    i=IX[n];q=np.atleast_2d(X)@np.array(J['R'][i]).T;return q[:,:2]/q[:,2:]*J['f'][i]+C
IN=25.4
sq=2.475*IN;s2=1.8562*IN
G={'alt':([(1115.4,363.4),(1257.6,365),(1254.6,507)],[(0,1,sq),(1,2,sq),(0,2,3.5*IN)]),
 'ivsi':([(1109,576),(1249,579),(1109.6,711),(1245,715.6)],[(0,1,sq),(2,3,sq),(0,2,sq),(1,3,sq),(0,3,3.5*IN),(1,2,3.5*IN)]),
 'clock':([(1113,213.4),(1216.6,323)],[(0,1,2.625*IN)]),
 'accel':([(664.7,757.1),(772.9,756.9),(774,859.7)],[(0,1,s2),(1,2,s2),(0,2,2.625*IN)])}
def P3(n,p,pl):
    r=ray(n,p);return r/(r@pl)[:,None]     # pl=n/d : plane pl.X=1
def res(pl,ks=None):
    o=[]
    for k,(p,c) in G.items():
        if ks and k not in ks: continue
        X=P3('panel-detail',p,pl);o+=[np.linalg.norm(X[a]-X[b])-L for a,b,L in c]
    return np.array(o)
if __name__=='__main__':
    r=least_squares(res,[0,0,1/624]);pl=r.x;d=1/np.linalg.norm(pl);n=pl*d
    print('distance mm',d,'normal',n,'pitch deg',np.degrees(np.arcsin(-n[1])),'yaw deg',np.degrees(np.arctan2(n[0],n[2])))
    cov=np.linalg.inv(r.jac.T@r.jac)*2*r.cost/(len(r.fun)-3);print('sigma d',np.sqrt(pl@cov@pl)*d*d)
    print('residual mm rms',np.sqrt((r.fun**2).mean()),r.fun.round(2))
    for h in G:
        q=least_squares(lambda x:res(x,[k for k in G if k!=h]),pl).x;print('left out',h,'error mm',res(q,[h]).round(2))
    T={'ADI screws':[(805.6,234.1),(1069.4,237.9),(806.5,513),(1069.1,515)],'HSI screws':[(810,565.6),(1065.3,566.8),(807.6,778),None],'ASI screws':[(596.4,344),(773.2,346),(599.4,519),(775,519)],'TDI screws':[(612.6,565),(778.6,565),(614,727.4),(780,728)]}
    for k,p in T.items():
        q=[x for x in p if x];X=P3('panel-detail',q,pl);w=[np.linalg.norm(X[0]-X[1])/IN,np.linalg.norm(X[0]-X[2])/IN]
        if len(q)>3: w+=[np.linalg.norm(X[2]-X[3])/IN,np.linalg.norm(X[1]-X[3])/IN]
        print(k,'pitch in (top, left, bottom, right)',np.round(w,3))
    json.dump({'pl':pl.tolist()},open('panel.json','w'))
