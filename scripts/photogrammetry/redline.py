import numpy as np;from ortho import ortho
D={}
for v in 'AEB':
    o,ok,G=ortho(v,'top');f=o.astype(float);red=(f[...,2]-np.maximum(f[...,0],f[...,1]))*ok;D[v]=red
print('   s '+' '.join(f'{v}{sd:>6}      ' for v in 'AEB' for sd in('L','R')))
for s in list(np.arange(13.6,17.2,.25))+list(np.arange(17.5,29.4,1)):
    r=[]
    for v in 'AEB':
        for sd in(-1,1):
            i=int(s*100);c=D[v][:,i-4:i+5].mean(1);z=(np.arange(1700)+.5)*.01-8.5;m=(z*sd>.7)&(z*sd<2.6);w=np.where(m,np.maximum(c-np.median(c[m])-6,0),0);k=w.argmax() if w.max()>5 else None
            if k is None:r.append('      -      ');continue
            q=slice(max(0,k-12),k+13);zz=(w[q]*z[q]).sum()/w[q].sum();r.append(f'{abs(zz):.3f} w{(w[q]>w[k]/2).sum():2d}    ')
    print(f'{s:5.2f} '+' '.join(r))
