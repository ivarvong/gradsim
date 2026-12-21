// The Moon is lit relief, generated on the GPU at startup. Lengths below are km.
float crater(float2 p){
    float2 cell=floor(p);
    float height=0.f;
    for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){
        int2 c=int2(cell)+int2(i,j);
        float2 center=float2(c)+.13f+.74f*float2(grain(c),grain(c+143));
        float rnd=grain(c+927);
        float radius=.045f+.37f*rnd*rnd;
        float r=length(p-center)/radius;
        if(r<1.65f){
            float basin=-.24f*(1.f-smoothstep(.45f,1.f,r));
            float rim=.075f*exp(-sq((r-.98f)*6.f));
            float peak=.078f*exp(-sq(r*6.f));
            height+=(basin+rim+peak)*radius;
        }
    }
    return height;
}
float terrain(float2 p){
    float field=cloudField(p*.0105f);
    float rugged=smoothstep(.24f,.71f,field);
    float h=field*6.8f+cloudField(p*.143f)*1.06f+cloudField(p*.82f)*.26f;
    h+=crater(p/156.f)*56.f+crater(p/59.f)*39.f+crater(p/18.f)*16.f;
    h+=crater(p/6.1f)*5.3f+crater(p/2.25f)*1.95f;
    return h*(.3f+.9f*rugged);
}
kernel void regolith(texture2d<float,access::write> plate [[texture(0)]],uint2 id [[thread_position_in_grid]]){
    float2 p=(float2(id)-float2(960,320))*.48f;
    float a=terrain(p),b=terrain(p+float2(.22,0)),c=terrain(p+float2(0,.22));
    float3 n=normalize(float3((a-b)*7.f,(a-c)*7.f,1));
    float key=dot(n,normalize(float3(.95,.32,.28)));
    float albedo=.39f+.39f*cloudField(p*.021f)+.14f*(grain(int2(id))-.5f);
    float lum=(.065f+1.52f*saturate(key))*albedo;
    plate.write(float4(lum,lum*.978f,lum*.94f,1),id);
}
struct LM {float t;float3 normal;float3 local;float edge;int mat;};
// Oriented boxes and ellipsoids share a nearest-surface test. Local coordinates drive panel seams.
void block(thread LM& nearest,float3 o,float3 d,float3 center,float3 size,float angle,int mat){
    float3 p=o-center;
    p.xy=turn(p.xy,-angle); d.xy=turn(d.xy,-angle);
    float3 inv=sign(d)/max(abs(d),float3(.000001));
    float3 lo=-p*inv-abs(size*inv), hi=-p*inv+abs(size*inv);
    float t=max(lo.x,max(lo.y,lo.z));
    if(t<=0.f||t>=nearest.t||t>min(hi.x,min(hi.y,hi.z)))return;
    float3 n=lo.x==t?float3(-sign(d.x),0,0):(lo.y==t?float3(0,-sign(d.y),0):float3(0,0,-sign(d.z)));
    float3 q=p+d*t;
    float3 gap=size-abs(q)+abs(n)*10.f;
    float edge=min(gap.x,min(gap.y,gap.z));
    float3 chamfer=sign(q)*(1.f-smoothstep(.0f,.016f,gap));
    n=normalize(n+.73f*chamfer);
    n.xy=turn(n.xy,angle);
    nearest={t,n,q,edge,mat};
}
void bulb(thread LM& nearest,float3 o,float3 d,float3 center,float3 size,int mat){
    float3 p=(o-center)/size,v=d/size;
    float a=dot(v,v),b=dot(p,v),disc=b*b-a*(dot(p,p)-1.f);
    if(disc<=0.f)return;
    float t=(-b-sqrt(disc))/a;
    if(t<=0.f||t>=nearest.t)return;
    float3 q=o+d*t-center;
    nearest={t,normalize(q/(size*size)),q,1.f,mat};
}
void rod(thread LM& h,float3 o,float3 d,float3 a,float3 b,float width,int mat){
    float2 axis=b.xy-a.xy;
    block(h,o,d,(a+b)*.5f,float3(length(axis)*.5f,width,width),atan2(axis.y,axis.x),mat);
}
LM eagle(float3 o,float3 d){
    LM h={1e7f,float3(0),float3(0),0,0};
    // Ascent stage viewed along its overhead docking tunnel. No descent stage or landing legs.
    block(h,o,d,float3(0,.84,1.46),float3(.96,.84,.73),0,1);
    block(h,o,d,float3(0,1.39,1.35),float3(1.11,.41,.51),0,3);
    block(h,o,d,float3(0,1.74,1.12),float3(.92,.16,.31),0,2);
    block(h,o,d,float3(.18,1.23,.76),float3(.51,.42,.081),0,2);
    block(h,o,d,float3(-.65,1.23,.76),float3(.29,.42,.08),0,1);
    block(h,o,d,float3(0,-.21,1.29),float3(.94,1.05,.6),0,1);
    block(h,o,d,float3(.05,-.98,1.43),float3(1.13,.51,.58),0,1);
    block(h,o,d,float3(0,-1.33,1.61),float3(.71,.38,.5),0,2);
    bulb(h,o,d,float3(0,-.77,1.83),float3(1.22,.91,.99),1);
    for(int j=0;j<2;j++){
        float s=j==0?-1.f:1.f;
        // Offset propellant tanks and faceted insulation blankets.
        bulb(h,o,d,float3(s*1.13,.18*s,1.35),float3(.62,.64,.7),3);
        block(h,o,d,float3(s*.99,.24,1.21),float3(.44,.72,.41),s*.32f,2);
        block(h,o,d,float3(s*.98,-.83,1.32),float3(.34,.57,.48),s*.46f,1);
        block(h,o,d,float3(s*.61,-1.14,.836),float3(.335,.255,.061),s*.63f,2);
        block(h,o,d,float3(s*.63,-1.15,.763),float3(.264,.17,.018),s*.63f,5);
        block(h,o,d,float3(s*.61,-.37,.61),float3(.164,.278,.075),0,j==0?5:1);
        block(h,o,d,float3(s*.88,.49,.64),float3(.17,.46,.17),s*.1f,3);
        for(int i=0;i<2;i++){
            float y=i==0?1.f:-1.f;
            float3 pod=float3(1.51*s,y*1.085,.706);
            rod(h,o,d,float3(.71*s,.46*y,.84),pod,.052f,1);
            rod(h,o,d,float3(.76*s,1.2*y,.75),pod,.034f,2);
            block(h,o,d,pod,float3(.145,.145,.205),s*y*.13f,3);
            // Four clusters of blackened reaction-control bells.
            for(int k=0;k<3;k++){
                float3 nozzle=pod+float3(.155*s,.155*y,0)*float(k+1)*.57f;
                block(h,o,d,nozzle,float3(.065,.052+.021*k,.071+.017*k),s*y*.785f,2);
            }
            bulb(h,o,d,pod-float3(0,0,.21),float3(.119,.119,.079),1);
            bulb(h,o,d,pod-float3(0,0,.23),float3(.098,.098,.092),4);
            block(h,o,d,pod+float3(-.121*s,.15*y,-.17),float3(.033),0,j==0?6:7);
        }
    }
    // External cable trays, coolant lines and aft avionics access panels.
    for(int k=0;k<2;k++){
        float signx=k==0?-1.f:1.f;
        float lateral=.785f*signx;
        rod(h,o,d,float3(lateral,.87,.543),float3(lateral*1.054,1.52,.543),.021f,1);
        rod(h,o,d,float3(.47f*signx,-.57,.52),float3(.87f*signx,-.99,.52),.016f,2);
        rod(h,o,d,float3(.51f*signx,-.57,.52),float3(.91f*signx,-.99,.52),.011f,1);
        for(int j=0;j<4;j++){
            block(h,o,d,float3(signx*.75,.996f+.128f*j,.61f),float3(.087,.027,.024),0,2);
        }
    }
    block(h,o,d,float3(.018,1.15,.645),float3(.488,.251,.026),0,11);
    block(h,o,d,float3(.018,1.15,.608),float3(.454,.228,.015),0,12);
    for(int j=0;j<3;j++){
        float a=float(j)*PI2/3.f+.18f;
        block(h,o,d,float3(.585f*cos(a),.585f*sin(a),.256f),float3(.089,.073,.083),a,2);
        block(h,o,d,float3(.585f*cos(a),.585f*sin(a),.163f),float3(.062,.042,.021),a,1);
    }
    // S-band steerable dish, rendezvous radar antenna, VHF booms and alignment target.
    rod(h,o,d,float3(-.61,.45,.47),float3(-1.38,.73,.47),.026,2);
    bulb(h,o,d,float3(-1.27,.73,.43),float3(.397,.325,.093),8);
    bulb(h,o,d,float3(-1.29,.72,.31),float3(.044),2);
    rod(h,o,d,float3(.42,-.63,.41),float3(1.2,-.74,.41),.024,1);
    bulb(h,o,d,float3(1.16,-.68,.36),float3(.31,.23,.09),8);
    rod(h,o,d,float3(.68,1.44,.71),float3(1.34,2.43,.71),.012,1);
    rod(h,o,d,float3(-.57,1.57,.79),float3(-1.19,2.16,.79),.009,1);
    rod(h,o,d,float3(-1.37,2.11,.78),float3(-1.03,2.18,.78),.01,1);
    block(h,o,d,float3(.16,-.77,.56),float3(.185,.189,.039),0,9);
    // Docking drogue, guide ring, dark capture socket.
    Contact c={h.t,float3(0),0,0};
    shell(c,o,d,.645f,.328f,1.f,10);
    shell(c,o,d,.54f,.097f,.34f,10);
    shell(c,o,d,.498f,0.f,.123f,10);
    if(c.part==10)h={c.t,c.n,o+c.t*d,c.edge,10};
    return h;
}
float3 eagleLight(LM h,float3 o,float3 d){
    float3 p=o+h.t*d,n=h.normal;
    float3 key=normalize(float3(.92,.39,-.29));
    float2 plane=h.local.xy;
    float px=max(.0006f,h.t/1330.f);
    float3 base=float3(.78,.79,.72),shine=0;
    float smoothness=.42f;
    float2 uv=plane+h.local.z*float2(.49,.68);
    float patina=noise2(uv*11.f);
    float wrinkle=noise2(uv*48.f)+.55f*noise2(uv*161.f);
    float edge=exp(-h.edge*97.f);
    float ring=length(p.xy);
    if(h.mat==11)base=float3(.035,.036,.03);
    if(h.mat==12){
        base=float3(.105,.11,.105);
        float2 flag=plane/float2(.68,.358)+.5f;
        if(all(flag>0.f)&&all(flag<1.f)){
            base=fmod(floor(flag.y*13.f),2.f)<.5f?float3(.57,.029,.016):float3(.81,.79,.73);
            if(flag.x<.41f&&flag.y>6.f/13.f){
                float row=floor(flag.y*16.7f);
                float2 dotp=fract(flag*float2(14.6,16.7)+float2(.5f*fmod(row,2.f),.23))-.5f;
                base=mix(float3(.018,.036,.095),float3(.89),ink(length(dotp)-.146f,min(.45f,px*9.f)));
            }
        }
    }
    if(h.mat==2)base=float3(.028,.031,.033);
    if(h.mat==3){
        base=float3(.94,.428,.079);
        float2 cell=floor(uv*13.f);
        n=normalize(n+float3(grain(int2(cell))-.5f,grain(int2(cell+91))-.5f,0)*.97f+
                    float3(wrinkle-.72f,noise2(uv.yx*84.f)-.5f,0)*.86f);
        smoothness=.92f;
    }
    if(h.mat==4)base=float3(.001);
    if(h.mat==5){
        base=float3(.003,.013,.019);
        shine=float3(.07,.16,.21)*smoothstep(-.22f,.15f,plane.y)*.48f;
    }
    if(h.mat==6||h.mat==7)shine=h.mat==6?float3(2,.03,.008):float3(.07,1.2,.43);
    if(h.mat==8){
        n=normalize(float3(-plane*2.55f,-1));
        base=float3(.62,.57,.49);
        if(seam(atan2(plane.y,plane.x)*12.f/PI2)<.023f)base*=.32f;
    }
    if(h.mat==9){
        base=float3(.95);
        if(min(abs(plane.x),abs(plane.y))<.018f||abs(length(plane)-.115f)<.012f)base=float3(.003);
    }
    if(h.mat==10){
        float angle=atan2(p.y,p.x);
        float2 radial=p.xy/max(.0001f,ring);
        base=float3(.47,.49,.49);
        if(ring>.55f)base=float3(.058,.061,.06);
        if(ring<.453f&&ring>.408f)base=float3(.033,.04,.042);
        if(ring<.407f){
            n=normalize(float3(-radial*.78f,-1));
            base=float3(.29,.286,.266)*(.46f+ring*1.45f);
            if(abs(ring-.098f)<.016f)base=float3(.69,.65,.51);
            if(ring<.078f)base=float3(.002);
            if(ring<.062f&&ring>.052f)base=float3(.067,.071,.069);
            if(ring>.12f){
                float seam=abs(fract(angle*3.f/PI2+.5f)-.5f);
                base*=.68f+.32f*smoothstep(.001f,.005f,seam);
                float groove=abs(fract(ring*81.f)-.5f);
                base*=1.f-.12f*ink(groove-.08f,px*38.f);
                n=normalize(n+float3(radial*(noise2(float2(ring*300.f,angle*1.2f))-.5f)*.09f,0));
            }
        }else{
            n=normalize(n+float3(radial*(.53f*sin(ring*169.f)),0));
            if(seam(angle*24.f/PI2)<.067f&&abs(ring-.475f)<.008f)base=float3(.012);
            if(seam(angle*12.f/PI2)<.104f&&ring>.52f)base=float3(.93,.85,.68);
        }
        base*=.87f+.26f*noise2(float2(ring*400.f,angle*4.f));
    }else if(h.mat<4){
        float joint=min(seam(plane.x*4.1f),seam(plane.y*3.6f));
        base*=1.f-ink(joint-.012f,px*2.f)*.72f;
        if(joint<.065f&&seam((plane.x+plane.y)*24.f)<.09f)base*=.26f;
        n=normalize(n+float3(patina-.5f,wrinkle-.74f,0)*.22f);
    }
    float occ=.17f+.83f*smoothstep(.47f,.98f,ring);
    if(h.mat==10)occ=.48f+.52f*smoothstep(.06f,.35f,ring);
    // Shadows from the protruding docking tunnel and antenna hardware.
    float2 shadow=p.xy+key.xy*max(0.f,p.z-.17f);
    float visibility=h.mat==10?(ring<.405f?smoothstep(.268f,.29f,ring):1.f):smoothstep(.47f,.56f,length(shadow));
    if(p.z>.53f)visibility*=smoothstep(.27f,.31f,length(p.xy+key.xy*(p.z-.42f)-float2(-1.27,.73)));
    if(h.mat==12)visibility=1.f;
    float lambert=saturate(dot(n,key))*visibility;
    float3 r=reflect(d,n);
    float spec=pow(saturate(dot(r,key)),42.f)*7.f*visibility;
    float fres=pow(1.f-saturate(dot(-d,n)),4.f);
    float3 light=float3(1,.91,.77);
    float3 irradiance=.032f+float3(.14,.155,.18)*saturate(.51f-n.y)*occ+light*lambert*2.72f;
    float3 lit=base*(.77f+patina*.31f)*irradiance;
    lit+=smoothness*(light*spec+(.055f+.2f*fres)*cool*saturate(-r.y-.2f));
    lit+=edge*.15f*lambert+shine;
    return lit;
}
float3 blueMarble(float2 q,float time){
    float z=sqrt(max(0.f,1.f-dot(q,q)));
    float3 n=float3(q,z);
    float2 uv=float2(atan2(n.x,z)+time*.00007f,asin(n.y));
    float continents=smoothstep(.47f,.5f,cloudField(uv*3.f+23.f));
    float cloud=cloudField(float2(uv.x*6.f,uv.y*12.f)+cloudField(uv*5.f)*2.f);
    float3 ocean=mix(float3(.019,.112,.31),float3(.19,.23,.20),continents);
    float3 col=mix(ocean,float3(.98),smoothstep(.37f,.64f,cloud));
    col=mix(col,float3(.27,.56,1),pow(1.f-z,2.f));
    return col*smoothstep(-.09f,.67f,dot(n,normalize(float3(1,.43,.08))))*1.3f;
}
float3 cabin(float2);
float3 csm(float3,float3,float3,float);
float3 overhead(float2);
float3 attitude(float3, constant float *, bool);
float3 apollo(float2 uv,constant float *s,texture2d<float> terrainMap){
    bool reverse=s[42]>.5f;float3 interior=reverse?overhead(uv):cabin(uv);if(interior.x>=0.f)return interior;
    constexpr sampler filtered(filter::linear,address::clamp_to_edge);
    float2 xy=uv*float2(1920,1080)-float2(960,502);
    float time=s[12]/60.f;
    float3 flip=float3(-1,1,-1);
    float3 eye=normalize(float3(xy.x,-xy.y,1330));
    float3 origin=reverse?float3(s[45],s[44],s[43]):float3(s[19],s[1],s[0]);
    float3 d=reverse?flip*attitude(eye*flip,s+30,true):attitude(eye,s+30,false);
    float3 forward=reverse?flip*attitude(float3(0,0,-1),s+30,true):attitude(float3(0,0,1),s+30,false);
    float3 o=origin-(reverse?1.45f:.55f)*forward;
    float3 orbital=reverse?attitude(eye*flip,s+38,false):attitude(eye,s+34,false);
    float3 direction=orbital;
    direction.yz=turn(direction.yz,.224f);
    float radius=1737.4f+s[26]*.001f;
    float delta=sq(1737.4f)-radius*radius*(1.f-sq(direction.y));
    float3 col=float3(.00062,.0009,.00134);
    if(s[18]!=5.f&&s[18]!=7.f){
        float3 earth=float3(s[24],s[23],s[22]);
        float2 q=(orbital.xy/max(.001f,orbital.z)-earth.xy/earth.z)*56.f;
        if(length(q)<1.f&&orbital.z>0.f)col=blueMarble(q,time);
        if(orbital.z>0.f)col+=float3(.014,.045,.11)*exp(-abs(length(q)-1.f)*8.f);
    }
    if(delta>0.f&&direction.y<0.f){
        float t=-radius*direction.y-sqrt(delta);
        float2 km=direction.xz*t+float2(0,time*1.53f);
        float2 st=(km/.48f+float2(960,320))/float2(1920,2160);
        float3 reg=terrainMap.sample(filtered,st).rgb;
        float distance=smoothstep(180.f,623.f,t);
        float brightness=.52f+.47f*uv.x;
        col=mix(reg*reg,float3(.236,.227,.221),distance*.68f)*brightness;
    }
    // Off-axis incident sunlight, no starfield at daylight exposure.
    float2 axis=o.xy-d.xy*(o.z/max(.01f,d.z));
    float3 lmOrigin=o,lmDir=d;
    float roll=-.21f;
    lmOrigin.xy=turn(o.xy,roll);
    lmDir.xy=turn(d.xy,roll);
    if(reverse){col=csm(o,d,col,time);}else if(abs(axis.x)<2.7f&&abs(axis.y)<3.1f&&d.z>.05f){
        LM h=eagle(lmOrigin,lmDir);
        if(h.mat!=0)col=eagleLight(h,lmOrigin,lmDir);
    }
    // Residual reflections in the double-pane rendezvous window.
    float2 p=xy/float2(960,540);
    float falloff=saturate(1.f-.28f*dot(p,p));
    float glare=exp(-length((p-float2(.95,-.71))*float2(2.2,3.2)));
    float speck=pow(grain(int2(xy)),78.f);
    col+=float3(.12,.081,.045)*glare*(.36f+speck);
    col*=falloff;
    float3 film=pow(saturate((col*(2.51f*col+.03f))/(col*(2.43f*col+.59f)+.14f)),float3(.49));
    film=.014f+.96f*film+.028f*(grain(int2(xy)+int(time*24.f))-.5f);
    return film;
}

