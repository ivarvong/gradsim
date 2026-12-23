import cv2,numpy as np
from scipy.optimize import minimize
K=4;OX,OY=330,170
im=cv2.imread('ortho.png');g=cv2.GaussianBlur(cv2.cvtColor(im,6).astype(np.float32),(0,0),1.6)
g=np.log(g+12)
th=np.linspace(0,2*np.pi,240,endpoint=False)
def samp(x,y): return cv2.remap(g,((x+OX)*K).astype(np.float32),((y+OY)*K).astype(np.float32),1)
def score(p,sign=0):
    cx,cy,a,b=p;h=.45
    i=samp(cx+(a-h)*np.cos(th),cy+(b-h)*np.sin(th));o=samp(cx+(a+h)*np.cos(th),cy+(b+h)*np.sin(th));d=(o-i).ravel()
    return -np.minimum(np.abs(d),.35).mean() if not sign else -np.clip(sign*d,-.1,.35).mean()
def fit(cx,cy,r,sign=0,dr=2.5):
    best=None
    for R in np.arange(r-dr,r+dr,.25):
        for dx in (-1,-.5,0,.5,1):
            for dy in (-1,-.5,0,.5,1):
                s=score((cx+dx,cy+dy,R,R),sign)
                if best is None or s<best[0]: best=(s,(cx+dx,cy+dy,R,R))
    m=minimize(score,best[1],args=(sign,),method='Nelder-Mead',options=dict(xatol=.01,fatol=1e-5,initial_simplex=np.array(best[1])+np.vstack([np.zeros(4),np.eye(4)*.4])))
    return m.x,-m.fun
