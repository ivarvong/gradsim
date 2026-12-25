# What each pixel of a view looks at, by ray casting the lidar grid: class (0 sky,1 ground,2 water,3 roof,4 tree,5 unmeasured land,6 wall), distance m, height above ground m
import numpy as np,json,math,sys,numba as nb
from pyproj import Transformer
X0,Y0=583351.,4507366.; HALF=18000; C=2.0; N=int(2*HALF/C); ox,oy=int((X0-HALF)//C),int((Y0-HALF)//C); RE=6371000/(1-.13)
LV=[1,8,64]
def load():
    z=np.load('/home/user/work/data/grid2.npz'); H,K,G=z['H'],z['K'],z['G']; M=[H]
    for k in LV[1:]:
        n=N//k; M.append(H[:n*k,:n*k].reshape(n,k,n,k).max(3).max(1))
    return H,K,G,M
@nb.njit(parallel=True,fastmath=True)
def cast(H,K,G,M1,M2,ex,ey,ez,D,maxd):
    n=D.shape[0]; cls=np.zeros(n,np.uint8); dist=np.zeros(n,np.float32); hag=np.zeros(n,np.float32); ix=np.zeros((n,2),np.int32)
    for q in nb.prange(n):
        dx,dy,dz=D[q,0],D[q,1],D[q,2]; h=math.hypot(dx,dy)
        if h<1e-6: continue
        ux,uy,s=dx/h,dy/h,dz/h; t=1.0; prev=ez
        while t<maxd:
            z=ez+s*t+t*t/(2*RE)      # height above the sea along the ray, the Earth falling away
            if z>560 and s>=-1e-4: break
            x=(ex+ux*t)/C; y=(ey+uy*t)/C; i=math.floor(y); j=math.floor(x)
            if i<0 or j<0 or i>=H.shape[0] or j>=H.shape[1]:
                if z<=0: cls[q]=5; dist[q]=t; 
                if z<=0: break
                t+=200; continue
            # empty blocks are stepped over
            i2,j2=i>>6,j>>6
            if i2<M2.shape[0] and j2<M2.shape[1]:
                fx=((j2+1)*64-x if ux>0 else x-j2*64)/max(abs(ux),1e-9); fy=((i2+1)*64-y if uy>0 else y-i2*64)/max(abs(uy),1e-9); st=(min(fx,fy)+.01)*C
                ze=ez+s*(t+st)+(t+st)**2/(2*RE)
                if min(z,ze)>M2[i2,j2]*.1+.2: t+=st; prev=ze; continue
            i1,j1=i>>3,j>>3
            fx=((j1+1)*8-x if ux>0 else x-j1*8)/max(abs(ux),1e-9); fy=((i1+1)*8-y if uy>0 else y-i1*8)/max(abs(uy),1e-9); st=(min(fx,fy)+.01)*C
            ze=ez+s*(t+st)+(t+st)**2/(2*RE)
            if min(z,ze)>M1[i1,j1]*.1+.2: t+=st; prev=ze; continue
            if t>5000:                      # far off a block of 16 m is less than two pixels: it is the city there
                k=K[i,j]; g=G[i,j]*.1 if G[i,j]>-32000 else 0.0; tp=H[i,j]*.1
                if min(z,ze)<=tp+(M1[i1,j1]*.1-tp)*.5:
                    cls[q]=k if (k!=3 or z>tp-1) else 6; dist[q]=t; hag[q]=z-g; ix[q,0]=i; ix[q,1]=j; break
                t+=st*.5+4; continue
            top=H[i,j]*.1
            fx=((j+1)-x if ux>0 else x-j)/max(abs(ux),1e-9); fy=((i+1)-y if uy>0 else y-i)/max(abs(uy),1e-9); st=(min(fx,fy)+.001)*C
            ze=ez+s*(t+st)+(t+st)**2/(2*RE)
            if min(z,ze)<=top:
                k=K[i,j]; g=G[i,j]*.1 if G[i,j]>-32000 else 0.0
                if z<=top-1.0 and k==3: cls[q]=6; hag[q]=z-g
                else: cls[q]=k; hag[q]=top-g
                dist[q]=t; ix[q,0]=i; ix[q,1]=j; break
            t+=st; prev=ze
    return cls,dist,hag,ix
_g=None
def view(v,step=2):
    """v: dict lat lon h(ellipsoid) bearing el roll fov width height"""
    global _g
    if _g is None: _g=load()
    H,K,G,M=_g; A=math.pi/180; W,Hh=v['width'],v['height']; f=Hh/2/math.tan(v['fov']/2*A)
    T=Transformer.from_crs(4326,26918,always_xy=True); e,n=T.transform(v['lon'],v['lat']); e2,n2=T.transform(v['lon'],v['lat']+.001); conv=math.atan2(e2-e,n2-n)   # grid bearing of true north
    X,Y=np.meshgrid(np.arange(0,W,step)+.5-W/2,np.arange(0,Hh,step)+.5-Hh/2); r=v.get('roll',0)*A; X,Y=X*math.cos(r)+Y*math.sin(r),-X*math.sin(r)+Y*math.cos(r)
    p=v['el']*A; b=v['bearing']*A+conv; a=f*math.cos(p)+Y*math.sin(p); u=f*math.sin(p)-Y*math.cos(p)
    D=np.stack([X*math.cos(b)+a*math.sin(b),-X*math.sin(b)+a*math.cos(b),u],-1).reshape(-1,3); D/=np.linalg.norm(D,axis=1,keepdims=True)
    ci,cj=int(n/C)-oy,int(e/C)-ox; R=26 if v['h']>200 else 20; w=None
    tall=v['h']>200; about=H[max(ci-16,0):ci+17,max(cj-16,0):cj+17] if tall else H[ci:ci+1,cj:cj+1]
    if 0<=ci<N and 0<=cj<N and about.max()*.1>v['h']+32.8-2:   # an eye inside a building, or on its deck, looks out of it
        s_=(slice(ci-R,ci+R),slice(cj-R,cj+R)); w=H[s_].copy(); yy,xx=np.mgrid[-R:R,-R:R]; H[s_]=np.where(np.hypot(yy,xx)<R,np.minimum(np.minimum(w,G[s_]),np.int16((v['h']+32.8-1.5)*10)),w)
    c,d,h,ix=cast(H,K,G,M[1],M[2],e-ox*C,n-oy*C,v['h']+32.8,D.astype(np.float64),45000.)
    if w is not None: H[s_]=w
    s=X.shape; up=lambda a:np.repeat(np.repeat(a,step,0),step,1)[:Hh,:W]; return dict(cls=up(c.reshape(s)),dist=up(d.reshape(s)),hag=up(h.reshape(s)))
if __name__=='__main__':
    from PIL import Image; import time
    V={v['id']:v for v in json.load(open('data/views.json'))}
    for k in sys.argv[1:]:
        v=dict(V[k]); inside=0
        t=time.time(); 
        # an eye inside a building starts outside it
        m=view(v); print(k,time.time()-t,np.bincount(m['cls'].ravel(),minlength=7)/m['cls'].size)
        P=np.array([[90,140,220],[90,90,90],[20,60,160],[230,200,150],[40,140,50],[150,130,110],[170,80,60]],np.uint8)[m['cls']]; P=(P*(.35+.65*np.exp(-m['dist']/5000))[...,None]).astype(np.uint8)
        im=Image.fromarray(P); ph=Image.open(f'ref/photos/{k}.png').convert('RGB').resize(im.size,3); o=Image.new('RGB',(im.width*2,im.height)); o.paste(ph,(0,0)); o.paste(im,(im.width,0)); o.save(f'truth-{k}.png')