// Recessed, double-sealed rendezvous window, fasteners and the edge of the instrument shelf.
float screw(float2 p){
    float r=length(p);
    if(r>9.f)return 0.f;
    if(r>7.f)return -.072f;
    if(abs(p.x+.33f*p.y)<1.23f&&r<5.f)return -.05f;
    return .045f+dot(normalize(float3(p,6)),float3(.52,-.49,.24))*.13f;
}
float3 cabin(float2 uv){
    float2 P=uv*float2(1920,1080);
    float2 q=float2(abs(P.x-960.f),P.y);
    float side=sign(P.x-960.f);
    float2 s=q-float2(0,442);
    // Negative signed distance lies on the optical glass.
    float dist=max(max(q.x-676.f-.154f*q.y,56.f-q.y),q.y-872.f);
    dist=max(dist,(q.x-q.y-480.f)*.707f);
    dist=max(dist,(q.x+q.y-1476.f)*.707f);
    if(dist<0.f&&P.y<870.f)return float3(-1);
    float grainy=grain(int2(P))-.5f;
    float speckle=grainy*.036f+(noise2(P*.13f)-.5f)*.029f;
    float3 blue=float3(.58,.71,.84), warm=float3(1,.77,.52);
    float light=pow(saturate(1.f-length((P-float2(1740,69))/float2(950,1150))),2.f);
    float3 illuminated=mix(blue,warm,.27f+light);
    float3 base=illuminated*(.185f+light*.38f);
    if(dist<7.f)base=warm*(.13f+light*.68f);
    else if(dist<13.f)base=float3(.021);
    else if(dist<37.f)base=illuminated*(.09f+.0035f*(dist-13.f)+.51f*light);
    else if(dist<55.f)base=illuminated*(.026f+.074f*exp(-abs(dist-40.f)*.4f));
    else if(dist<111.f)base*=.61f+.39f*smoothstep(52.f,80.f,dist);
    else if(dist<134.f)base*=.24f;
    float edge=exp(-abs(dist-4.f)*.65f)+exp(-abs(dist-29.f)*.71f)+exp(-abs(dist-57.f)*.69f)+exp(-abs(dist-110.f));
    base+=edge*(.21f+light)*warm;
    base*=.7f+.3f*noise2(P*.006f);
    if(abs(dist-82.f)<10.f&&q.y>212.f&&q.y<687.f)base+=screw(float2(dist-82.f,seam((q.y-245.f)/96.f)*96.f));
    if(dist>140.f&&q.y>255.f&&q.y<530.f){
        float vent=box2(float2(dist-186.f,seam(q.y/17.f)*17.f),float2(27,3));
        base*=1.f-.84f*ink(vent,1.f);base+=.09f*exp(-abs(vent-1.f));
    }
    if(P.y>=868.f){
        float y=P.y-868.f;
        float sidePanel=abs(q.x-556.f-.09f*y);
        base=(float3(.107,.125,.129)+warm*.19f*light+blue*.05f*pow(saturate(1.f-q.x/900.f),2.f))*(.69f+.3f*smoothstep(0.f,80.f,y));
        base*=.83f+.17f*noise2(P*.017f);
        if(y<15.f)base=(.023f+.14f*exp(-abs(y-3.f)*.6f))*illuminated;
        if(y>15.f&&sidePanel<4.f)base*=.13f;
        if(y>15.f)base+=screw(float2(sidePanel-19.f,y-35.f));
        // Machined sockets with knurled toggle guards.
        if(q.x>645.f&&q.x<940.f){
            float2 k=float2(fract((q.x-644.f)/74.f)-.5f,0);
            k=float2(k.x*74.f,y-107.f);
            float r=length(k);
            if(r<25.f)base=illuminated*(.013f+.38f*exp(-abs(r-19.f)*.58f));
            float st=box2(k+float2(0,14),float2(5,17));
            if(st<0.f)base=warm*(.12f+.52f*exp(-abs(k.x+2.f)*.6f));
            base+=warm*.55f*exp(-sq(length(k+float2(0,31))/6.f));
        }
    }
    return max(0.f,base+speckle);
}
