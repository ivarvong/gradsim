import json,sys,numpy as np,cv2
from paths import PHOTOS,REPO,HERE,OUT
C=json.load(open(HERE+'/camsout.json'));P=PHOTOS+'/976-outside/'
def ortho(v,g,tol=.06):
    c=C[v];G=json.load(open(fOUT+'/g_{g}.json'));q=np.fromfile(fOUT+'/g_{g}.bin','f4').reshape(G['H'],G['W'],3);W,H=json.load(open(fOUT+'/z{v}.json'));Z=np.fromfile(fOUT+'/z{v}.bin','f4').reshape(H,W)
    E=np.array(c['E']);s=q@E[:,:3].T+E[:,3];u=s[...,0]/s[...,2];w=s[...,1]/s[...,2];k=1+c['k1']*(u*u+w*w);x=(c['f']*u*k+c['pp'][0]).astype('f4');y=(c['f']*w*k+c['pp'][1]).astype('f4')
    im=cv2.imread(P+c['file']+'.png');o=cv2.remap(im,x-.5,y-.5,cv2.INTER_CUBIC);z=cv2.remap(Z,x-.5,y-.5,cv2.INTER_NEAREST,borderValue=0)
    ok=(s[...,2]>.2)&(np.abs(z-s[...,2])<tol+.004*s[...,2])&(x>0)&(y>0)&(x<W-1)&(y<H-1);o[~ok]=0;return o,ok,G
if __name__=='__main__':
    v,g,out=sys.argv[1:4];o,ok,G=ortho(v,g);o=(255*np.clip(o/255.,0,1)**.7).astype('u1');cv2.imwrite(out,o);print(v,g,ok.mean(),G)
