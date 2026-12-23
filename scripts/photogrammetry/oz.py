# oz.py x0 y0 w h pxmm out [img] : zoom on the panel plane with a mm grid
from paths import PHOTOS,REPO,HERE,OUT
from rectify import *
import sys
x0,y0,w,h,k=map(float,sys.argv[1:6]);out=sys.argv[6];nm=sys.argv[7] if len(sys.argv)>7 else 'panel-detail'
im=cv2.imread(PHOTOS+'/976-cockpit/'+nm+'.png')
o,x,y,n=frame(np.array([0,-.1264,.992]),625)
a=ortho(im,nm,o,x,y,x0,x0+w,y0,y0+h,k);a=np.clip(255*(a/255.)**.65,0,255).astype(np.uint8)
g=a.copy()
for X in np.arange(np.ceil(x0/10)*10,x0+w,10): cv2.line(g,(int((X-x0)*k),0),(int((X-x0)*k),a.shape[0]),(255,255,0),1);cv2.putText(g,'%d'%X,(int((X-x0)*k)+3,12),0,.45,(0,255,255),1)
for Y in np.arange(np.ceil(y0/10)*10,y0+h,10): cv2.line(g,(0,int((Y-y0)*k)),(a.shape[1],int((Y-y0)*k)),(255,255,0),1);cv2.putText(g,'%d'%Y,(3,int((Y-y0)*k)-3),0,.45,(0,255,255),1)
a=cv2.addWeighted(a,.62,g,.38,0)
for X in np.arange(np.ceil(x0/2)*2,x0+w,2): cv2.line(a,(int((X-x0)*k),0),(int((X-x0)*k),6),(0,255,255),1)
for Y in np.arange(np.ceil(y0/2)*2,y0+h,2): cv2.line(a,(0,int((Y-y0)*k)),(6,int((Y-y0)*k)),(0,255,255),1)
cv2.imwrite(out,a)
