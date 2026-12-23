import cv2,sys,numpy as np
from paths import PHOTOS,REPO,HERE,OUT
P=PHOTOS+'/976-cockpit/'
for v in ('forward-view','panel-detail','left-side','right-side'):
    a=cv2.imread(P+v+'.png')[:,:,:3].astype(float);b=cv2.imread(OUT+'/r_%s.png'%v)[:,:,:3].astype(float)
    ga=cv2.cvtColor(a.astype(np.uint8),6);gb=cv2.cvtColor(b.astype(np.uint8),6)
    cl=cv2.createCLAHE(3,(8,8));o=np.zeros_like(a).astype(np.uint8);o[...,2]=cl.apply(ga);o[...,1]=cl.apply(gb);o[...,0]=cl.apply(gb)
    cv2.imwrite(OUT+'/o_%s.png'%v,o)
