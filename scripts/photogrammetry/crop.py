# crop.py img x0 y0 x1 y1 scale out : crop with pixel ruler
from paths import PHOTOS,REPO,HERE,OUT
import sys,cv2,numpy as np
f,x0,y0,x1,y1,s,o=sys.argv[1:];x0,y0,x1,y1=map(int,(x0,y0,x1,y1));s=float(s)
P=PHOTOS+'/976-cockpit/'
im=cv2.imread(f if '/' in f else P+f+'.png')[y0:y1,x0:x1];im=cv2.resize(im,None,fx=s,fy=s,interpolation=cv2.INTER_CUBIC)
im=np.clip(255*(im/255.)**.75,0,255).astype(np.uint8)
st=50 if s<3 else 20
for X in range((x0//st+1)*st,x1,st):
    u=int((X-x0)*s);cv2.line(im,(u,0),(u,8 if X%100 else 16),(0,255,255),1);cv2.putText(im,str(X),(u+2,20),0,.4,(0,255,255),1)
for Y in range((y0//st+1)*st,y1,st):
    v=int((Y-y0)*s);cv2.line(im,(0,v),(8 if Y%100 else 16,v),(0,255,255),1);cv2.putText(im,str(Y),(2,v-3),0,.4,(0,255,255),1)
cv2.imwrite(o,im)
