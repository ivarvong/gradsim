# The same slide for what is not a dial: words, breakers, on every plane, in every photograph that shows them.
from paths import PHOTOS,REPO,HERE,OUT
from register import *
def run():
    out={}
    for v in V:
        k=J['f'][IX[v]]/675;f=J['f'][IX[v]];A=grad(cv2.imread(P+v+'.png',0),k);B=grad(cv2.imread(OUT+'/r_'+v+'.png',0),k)
        for kind,items in (('words',[(t[0],t[1],t[2]) for t in M['TEXTS']]),('breakers',M['BREAKERS']),('switches',[t[:3] for t in M['TOGGLES']])):
            for pl,x,y in items:
                X=world(pl,x,y);c=cam(v,X)
                if c[2]<80: continue
                u=proj(v,(Q.T@X))[0];s=slide(A,B,*u,22,9)
                if s and s[0]>.55: out.setdefault((kind,pl,v),[]).append((np.hypot(s[1],s[2]),np.hypot(s[1],s[2])*np.linalg.norm(c)/f,s[1],s[2]))
    return out
if __name__=='__main__':
    o=run();NAME=dict(M='centre panel',S='top cases',L='left panel',R='right panel',LC='left console',RC='right console',P='pedestal',B='lower left strip',X='inlet box',Q='fuel selector')
    for (kind,pl,v),q in sorted(o.items()):
        q=np.array(q)
        if len(q)>=4: print('%-9s %-16s %-13s n %3d  median %.1f px %.1f mm   drift %.1f %.1f px'%(kind,NAME[pl],v,len(q),np.median(q[:,0]),np.median(q[:,1]),np.median(q[:,2]),np.median(q[:,3])))
