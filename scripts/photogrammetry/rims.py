from register import *
from paths import PHOTOS,REPO,HERE,OUT
def go(v,part,G):
    ph=cv2.imread(P+v+'.png',0);rd=cv2.imread(OUT+'/r_'+v+'.png',0);f=J['f'][IX[v]];k=f/675
    if part=='rim':
        h=lambda g:(lambda b:(cv2.Sobel(b,5,1,0),cv2.Sobel(b,5,0,1)))(cv2.GaussianBlur(cv2.createCLAHE(3,(12,12)).apply(g),(0,0),1.3*k).astype(np.float32))
        A=np.minimum(np.hypot(*h(ph)),60);B=np.minimum(np.hypot(*h(rd)),60)
    else: A,B=grad(ph,k),grad(rd,k)
    o={}
    for g in G:
        id,pl,x,y,d=g[:5]
        if pl not in 'MSRL' or id in('tdi','aoa'): continue
        c=cam(v,world(pl,x,y));u=proj(v,(Q.T@world(pl,x,y)))[0];r=f*d/2/c[2];R=int(1.16*r);s=int(.2*r)+3;X,Y=[int(round(q)) for q in u]
        if min(X,Y)<R+s or X+R+s>=1920 or Y+R+s>=1080: continue
        yy,xx=np.mgrid[-R:R+1,-R:R+1];q=np.hypot(xx,yy)/r;m=((q>.88)&(q<1.14) if part=='rim' else q<.88).astype(np.float32)
        t=B[Y-R:Y+R+1,X-R:X+R+1];a=A[Y-R-s:Y+R+s+1,X-R-s:X+R+s+1]
        w,p=peak(cv2.matchTemplate(a,t,cv2.TM_CCOEFF_NORMED,mask=m))
        if p: o[id]=(w,(p[0]-s)*np.linalg.norm(c)/f,(p[1]-s)*np.linalg.norm(c)/f)
    return o
if __name__=='__main__':
    G=M['GAUGES'];r={(v,p):go(v,p,G) for v in ('forward-view','panel-detail') for p in ('rim','face')}
    for g in G:
        id=g[0];print('%-9s'%id,' | '.join('%s %s'%(k[1],'%5.1f %5.1f (%.2f)'%(z[id][1],z[id][2],z[id][0]) if id in z else '-'*17) for k,z in r.items()))
