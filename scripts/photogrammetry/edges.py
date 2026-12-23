from outp import *
from paths import PHOTOS,REPO,HERE,OUT
import cv2
O=PHOTOS+'/976-outside/'
FN={'B':'high-head-on','D':'side-left-full','E':'balcony-head-on','A':'high-front-left'}
T=.0571;H0=.31
hr=lambda s:np.tan(np.radians(1.2))*np.where(15.95-s>2,15.95-s-1,np.maximum(15.95-s,0)**2/4)
def rayw(c,uv):
    f=np.exp(K[c][6])*F0[c][0];pp=K[c][7:9]*100+np.array(SIZE[c])/2;R=Ro.from_rotvec(K[c][3:6]).as_matrix()@BASE[c]
    d=np.c_[(np.atleast_2d(uv)-pp)/f,np.ones(len(np.atleast_2d(uv)))]@R;return K[c][:3]*10,d
def toM(Q): Q=np.atleast_2d(Q);return np.c_[Q[:,0],Q[:,1]+T*Q[:,0]+H0,Q[:,2]]
def onz(c,uv,z=0.): o,d=rayw(c,uv);t=(z-o[2])/d[:,2];return toM(o+t[:,None]*d)
def onsurf(c,uv,g):   # where the ray meets h=g(s)
    o,d=rayw(c,uv);t=np.full(len(d),1.)
    lo=np.zeros(len(d))+5;hi=np.zeros(len(d))+80
    F=lambda t:(lambda q:q[:,1]-g(q[:,0]))(toM(o+t[:,None]*d))
    for _ in range(50): m=(lo+hi)/2;s=F(m)>0;lo=np.where(s,m,lo);hi=np.where(s,hi,m)
    return toM(o+lo[:,None]*d)
def snap(c,pts,axis,w=9):   # nearest strong edge to a hand-read polyline, along rows (axis 0) or columns (1)
    g=cv2.GaussianBlur(cv2.cvtColor(cv2.imread(O+FN[c]+'.png'),6),(0,0),1.2).astype(float);G=np.abs(np.gradient(g,axis=1 if axis==0 else 0));pts=np.array(pts,float);o=[]
    key=pts[:,1] if axis==0 else pts[:,0];val=pts[:,0] if axis==0 else pts[:,1];i=np.argsort(key)
    for q in np.arange(np.ceil(key.min()),key.max(),6):
        v=np.interp(q,key[i],val[i]);r=np.arange(int(v-w),int(v+w+1));r=r[(r>=0)&(r<(g.shape[1] if axis==0 else g.shape[0]))];col=G[int(q),r] if axis==0 else G[r,int(q)];col=col*np.exp(-((r-v)/w)**2);k=int(np.argmax(col));o.append((r[k],q) if axis==0 else (q,r[k]))
    return np.array(o,float)
if __name__=='__main__':
    np.set_printoptions(precision=3,suppress=True,linewidth=170)
    for n in ('postBase','postTop','paneLow','paneTop','sideLowF','sideLowA','sideTopA','sideTopF','sillMid','spike','crank','wingtip','finLEtop','finTEtop','stubLE'): print(n,toM(X[n])[0])
    print('cowl',toM(cw)[0])
    top=[(80,528),(110,518),(150,508),(200,497),(262,489),(280,475),(300,459),(330,457),(380,460),(420,467),(460,474),(520,483),(600,493),(700,507),(745,513)]
    e=snap('D',[(x*kd,y*kd) for x,y in top],1,6);q=onz('D',e);print('crown s,h (D)');print(q[::4,:2])
    bot=[(85,532),(150,552),(200,563),(260,572),(330,576),(400,579)]
    e=snap('D',[(x*kd,y*kd) for x,y in bot],1,6);q=onz('D',e);print('keel s,h (D)');print(q[::4,:2])
    L=[(696,776),(690,772),(655,748),(640,738),(600,718),(540,672),(500,617),(474,565),(461,510),(465,450),(480,400),(499,358)];Rr=[(712,776),(720,772),(752,748),(765,738),(850,690),(905,640),(940,580),(951,500),(945,450),(930,400),(916,362)]
    for lab,ps in (('R',L),('L',Rr)):
        e=snap('B',[(x*k,y*k) for x,y in ps],0,9);q=onsurf('B',e,hr);print('chine',lab);print(q[::5][:,[0,2]].T)
