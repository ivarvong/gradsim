"""Every runway of the lower 48 states, for the page to draw and to fly to (web/files.js COUNTRY).

  python3 -I bake/country_airports.py fetch   <all.json>
  python3 -I bake/country_airports.py publish <all.json> <out file> --cells cells.json --tiles <bake/country.py work dir>

Source: the USGS National Transportation Dataset, whose airport layers are the FAA's runway polygons (public domain). A
runway is taken as the middle line and the size of its rectangle; its ends came out within 2 m of NASR's for all 14
runways this repository has NASR for. The dataset says nothing of paint, lights, surface or displaced thresholds:
`marking` is assumed (BSC, numbers and a centreline) and says so, no lights are listed, and heights are 3DEP's. NASR
(bake/bake.py) has all of these: run that where nfdc.faa.gov can be reached, and put its records in place of these.
"""
import argparse, io, json, math, os, re, struct, sys, urllib.request, zipfile
from concurrent.futures import ThreadPoolExecutor


class Remote(io.RawIOBase):
    def __init__(s,u):
        s.u=u; s.p=0; r=urllib.request.urlopen(urllib.request.Request(u,method="HEAD")); s.n=int(r.headers["Content-Length"]); s.lm=r.headers.get("Last-Modified"); s.etag=r.headers.get("ETag"); s.c={}
    def seekable(s): return True
    def readable(s): return True
    def seek(s,o,w=0): s.p={0:o,1:s.p+o,2:s.n+o}[w]; return s.p
    def tell(s): return s.p
    B=1<<20
    def blk(s,i):
        if i not in s.c:
            a=i*s.B; b=min(s.n,a+s.B)-1
            s.c[i]=urllib.request.urlopen(urllib.request.Request(s.u,headers={"Range":f"bytes={a}-{b}"}),timeout=60).read()
            if len(s.c)>64: s.c.pop(next(iter(s.c)))
        return s.c[i]
    def readinto(s,b):
        n=min(len(b),s.n-s.p)
        if n<=0: return 0
        i,o=divmod(s.p,s.B); d=s.blk(i)[o:o+n]; b[:len(d)]=d; s.p+=len(d); return len(d)
def open_zip(u): r=Remote(u); return zipfile.ZipFile(io.BufferedReader(r,1<<20)), r


S="Alabama Arizona Arkansas California Colorado Connecticut Delaware District_of_Columbia Florida Georgia Idaho Illinois Indiana Iowa Kansas Kentucky Louisiana Maine Maryland Massachusetts Michigan Minnesota Mississippi Missouri Montana Nebraska Nevada New_Hampshire New_Jersey New_Mexico New_York North_Carolina North_Dakota Ohio Oklahoma Oregon Pennsylvania Rhode_Island South_Carolina South_Dakota Tennessee Texas Utah Vermont Virginia Washington West_Virginia Wisconsin Wyoming".split()
def dbf(b):
    n,h,l=struct.unpack("<IHH",b[4:12]); f=[];p=32;o=1
    while b[p]!=13: 
        name=b[p:p+11].split(b"\0")[0].decode(); w=b[p+16]; f.append((name,o,w)); o+=w; p+=32
    return [{k:b[h+i*l+a:h+i*l+a+w].decode("utf-8","replace").strip() for k,a,w in f} for i in range(n)]
def shp(b):
    p=100; out=[]
    while p<len(b):
        n=struct.unpack(">i",b[p+4:p+8])[0]*2; r=b[p+8:p+8+n]; p+=8+n; t=struct.unpack("<i",r[:4])[0]
        if t==0: out.append(None)
        elif t%10==1: out.append(struct.unpack("<2d",r[4:20]))
        else:
            np,nv=struct.unpack("<2i",r[36:44]); parts=list(struct.unpack(f"<{np}i",r[44:44+4*np]))+[nv]; v=struct.unpack(f"<{2*nv}d",r[44+4*np:44+4*np+16*nv]); v=list(zip(v[::2],v[1::2]))
            out.append([v[a:c] for a,c in zip(parts,parts[1:])])
    return out
def state(s):
    u=f"https://prd-tnm.s3.amazonaws.com/StagedProducts/Tran/Shape/TRAN_{s}_State_Shape.zip"
    for k in range(4):
        try:
            z,r=open_zip(u); d={}
            for l in ("Trans_AirportPoint","Trans_AirportRunway"):
                if f"Shape/{l}.shp" not in z.namelist(): continue
                a=dbf(z.read(f"Shape/{l}.dbf")); g=shp(z.read(f"Shape/{l}.shp")); d[l]=[dict(x,geom=y) for x,y in zip(a,g)]
            return s,{"url":u,"modified":r.lm,"etag":r.etag},d
        except Exception as e: err=e
    print(s,"FAILED",err); return s,None,{}


