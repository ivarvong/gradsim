# Things that stand off the panels: outlines read in the photographs, set at a depth. The line of sight is measured; the
# depth is inferred, by the rule written beside each. Output: SOLIDS (mm: right, down, ahead of the viewpoint).
import io,contextlib
with contextlib.redirect_stdout(io.StringIO()):
    from plane2 import *
J=json.load(open('joint.json'));Q=np.array(J['Q']);T=J['lean']
N={'f':'forward-view','p':'panel-detail','l':'left-side','r':'right-side'}
def R(n,p): return (ray(N[n],[p])@Q.T)[0]
def nrm(phi,T): return np.array([np.sin(phi)*np.cos(T),np.sin(T),np.cos(phi)*np.cos(T)])
M=lambda proud:(nrm(0,T),J['D']-proud);AX=[np.array(v,float) for v in ((1,0,0),(0,1,0),(0,0,1))]
lat=lambda v:(AX[0],v);down=lambda v:(AX[1],v);ahead=lambda v:(AX[2],v)
through=lambda n,p:(np.array(n)/np.linalg.norm(n),float(np.array(p)@(np.array(n)/np.linalg.norm(n))))
def on(pl,n,*ps): return [[round(float(q),1) for q in (lambda r:r/(r@pl[0])*pl[1])(R(n,p))] for p in ps]
S={}
# The glareshield's wings and the hood over the standby attitude indicator. Rule: 40 mm proud of the panel (their lower
# edges lie over its top); the hood's lip 55 mm nearer than the standby's case.
S['wingL']=on(M(42),'f',(913,180),(600,368),(595,385),(610,396),(630,420),(700,425),(800,407),(820,396),(822,335),(850,325),(852,283),(913,215))
S['wingR']=on(M(42),'f',(1043,180),(1343,385),(1345,398),(1335,408),(1330,428),(1300,436),(1200,425),(1130,402),(1118,383),(1108,335),(1055,330),(1043,215))
S['rimL']=on(M(50),'f',(913,172),(600,363));S['rimR']=on(M(50),'f',(1045,172),(1345,383))
S['lampL']=on(M(75),'f',(693,376),(772,315));S['lampR']=on(M(75),'f',(1168,318),(1247,384))
S['hood']=on(M(100),'f',(905,215),(908,148),(925,137),(1030,137),(1048,150),(1050,215),(1036,215),(1034,172),(920,172),(917,215))
S['bracketL']=on(M(46),'f',(545,398),(586,350),(610,358),(612,372),(572,420),(560,414));S['bracketR']=on(M(46),'f',(1338,372),(1350,366),(1390,410),(1386,428),(1372,430),(1340,392))
# ... and their outer ends nearer: the foot of the windscreen's frame, where they are held, was solved from the outside
# photographs 0.46 m ahead of the viewpoint, 0.30 m out. Each point slides along its line of sight.
for key in ('wingL','wingR','rimL','rimR','lampL','lampR','bracketL','bracketR'):
    S[key]=[[round(q*(1-.16*max(0,abs(p[0]-14.5)-60)/280),1) for q in p] for p in S[key]]
