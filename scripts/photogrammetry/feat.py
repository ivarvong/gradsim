from edges import *
np.set_printoptions(precision=3,suppress=True,linewidth=170)
cs=np.array([3.4,3.75,4.14,4.5,4.9,5.3,5.7,6.1,6.6,7,7.5,7.9,8.4,8.9,9.4,9.9,10.4,11,11.5,12.1,12.7,13.3,14,14.6,15.3,16,16.7,18,20]);ch=np.array([.869,.991,1.185,1.33,1.394,1.403,1.403,1.403,1.392,1.37,1.347,1.323,1.288,1.275,1.261,1.235,1.233,1.218,1.19,1.187,1.171,1.141,1.124,1.119,1.087,1.068,1.035,1.0,.93])
crown=lambda s:np.interp(s,cs,ch)
def fz(z): return np.sqrt(.25**2+(1.35*z)**2)-.25
def onbody(c,uv):
    o,d=rayw(c,uv);out=[]
    for dd in d:
        t=np.linspace(4,70,20001);q=toM(o+t[:,None]*dd);F=q[:,1]-(crown(q[:,0])-fz(q[:,2]));k=np.argmax((F[:-1]>0)&(F[1:]<=0));out.append(q[k])
    return np.array(out)
if __name__=='__main__':
    print('E centre seams',onbody('E',[(960,535),(965,500),(965,517),(960,560),(955,600)]))
    print('E receptacle corners',onbody('E',[(934,503),(931,519),(1002,504),(1000,519)]))
    D=lambda *p:[(x,y) for x,y in p]
    print('D side window',onbody('D',D((389,599),(445,598),(454,616),(410,624))));print('D rso window',onbody('D',D((509,601),(529,601),(542,613),(522,618))))
    print('E side win R',onbody('E',[(898.7,669),(884.5,643),(914.5,605),(932.5,616)]),'L',onbody('E',[(1005,669),(1021,641),(991.5,604),(963.5,619)]))
    print('spot',onbody('D',[(515,677)]))
