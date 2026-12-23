import cv2,numpy as np,sys
from paths import PHOTOS,REPO,HERE,OUT
P=PHOTOS+'/976-cockpit/'
v,x0,y0,x1,y1,k=sys.argv[1],*map(float,sys.argv[2:7]);x0,y0,x1,y1=map(int,(x0,y0,x1,y1));src=sys.argv[7] if len(sys.argv)>7 else OUT+'/r_'+v+'.png'
c=lambda i:cv2.resize(i[y0:y1,x0:x1],None,fx=k,fy=k,interpolation=cv2.INTER_CUBIC)
cv2.imwrite(OUT+'/cmp.png',np.hstack([c(cv2.imread(P+v+'.png')),c(cv2.imread(src))]))
