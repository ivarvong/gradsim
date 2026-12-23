from plane import *
L=[(729.7,183),(700.7,219),(681,241),(662,260),(631.7,296.7),(600,393),(563,365.7),(509,365),(757,140.7)]
R=[(1217,193),(1247,232.7),(1260,253),(1276,273),(1302.7,312.3),(1338,405),(1378,376.7),(1421.7,377),(1187.7,150)]
A=ray('forward-view',L);B=ray('forward-view',R);M=np.cross(A,B);M/=np.linalg.norm(M,axis=1)[:,None]
con=np.array([-0.01014939,-0.37293175,0.92780327])
def lat(w,c=1.0):
    u,s,v=np.linalg.svd(np.vstack([M[w],c*con]));l=v[2];return l*np.sign(l[0])
al=np.arange(len(L));l=lat(al);print('lateral',l,'out-of-plane deg',np.degrees(np.arcsin(M@l)).round(2),'console',np.degrees(np.arcsin(con@l)).round(2))
js=np.array([lat(np.delete(al,i)) for i in al]);print('jackknife sigma deg',np.degrees(np.sqrt(((js-l)**2).sum(0)*(len(al)-1)/len(al))))
if __name__=='__main__':
    f=con-l*(con@l);f/=np.linalg.norm(f);dn=np.cross(f,l)
    print('fwd',f,'down',dn,'det',np.linalg.det([l,dn,f]))
    json.dump({'right':l.tolist(),'down':dn.tolist(),'fwd':f.tolist()},open('axes.json','w'))
    Q=np.array([l,dn,f]);print('panel normal in aircraft axes (right,down,fwd)',Q@np.array([np.sin(np.radians(.91)),-np.sin(np.radians(5.63)),.995]))
