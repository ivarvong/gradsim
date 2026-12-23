import sys;sys.argv=['x']
from wire import *
o={}
for c in cams:
    K=camK(m,p,c);R=Ro.from_rotvec(K[3:6]).as_matrix()@BASE[c];pos=K[:3]*10
    A=np.array([[1/.9965,0,0,0],[-.0571/.9965,1,0,-.31],[0,0,1,0]]);E=np.c_[R,-R@pos]@np.r_[A,[[0,0,0,1]]]
    o[c]=dict(E=E.tolist(),f=float(np.exp(K[6])*F0[c][0]),pp=(K[7:9]*100+np.array(SIZE[c])/2).tolist(),size=SIZE[c],file=FILE[c],k1=float(p[m.i['k1'][0]]) if c=='R' else 0)
json.dump(o,open('camsout.json','w'))
