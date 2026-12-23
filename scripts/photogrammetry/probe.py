import io,contextlib
with contextlib.redirect_stdout(io.StringIO()):
    from plane2 import *
J=json.load(open('joint.json'));Q=np.array(J['Q'])
N={'f':'forward-view','p':'panel-detail','l':'left-side','r':'right-side'}
def R(n,*p): return (ray(N[n],[p])@Q.T)[0]
def at(n,p,ax,v): r=R(n,*p);return r/r[ax]*v
if __name__=='__main__':
    np.set_printoptions(precision=3,suppress=True)
    un=lambda v:v/np.linalg.norm(v)
    # edges' rayplanes against the aircraft axes
    for lab,n,a,b in [('egt A-B','l',(1276,384),(1532,345)),('egt divider','l',(1412,363),(1475,497)),('sill left','l',(500,8),(1105,28)),('wall seam lower','l',(80,365),(545,470)),('console inner edge','l',(545,995),(1190,888)),('sill R','r',(860,300),(1900,240)),('console R inner','r',(180,690),(1040,860))]:
        m=un(np.cross(R(n,*a),R(n,*b)));print(lab,'normal.dot axes(right,down,ahead)',m)
    print('drum near face at lateral -255');
    for p in [(1372,850),(1400,800),(1450,760),(1520,718),(1600,690),(1680,705),(1725,735),(1740,765)]: print(p,at('l',p,0,-255))
    print('console front inner corner, on LC plane',at('l',(1365,850),1,444.1),at('l',(1340,850),1,444.1))
    print('sill left points at lateral -430'); 
    for p in [(500,8),(1105,25),(1400,85),(1880,120)]: print(p,at('l',p,0,-430))
    print('forward sill');
    for n,p in [('f',(0,620)),('f',(150,590)),('f',(330,555)),('f',(560,512)),('f',(1380,515)),('f',(1560,545)),('f',(1800,600)),('r',(170,0)),('f',(430,520)),('f',(300,510)),('f',(480,420)),('f',(1500,440))]: print(n,p,at(n,p,0,-430 if p[0]<900 and n!='r' else 430))
    print('grip');
    for p in [(1330,470),(1410,620)]: print(at('l',p,1,330))
    print('walls below sill');
    for n,p in [('l',(1090,430)),('l',(550,470)),('l',(560,550)),('l',(1045,545)),('l',(1240,540)),('r',(860,300)),('r',(690,435)),('r',(860,450)),('r',(1075,480)),('l',(1110,28)),('l',(1090,425))]: print(n,p,R(n,*p))
