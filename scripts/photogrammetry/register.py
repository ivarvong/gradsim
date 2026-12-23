# How far the model's drawing lies from each photograph: every instrument, and every other well-marked patch, is slid over the
from paths import PHOTOS,REPO,HERE,OUT
# photograph (normalised correlation of smoothed gradients) until it fits; the slide is the error. px in the photograph, mm at the part.
import cv2,json,numpy as np,sys
from plane import proj
M=json.load(open('model.json'));Q=np.array(json.load(open('joint.json'))['Q']);P=PHOTOS+'/976-cockpit/'
from plane import J,IX
V=['forward-view','panel-detail','left-side','right-side']
def world(pl,x,y): o,a,b,n=[np.array(q) for q in M['PLANES'][pl]];return o+a*x+b*y
def cam(v,X): return np.array(J['R'][IX[v]])@(Q.T@X)
def grad(g,k=1.):   # the painted marks: what is brighter than its surroundings
    g=g.astype(np.float32);b=cv2.GaussianBlur(g,(0,0),6*k);return cv2.GaussianBlur(np.clip((g-b)/(b*.6+14),0,1.5),(0,0),1.0*k)
def peak(c):
    _,m,_,(x,y)=cv2.minMaxLoc(c)
    if not(0<x<c.shape[1]-1 and 0<y<c.shape[0]-1): return m,None
    f=lambda a,b,d:(a-d)/(2*(a-2*b+d));return m,(x+f(c[y,x-1],c[y,x],c[y,x+1]),y+f(c[y-1,x],c[y,x],c[y+1,x]))
def slide(A,B,x,y,r,s):
    x,y,r=int(round(x)),int(round(y)),int(r)
    if x-r-s<0 or y-r-s<0 or x+r+s>=1920 or y+r+s>=1080: return None
    t=B[y-r:y+r+1,x-r:x+r+1]
    if t.std()<.03: return None
    m,p=peak(cv2.matchTemplate(A[y-r-s:y+r+s+1,x-r-s:x+r+s+1],t,cv2.TM_CCOEFF_NORMED))
    return None if p is None else (m,p[0]-s,p[1]-s)
def main(prefix=OUT+'/r_',quiet=False):
    from items import G as IT
    home={g[0]:({'oz':'panel-detail'}.get(g[2]) or __import__('items').CROPS[g[2]][0]) for g in IT}
    rows=[];gen=[]
    for v in V:
        A=grad(cv2.imread(P+v+'.png',0),J['f'][IX[v]]/675);B=grad(cv2.imread(prefix+v+'.png',0),J['f'][IX[v]]/675);f=J['f'][IX[v]]
        for g in M['GAUGES']:
            id,pl,x,y,d=g[0],g[1],g[2],g[3],g[4];c=cam(v,world(pl,x,y))
            if c[2]<50: continue
            u=proj(v,(Q.T@world(pl,x,y)))[0];r=f*d/2/c[2];s=slide(A,B,*u,max(10,1.1*r),max(8,int(.3*r)))
            if s and s[0]>.35: rows.append((id,v,home[id]==v,s[0],s[1],s[2],np.linalg.norm(c)/f))
        for yy in range(50,1031,40):
            for xx in range(50,1871,40):
                s=slide(A,B,xx,yy,32,14)
                if s and s[0]>.5: gen.append((v,xx,yy,*s))
    return rows,gen
if __name__=='__main__':
    rows,gen=main();E=lambda r:np.hypot(r[4],r[5])
    for lab,sel in (('photo it was measured in',lambda r:r[2]),('held-out photos',lambda r:not r[2])):
        q=[r for r in rows if sel(r)];px=np.array([E(r) for r in q]);mm=np.array([E(r)*r[6] for r in q]);print(lab,len(q),'median %.2f px %.2f mm; 90%% %.2f px %.2f mm; worst %.2f mm'%(np.median(px),np.median(mm),*[np.percentile(z,90) for z in (px,mm)],mm.max()),q[int(np.argmax(mm))][0:2])
    for id in dict.fromkeys(r[0] for r in rows): print(id,' '.join('%s%s %.1f,%.1f(%.2f)'%(r[1][:1],'*' if r[2] else '',r[4]*r[6],r[5]*r[6],r[3]) for r in rows if r[0]==id))
    for v in V: q=np.array([g[3:] for g in gen if g[0]==v]);e=np.hypot(q[:,1],q[:,2]);print(v,'patches',len(q),'median %.2f px, 75%% %.2f, 90%% %.2f'%tuple(np.percentile(e,(50,75,90))))
    json.dump({r[0]+'|'+r[1]:[round(float(x),3) for x in (r[4]*r[6],r[5]*r[6],r[3])] for r in rows},open(sys.argv[1] if len(sys.argv)>1 else 'reg.json','w'))
