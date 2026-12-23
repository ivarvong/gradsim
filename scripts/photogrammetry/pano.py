# Self-calibration: are the four cockpit pictures one viewpoint? Fit x' = K R K^-1 x with a focal per picture (square pixels, centre fixed).
from paths import PHOTOS,REPO,HERE,OUT
import cv2,numpy as np,itertools,json
from scipy.optimize import least_squares
from scipy.spatial.transform import Rotation as Ro
P=PHOTOS+'/976-cockpit/';N=['forward-view','panel-detail','left-side','right-side']
im=[cv2.imread(P+n+'.png',0) for n in N]
s=cv2.SIFT_create(12000,contrastThreshold=0.02);kd=[s.detectAndCompute(i,None) for i in im]
M={}
for a,b in itertools.combinations(range(4),2):
    m=cv2.BFMatcher().knnMatch(kd[a][1],kd[b][1],k=2);g=[x for x,y in m if x.distance<.72*y.distance]
    if len(g)<12: print(N[a],N[b],'matches',len(g)); continue
    A=np.float64([kd[a][0][x.queryIdx].pt for x in g]);B=np.float64([kd[b][0][x.trainIdx].pt for x in g])
    H,mk=cv2.findHomography(A,B,cv2.RANSAC,2.5);mk=mk.ravel()>0
    e=np.linalg.norm(cv2.perspectiveTransform(A[None],H)[0]-B,axis=1)
    print(N[a],N[b],'ratio',len(g),'homography inliers',mk.sum(),'median err %.2f'%np.median(e[mk]),'x range',A[mk].min(0).round(),A[mk].max(0).round())
    if mk.sum()>20: M[a,b]=(A[mk],B[mk])
C=np.array([960,540.])
def res(p,full=False):
    f=np.exp(p[:4]);R=[np.eye(3)]+[Ro.from_rotvec(p[4+3*i:7+3*i]).as_matrix() for i in range(3)];o=[];d={}
    for (a,b),(A,B) in M.items():
        for (i,j,X,Y) in ((a,b,A,B),(b,a,B,A)):
            v=np.c_[(X-C)/f[i],np.ones(len(X))]@R[i]@R[j].T
            e=v[:,:2]/v[:,2:]*f[j]+C-Y;o.append(e.ravel());d[i,j]=np.linalg.norm(e,axis=1)
    return d if full else np.concatenate(o)
best=None
for f0 in (600,900):
  for f1 in (1200,1800):
    x=np.r_[np.log([f0,f1,900,900]),np.zeros(3),0,-1.2,0,0,1.2,0]
    for sg in (1,-1):
        y=x.copy();y[8]*=sg;y[11]*=sg
        r=least_squares(res,y,loss='soft_l1',f_scale=1.0,max_nfev=300)
        if best is None or r.cost<best.cost: best=r
p=best.x;print('focal px',dict(zip(N,np.exp(p[:4]).round(2))));J=best.jac;cov=np.linalg.pinv(J.T@J);print('sigma ln f',np.sqrt(np.diag(cov))[:4])
for k,e in res(p,True).items(): print(N[k[0]],'->',N[k[1]],'n',len(e),'median %.2f px  95%% %.2f px'%(np.median(e),np.percentile(e,95)))
for i in range(3): print(N[i+1],'angle deg',np.degrees(np.linalg.norm(p[4+3*i:7+3*i])).round(3))
json.dump({'names':N,'f':np.exp(p[:4]).tolist(),'R':[np.eye(3).tolist()]+[Ro.from_rotvec(p[4+3*i:7+3*i]).as_matrix().tolist() for i in range(3)]},open('pano.json','w'))
