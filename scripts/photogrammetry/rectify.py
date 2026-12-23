# rectify.py: main panel plane (d mm along the common normal) -> orthophoto, 3 px/mm; axes: x along the horizontal of the panel, y down it
import sys,cv2;from plane import *
def frame(n,d,roll=0.0):
    n=n/np.linalg.norm(n);x=np.cross([0,1,0],n);x/=np.linalg.norm(x);y=np.cross(n,x);c,s=np.cos(roll),np.sin(roll);return n*d,c*x+s*y,-s*x+c*y,n
def ortho(img,name,o,x,y,x0,x1,y0,y1,k):
    u,v=np.meshgrid(np.arange(x0,x1,1/k),np.arange(y0,y1,1/k));X=o+u[...,None]*x+v[...,None]*y
    q=proj(name,X.reshape(-1,3)).reshape(u.shape+(2,)).astype(np.float32);return cv2.remap(img,q[...,0],q[...,1],cv2.INTER_LANCZOS4)
