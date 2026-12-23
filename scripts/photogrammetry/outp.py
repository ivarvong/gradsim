from out import *
p=np.load('out.npy');X,cw,tilt,K=unpack(p)
if __name__=='__main__':
    for lab,q in [('tailcone',(31.8,-2.6,0)),('tailcone hi',(31.8,-2,0)),('Ltip LE',(24.3,-2.1,-8.47)),('Ltip TE',(25.4,-2.2,-8.47)),('Rtip',(25.4,-2.2,8.47)),('noz L',(31,-2.5,-4.3)),('noz L',(31,-1.7,-4.3)),('in elevon L',(29,-2.5,-3.3))]: print(lab,proj(K,'D',q).round()[0]/kd)
