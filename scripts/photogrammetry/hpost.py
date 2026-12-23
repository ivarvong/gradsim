from holdcam import *
from paths import PHOTOS,REPO,HERE,OUT
import sys
c=json.load(open('camsout.json'))['H'];E=np.array(c['E']);R_=E[:,:3];o=-np.linalg.inv(R_)@E[:,3]
def pr(q):
    q=R_@np.array(q)+E[:,3];x=q[:2]/q[2];r=x@x;x=x*(1+c['k1']*r+c['k2']*r*r);return x*c['f']+c['pp']
from scipy.optimize import fsolve
def onplane(u,v,z=0,dx=0):   # (s,h) on the plane |z|=z seen at (u,v)
    return fsolve(lambda t:pr([t[0],t[1],z])-(u+dx,v),[4.2,1.2])
if __name__=='__main__':
    cp=lambda X,Y:(930+X/3,440+(Y-900)/3)
    dx=pr([3.61,.900,0])[0]-1318;print('dx',dx,pr([3.61,.9,0]))
    for X,Y in((700,980),(800,977),(850,981),(880,990),(905,1003),(930,1021),(1000,1067),(1100,1132),(1168,1176)):
        print((X,Y),onplane(*cp(X,Y),0,dx).round(3))
    import subprocess
    print('model crown',{s:round(float(top[int(round((s-.1)/.05)),8,1]),3) for s in(3.7,3.9,4.1,4.2,4.3,4.4,4.5,4.6,4.8,5,5.2)})
    # skin points by ray: photo corners of the windows
    g=np.memmap(OUT+'/g_top.bin','f4',mode='r',shape=(1700,3200,3))
    def skin(u,v):
        best=None
        for z in np.arange(.02,.9,.004):
            s,h=onplane(u,v,z,dx);i,j=int((z+8.5)*100),int(s*100);t=g[i,j,1]
            if h<=t+0.0005: continue
            best=(s,z,h)
        # walking outward (towards the camera) the ray leaves the skin at the last z where it is below it
        zz=np.arange(.02,.95,.004);b=[]
        for z in zz:
            s,h=onplane(u,v,z,dx);t=g[int((z+8.5)*100),int(s*100),1];b.append(h-t)
        b=np.array(b);k=np.where((b[:-1]<0)&(b[1:]>=0))[0]
        return [tuple(np.round([onplane(u,v,zz[i],dx)[0],zz[i],onplane(u,v,zz[i],dx)[1]],3)) for i in k]
    W={'pilot upper fore':(880,1038),'pilot upper aft':(613,1040),'pilot lower aft':(555,1130),'pilot lower fore':(786,1163),'rso upper fore':(296,1067),'rso upper aft':(205,1070),'rso lower aft':(149,1130),'rso lower fore':(243,1135),'pane top':(925,1050),'pane low aft':(840,1172),'pane low fore':(1050,1168),
     'canopy front seam':(815,1165),'seam between canopies top':(440,1010),'its foot':(470,1200),'rso canopy aft foot':(60,1163)}
    for k,q in W.items(): print(k,skin(*cp(*q)))
