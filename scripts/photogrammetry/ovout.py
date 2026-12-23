import cv2,json,sys,numpy as np
from paths import PHOTOS,REPO,HERE,OUT
c=json.load(open(HERE+'/camsout.json'));v,png,out=sys.argv[1:4];x0,y0,x1,y1,s=[float(q) for q in sys.argv[4:9]]
a=cv2.imread(PHOTOS+'/976-outside/'+c[v]['file']+'.png');a=cv2.resize(a[int(y0):int(y1),int(x0):int(x1)],None,fx=s,fy=s,interpolation=cv2.INTER_CUBIC);b=cv2.imread(png)
cl=cv2.createCLAHE(3,(4,4));ga=cl.apply(cv2.cvtColor(a,6));gb=cv2.cvtColor(b,6);h,w=min(ga.shape[0],gb.shape[0]),min(ga.shape[1],gb.shape[1]);o=np.dstack([gb[:h,:w],gb[:h,:w],ga[:h,:w]]);cv2.imwrite(out,o)
