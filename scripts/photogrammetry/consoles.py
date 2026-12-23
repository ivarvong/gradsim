import json,numpy as np
from plane import ray
J=json.load(open('joint.json'));Q=np.array(J['Q'])
def ar(n,p): return ray(n,p)@Q.T
# plane spanned by fwd (0,0,1 = console direction) and right, at height h below the camera: normal = down
def on(n,p,h): r=ar(n,p);return r/r[:,1:2]*h
R=dict(name='right-side',inb=[(190,652),(357,686),(525,724),(827,785),(941,810),(1240,877)],outb=[(313,452),(609,514),(695,533),(874,570),(977,593),(1073,608)])
L=dict(name='left-side',inb=[(797,955),(916,940),(1165,898),(1340,858)],outb=[(786,722),(894,709),(995,682),(1158,662),(1258,635)])
for k in (R,L):
    a=on(k['name'],k['inb'],1.);b=on(k['name'],k['outb'],1.)
    print(k['name'],'inboard x/h',a[:,0].round(4),'z/h',a[:,2].round(3));print('  outboard x/h',b[:,0].round(4),'z/h',b[:,2].round(3))
    w=abs(b[:,0].mean()-a[:,0].mean());print('  width/h',w,'-> h for 146.05 mm:',146.05/w)
