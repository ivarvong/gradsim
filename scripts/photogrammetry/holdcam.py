# holdcam.py: the same camera again, now with the outlines of the chine, the crown and the keel, whose shapes other photographs gave.
from paths import PHOTOS,REPO,HERE,OUT
import cv2,sys
from holdout import *
CR=np.array(json.load(open(OUT+'/crown.json')));top=CR[...,:3];bot=CR[...,[0,3,2]]
m=np.load(OUT+'/edge.npy');ss=np.r_[np.arange(.3,2.4,.1),m[:,0]]
CH=np.array(json.load(open(OUT+'/ch.json')));RI=np.array(json.load(open(OUT+'/ri.json')));ss=np.arange(.6,15,.1)
ED=np.c_[ss,.0201*(15.45-ss)+np.interp(ss,RI[:,0],RI[:,1]),np.interp(ss,CH[:,0],CH[:,1])]
im=cv2.GaussianBlur(cv2.imread(PHOTOS+'/976-outside/right-front-low.BY-SA.png',0).astype('f4'),(0,0),1)
def curve(p,k):
    if k=='chine': q=proj(p,ED)
    else:
        G=top if k=='crown' else bot;n=G.shape[0];q=proj(p,G.reshape(-1,3)).reshape(n,-1,2);i=(q[...,1].argmin(1) if k=='crown' else q[...,1].argmax(1));q=q[np.arange(n),i]
    o=np.argsort(q[:,0]);return q[o]
XS={'chine':np.arange(480,1860,30),'crown':np.r_[np.arange(640,1150,30),np.arange(1350,1840,30)],'keel':np.arange(1180,1800,30)}
def pick(p,k,W):
    q=curve(p,k);r=[]
    for x in XS[k]:
        y=np.interp(x,q[:,0],q[:,1]);a=int(round(y))-W;c=im[a:a+2*W+1,x-2:x+3].mean(1);g=np.gradient(c)
        g=-g if k=='chine' else g if k=='crown' else abs(g)
        if k=='keel': g=np.gradient(c)
        j=g.argmax()
        if 0<j<2*W and g[j]>4: r.append((x,a+j+(g[j-1]-g[j+1])/(2*(g[j-1]-2*g[j]+g[j+1])+1e-9)))
    return np.array(r)
if __name__=='__main__':
    for W in(14,9,6,6):
        D={k:pick(p,k,W) for k in XS}
        f=lambda q:np.r_[res(q),*[(np.interp(D[k][:,0],curve(q,k)[:,0],curve(q,k)[:,1])-D[k][:,1])/2 for k in D]]
        r=least_squares(f,p,loss='soft_l1',x_scale=[1,1,1]+[.1]*8);p=r.x
        print(W,r.cost.round(1),{k:(len(D[k]),*np.round(np.percentile(abs(np.interp(D[k][:,0],curve(p,k)[:,0],curve(p,k)[:,1])-D[k][:,1]),[50,90]),1)) for k in D},p[:3].round(2),round(np.exp(p[6])*1300),p[7:].round(3))
    for q,u,v,g in O:print(q.round(2),(u,v),(proj(p,q)[0]-(u,v)).round(1))
    R=Ro.from_rotvec(p[3:6]).as_matrix()@B
    cs=json.load(open('camsout.json'));cs['H']={'file':'right-front-low.BY-SA','E':np.c_[R,-R@p[:3]].tolist(),'f':float(np.exp(p[6])*1300),'pp':[960+100*p[8],640+100*p[9]],'k2':float(p[10]),'size':[1920,1280],'k1':float(p[7])};json.dump(cs,open('camsout.json','w'))