def fetch(path):
    with ThreadPoolExecutor(8) as ex: read=list(ex.map(state,S))
    A=6378137.0; E2=0.00669437999014
    def ne(la0,lo0,la,lo):
        s=math.sin(math.radians(la0)); w=math.sqrt(1-E2*s*s); return ((la-la0)*math.radians(1)*A*(1-E2)/w**3,(lo-lo0)*math.radians(1)*A/w*math.cos(math.radians(la0)))
    ap={}; bad={}
    seen=set()
    for st,_,d in read:
        for r in d.get("Trans_AirportRunway",[]):
            i=r["faa_airpor"]; key=(i,r["runway_id"])
            if key in seen: continue
            seen.add(key); g=r["geom"]
            if not g or not re.match(r'^\d{1,2}[LRCWSUGH]*/\d{1,2}',r["runway_id"]): bad[key]=r["runway_id"]; continue
            p=g[0][:4]; la0=sum(q[1] for q in p)/4; lo0=sum(q[0] for q in p)/4
            if len(g[0])!=5: bad[key]="not a rectangle"; continue
            v=[ne(la0,lo0,q[1],q[0]) for q in p]; e=[math.dist(v[k],v[(k+1)%4]) for k in range(4)]
            k=0 if e[0]<e[1] else 1     # short sides k, k+2
            mid=lambda a,b:((p[a][1]+p[b][1])/2,(p[a][0]+p[b][0])/2)
            a,b=mid(k,(k+1)%4),mid((k+2)%4,(k+3)%4); n,ea=ne(*a,*b); hd=math.degrees(math.atan2(ea,n))%360
            x,y=r["runway_id"].split("/")[:2]; num=int(re.match(r'\d+',x)[0])*10
            if abs((hd-num+180)%360-180)>90: a,b=b,a; hd=(hd+180)%360
            L=(e[k+1]+e[(k+3)%4])/2; W=(e[k]+e[k+2])/2
            s=ap.setdefault(i,dict(id=i,city=r["city"],state=r["state"],runways=[]))
            s["runways"].append(dict(id=r["runway_id"],length_ft=round(L/.3048),width_ft=round(W/.3048),true_heading=round(hd,2),ends=[dict(id=x,lat=round(a[0],8),lon=round(a[1],8)),dict(id=y,lat=round(b[0],8),lon=round(b[1],8))]))
    json.dump(ap,open(path,"w")); print(len(ap),"airports",sum(len(a["runways"]) for a in ap.values()),"runways",len(bad),"skipped")

def publish(path,out,cells,tiles):
    import numpy as np
    want={tuple(c) for c in json.load(open(cells))}; got=[]
    for a in json.load(open(path)).values():
        # A strip under 2,000 by 40 ft is a field: it stays the picture's.
        rw=[r for r in a["runways"] if r["length_ft"]>=2000 and r["width_ft"]>=40]
        if not rw: continue
        e=[e for r in rw for e in r["ends"]]; lat,lon=sum(x["lat"] for x in e)/len(e),sum(x["lon"] for x in e)/len(e); c=(math.floor(lat*4),math.floor(lon*4))
        # All of it on ground that is made, with the 0.01 degrees round it that its pavement is laid on (country-airport-made.js): half an airport is none.
        lo,hi=[[math.floor((f(x[k] for x in e)+s*.01)*4) for k in ("lat","lon")] for f,s in ((min,-1),(max,1))]
        if any((i,j) not in want for i in range(lo[0],hi[0]+1) for j in range(lo[1],hi[1]+1)): continue
        b=open(os.path.join(tiles,f"n{c[0]:+04d}e{c[1]:+05d}.simtile"),"rb").read(); g=np.frombuffer(b[64:208],"<f4").mean()
        h=np.frombuffer(b[208:-8],"<u2").reshape(901,901)[round((lat-c[0]/4)*3600),round((lon-c[1]/4)*3600)]*.1-500-g
        got.append(dict(id=a["id"],city=a["city"],state=a["state"],lat=round(lat,7),lon=round(lon,7),elevation_ft=round(float(h)/.3048),assumed="marking",
            runways=[dict(id=r["id"],length_ft=r["length_ft"],width_ft=r["width_ft"],ends=[dict(x,true_heading=round(r["true_heading"]+180*k,2)%360,marking=dict(code="BSC",meaning="BASIC (assumed)")) for k,x in enumerate(r["ends"])]) for r in rw]))
    got.sort(key=lambda a:a["id"]); json.dump(got,open(out,"w"),separators=(",",":")); print([a["id"] for a in got],os.path.getsize(out),"bytes")

if __name__=="__main__":
    p=argparse.ArgumentParser(); s=p.add_subparsers(dest="what",required=True); f=s.add_parser("fetch"); f.add_argument("all"); q=s.add_parser("publish"); q.add_argument("all"); q.add_argument("out"); q.add_argument("--cells",required=True); q.add_argument("--tiles",required=True)
    a=p.parse_args(); fetch(a.all) if a.what=="fetch" else publish(a.all,a.out,a.cells,a.tiles)
