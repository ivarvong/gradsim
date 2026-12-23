from plane2 import *
J=json.load(open('joint.json'));Q=np.array(J['Q'])
def R(n,ps): 
    r=ray(n,ps)@Q.T;return r
if __name__=='__main__':
    for lab,n,ps in [('L strut inner',"forward-view",[(893,0),(800,95),(700,215),(620,330),(545,440)]),('L strut outer',"forward-view",[(785,0),(640,190),(530,345),(480,420),(300,510)]),('R strut inner',"forward-view",[(1062,0),(1150,110),(1250,260),(1330,390)]),('R outer',"forward-view",[(1165,0),(1290,190),(1405,360),(1500,440),(1620,500)]),('post',"forward-view",[(940,0),(1003,0),(957,135),(995,135)]),('hood top',"forward-view",[(908,148),(1048,148),(925,137),(1030,137)])]:
        r=R(n,ps);print(lab,[(round(float(np.degrees(np.arctan2(a[0],a[2]))),1),round(float(np.degrees(np.arctan2(-a[1],np.hypot(a[0],a[2])))),1)) for a in r])