# The stick: upright, 454 mm ahead (its grip then 41 mm through, its ball 112 mm: sizes that fit a hand and a boot).
a=ahead(454);S['stick']=on(a,'f',(965,612),(966,655),(970,690),(978,740),(978,800),(983,825),(982,842),(974,905),(972,940),(970,990),(969,1040))
S['stickHalf']=[round(float(w*np.linalg.norm(np.array(p))/np.linalg.norm(R('f',q))/675.5*1),1) for w,p,q in ()]
def half(px,p): r=R('f',p);r=r/r[2]*454;return round(px/675.5*float((Q.T@r)[2]),1)
S['stickR']=[half(w/2,p) for w,p in ((50,(960,740)),(98,(963,832)),(66,(960,870)),(118,(958,940)),(52,(957,1040)))]
S['grip']=on(a,'f',(896,655),(905,672),(935,690),(948,705),(952,725),(1000,725),(997,700),(1000,660),(1006,640),(1003,628),(985,620),(960,618),(930,632),(905,645))
S['gripBits']=on(ahead(430),'f',(927,657),(966,643),(999,635))
# T handles, pulled straight towards the pilot.
S['drag']=on(M(30),'p',(300,517),(465,503));S['surf']=on(through(np.array([0,.37,.93]),on(through(Q@AX[2],(on(M(0),'f',(960,772))[0])),'f',(893,800))[0]),'f',(860,801),(929,801))
pd=through(Q@AX[2],on(M(0),'f',(960,772))[0]);lift=lambda k:(pd[0],pd[1]-k)
S['surf']=on(lift(30),'f',(860,801),(929,801));S['gear']=on(lift(25),'f',(1024,972),(1089,974))
S['guards']=[on(lift(10),'f',(1056,785),(1070,785),(1071,830),(1057,830)),on(lift(10),'f',(1056,842),(1070,842),(1071,888),(1057,888)),on(lift(10),'f',(1058,898),(1072,898),(1073,944),(1058,944))]
S['column']=on(pd,'f',(893,770),(1032,770),(1032,984),(893,984));S['screen']=on(M(2),'f',(902,642),(1014,642),(1014,752),(902,752))
# Throttle quadrant: a half drum across the console's front end. Its near face, on the vertical plane of the console's inner
# edge (lateral -258), is a circle to 3 mm; the plane is confirmed by the drum's foot meeting the console's corner.
P=np.array(on(lat(-258),'l',(1372,850),(1400,800),(1450,760),(1520,718),(1600,690),(1680,705),(1725,735),(1740,765)))
A_=np.c_[2*P[:,2],2*P[:,1],np.ones(len(P))];c=np.linalg.lstsq(A_,P[:,2]**2+P[:,1]**2,rcond=None)[0];rad=float(np.sqrt(c[2]+c[0]**2+c[1]**2))
S['drum']=[[-258,round(float(c[1]),1),round(float(c[0]),1)],round(rad,1)];fit=np.hypot(P[:,2]-c[0],P[:,1]-c[1])-rad;print('drum',S['drum'],'resid mm',fit.round(1))
S['drumFar']=on(down(float(c[1])-rad),'l',(1530,540));S['slots']=on(down(float(c[1])-rad),'l',(1590,632),(1560,590),(1530,560))
# Throttle grips: two crosswise cylinders. Rule: the grip clears the drum's top by 25 mm; ends then stand level and square.
g=down(float(c[1])-rad-28);S['grips']=on(g,'l',(1330,472),(1357,500),(1410,612))+[[round(40/1031.3*380/2*1.35,1),round(92/1031.3*380/2,1)]]
# The exhaust temperature and inlet box: its outer edge runs fore and aft (0.3 degrees), its dividing line square to it:
# together they give the top's slope, 21 degrees down inboard. Rule for depth: the outer edge at the wall, lateral -470.
A0,B0=on(lat(-470),'l',(1276,384),(1532,345));d=np.array([1,.39,0]);n=np.cross([0,0,1.],d);e=through(n,A0)
S['box']=on(e,'l',(1276,384),(1532,345),(1572,430),(1570,450),(1562,470),(1450,512),(1345,470))
S['boxBits']=on(e,'l',(1376,395),(1405,455),(1480,385),(1510,447));S['boxTips']=on(e,'l',(1346,428),(1426,489));S['boxLine']=on(e,'l',(1412,363),(1475,497))
S['boxText']=on(e,'l',(1431,430),(1540,410),(1525,412))
S['oos']=on(e,'l',(1288,455),(1298,482))
tn=np.array([0,-.62,-.785]);tp=np.array([-258,c[1],c[0]])+tn*96
S['teb']=[on(through(tn,tp),'l',(1322,650),(1405,622),(1432,668),(1350,705)),on(through(tn,tp),'l',(1277,553),(1330,538),(1360,572),(1303,592))]
S['wheels']=on(down(424),'r',(388,680),(456,695))+on(down(424),'r',(545,648),(572,590));S['white']=on(M(0),'p',(1572,524))
# Manual Mach panel, on the wall ahead of the box; same slope and a little more.
m=through(np.array([.9,.42,.05]),B0);S['mach']=on(m,'l',(1548,352),(1574,421),(1662,383),(1710,330),(1770,275),(1770,262),(1660,285));S['machBits']=on(m,'l',(1602,372),(1570,353),(1634,318))
# The two spot lamps on their necks. Rule: base on the panel it is screwed to, body 60 mm clear of the wall.
b=on(m,'l',(1722,312))[0];S['neckL']=[b]+on(lat(-428),'l',(1650,292),(1590,283),(1530,283),(1480,280),(1290,287),(1240,290))
RP=(nrm(J['phi'],T),J['dr']);b=on(RP,'r',(175,248))[0];S['neckR']=[b]+on(lat(405),'r',(235,248),(300,215),(370,192),(455,192),(530,180),(700,178),(735,180))
S['seal']=on(lat(440),'f',(1490,553),(1637,582));S['vent']=on(lat(425),'r',(75,108),(155,165));S['latch']=on(lat(455),'r',(800,325),(905,405))
S['canopyT']=on(lat(-250),'l',(1187,900),(1302,874));S['cable']=on(lat(465),'r',(240,238),(380,258),(560,285),(690,292),(780,312))
# The walls: sill edge and the honeycomb ledge under it, the wall behind the consoles' outer rows; the leg tunnels' corners.
S['sillL']=on(lat(-440),'l',(500,8),(1105,25),(1300,70),(1500,95))+on(lat(-440),'f',(150,590),(330,555))
S['sillR']=on(lat(440),'r',(1900,-60),(1400,-55),(860,-40))+on(lat(440),'f',(1880,632),(1560,560),(1450,540))
S['ledgeL']=on(lat(-480),'l',(80,365),(545,470),(1090,430),(1240,395));S['ledgeR']=on(lat(480),'r',(1900,240),(1400,300),(860,300),(690,292))
S['kneeL']=on(M(0),'f',(683,768),(600,885));S['kneeR']=on(M(0),'f',(1232,768),(1300,850))
PLB=json.load(open('layout.json'))['planes']['B'];S['strip']=on(through(PLB[3],PLB[0]),'f',(355,838),(635,838),(585,903),(520,882),(390,870))
def sillpt(n,p,l): return on(lat(l),n,p)[0]
S['coamL']=[sillpt('f',p,l) for p,l in (((640,428),-285),((560,438),-350),((490,470),-395),((430,520),-428),((330,540),-436))]
S['coamR']=[sillpt('f',p,l) for p,l in (((1290,440),300),((1370,450),365),((1440,480),410),((1500,520),434),((1590,555),440))]
S['selector']=on(down(425),'r',(170,510),(240,562),(150,660),(55,618))
for k,v in S.items(): print(k,v)
# The windscreen's aft frame and the sill, as directions only (unit vectors): the skin they meet is the outside's to say.
u=lambda n,*p:[[round(float(q),4) for q in R(n,x)/np.linalg.norm(R(n,x))] for x in p]
F={'innerL':u('f',(893,0),(800,95),(700,215),(620,330),(545,440)),'outerL':u('f',(785,0),(640,190),(530,345),(480,420),(300,510)),'innerR':u('f',(1062,0),(1150,110),(1250,260),(1330,390)),'outerR':u('f',(1165,0),(1290,190),(1405,360),(1500,440),(1620,500)),'post':u('f',(940,0),(1003,0),(957,135),(995,135)),
'bolts':u('f',(848,12),(836,33),(818,51),(787,95),(752,133),(723,178),(692,217),(677,239),(659,257),(630,297),(607,335),(541,428),(1102,17),(1110,40),(1132,58),(1163,104),(1192,146),(1224,187),(1252,228),(1264,247),(1281,268),(1308,310),(1332,348))}
if __name__=='__main__': json.dump(dict(S=S,F=F),open('solids.json','w'))
