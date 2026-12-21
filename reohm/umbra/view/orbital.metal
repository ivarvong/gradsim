// Optical coordinates are metres from the docking plane. +Z points into the station.
constant float PI2=6.28318530718f;
float sq(float x){return x*x;}
float2 turn(float2 p,float a){
    float c=cos(a),s=sin(a);
    return float2(c*p.x-s*p.y,s*p.x+c*p.y);
}
float seam(float p){return abs(fract(p+.5f)-.5f);}
float box2(float2 p,float2 r){float2 d=abs(p)-r;return min(max(d.x,d.y),0.f)+length(max(d,0.f));}
float ink(float x,float aa){return 1.f-smoothstep(-aa,aa,x);}
constant float3 cool=float3(.37,.66,1);
struct Contact {float t;float3 n;int part;float edge;};
// Capped coaxial tubes. The steps between successive flanges are real occluders.
void shell(thread Contact& h,float3 o,float3 d,float radius,float front,float back,int part){
    float t=(front-o.z)/d.z;
    float2 p=o.xy+d.xy*t;
    if(t>0.f && t<h.t && dot(p,p)<radius*radius){
        h={t,float3(0,0,-1),part,radius-length(p)};
    }
    float a=dot(d.xy,d.xy), b=dot(o.xy,d.xy), c=dot(o.xy,o.xy)-radius*radius;
    float delta=b*b-a*c;
    if(delta<=0.f || a<1e-9f)return;
    t=(-b-sqrt(delta))/a;
    float3 q=o+d*t;
    if(t>0.f && t<h.t && q.z>=front && q.z<back)
        h={t,float3(q.xy/radius,0),part,min(q.z-front,back-q.z)};
}
void lip(thread Contact& h,float3 o,float3 d,float inner,float outer,float z,int part){
    float t=(z-o.z)/d.z;
    float r=length(o.xy+d.xy*t);
    if(t>0.f&&t<h.t&&r>inner&&r<outer)h={t,float3(0,0,-1),part,min(outer-r,r-inner)};
}
float3 paint(float3 albedo,float3 n,float3 v,float occ,float polish,float key){
    float3 l=normalize(float3(.62,.76,.42));
    float3 bounce=normalize(float3(.14,-.81,-.55));
    float3 rim=float3(1,.66,.34);
    float3 reflection=reflect(-v,n);
    float k=saturate(dot(n,l));
    float e=saturate(dot(n,bounce));
    float f=pow(saturate(1.f-dot(n,v)),4.f);
    float3 ambient=float3(.12,.165,.23)+cool*(.06f+.57f*e);
    float3 gloss=pow(saturate(dot(reflection,l)),70.f)*rim*7.f*key;
    gloss+=cool*pow(saturate(dot(reflection,bounce)),10.f)*.72f;
    gloss+=smoothstep(.12f,.19f,-reflection.y)*cool*.21f;
    gloss+=exp(-abs(reflection.y+.16f)*48.f)*float3(.7,.84,1);
    return albedo*(ambient*occ+3.2f*k*rim*key)+(gloss*(.12f+polish)+f*(cool*.4f+k*rim*2.f))*occ;
}
float3 stationHull(float3 p,float3 d,Contact h,float footprint,float time){
    float r=max(length(p.xy),.00001f);
    float2 u=p.xy/r;
    float phase=atan2(p.y,p.x)/PI2;
    float3 n=h.n;
    float3 radial=float3(u,0);
    float3 tangent=float3(-u.y,u.x,0);
    float aa=max(.00025f,footprint*.6f);
    float3 steel=float3(.39,.435,.47),white=float3(.83,.83,.77),dark=float3(.022,.034,.043);
    float3 brass=float3(.78,.34,.083);
    float3 base=steel,emission=0;
    float occ=1,polish=.57f;
    float key=smoothstep(-.63f,-.1f,u.x*.62f+u.y*.76f);
    bool side=abs(n.z)<.1f;
    float bevel=.012f;
    float span=h.part>=5 ? 12.f : 24.f;
    float local=fract(phase*span+.5f)-.5f;
    float along=local*r*PI2/span;
    float slot=(.5f-abs(local))*r*PI2/span;
    float sector=floor(phase*span+.5f);
    float shade=grain(int2(sector,h.part));
    float fine=1.f-smoothstep(.003f,.025f,aa);
    float scratch=noise2(float2(r*490.f,phase*140.f))-.5f;
    float grit=noise2(p.xy*193.f)-.5f;
    float stain=noise2(p.xy*3.3f);
    if(side){
        float band=p.z*5.f;
        base=mix(dark,steel,smoothstep(.06f,.1f,seam(band)));
        if(seam(phase*32.f)<.041f)base=brass;
        n=normalize(n+float3(0,0,-.63f*exp(-h.edge*40.f)));
        occ=.54f+.4f*smoothstep(0.f,.14f,h.edge);
    }else if(h.part==1){
        // Ceramic thermal tiles, suit handrails and the illuminated outer crown.
        float face=seam(phase*32.f);
        base=mix(white,steel,shade*.46f);
        bool strip=r<2.93f||r>3.25f;
        if(strip)base=dark;
        n=normalize(n+radial*(.55f+.28f*cos(phase*PI2*32.f))+.14f*tangent*local);
        occ=.25f+.75f*smoothstep(2.69f,3.09f,r);
        float v=abs(r-3.087f);
        float x=(fract(phase*16.f+.5f)-.5f)*1.21f;
        float lamp=box2(float2(x,v),float2(.121,.025));
        base=mix(base,dark,ink(lamp-.04f,aa));
        float3 led=fract(phase*8.f+.25f)<.5f?float3(.3,.76,1):float3(1,.53,.16);
        emission=led*(ink(lamp,aa)*5.f+exp(-max(lamp,0.f)*13.f)*.95f);
        if(face<.027f&&v>.07f)base=dark;
        bevel=.05f;
    }else if(h.part==2){
        base=mix(float3(.12,.16,.19),white,.12f+.62f*shade);
        n=normalize(n+radial*.45f+tangent*local*.27f);
        float panel=box2(float2(along,r-2.34f),float2(.185,.175));
        if(panel<0.f)base*=.38f;
        if(abs(panel)<.009f)base=dark;
        if(panel<-.025f&&seam(r*32.f)<.24f)base*=.35f;
        if(abs(r-2.59f)<.026f||abs(r-2.085f)<.026f)base=brass;
        occ=.16f+.84f*smoothstep(2.f,2.46f,r);
        bevel=.034f;
    }else if(h.part==3){
        base=mix(dark,steel,.39f+.49f*shade);
        n=normalize(n+radial*.64f);
        if(abs(along)<.057f){base=white;n=normalize(n+tangent*along*10.f);}
        if(abs(along)<.022f)base=dark;
        if(r<1.66f||r>1.92f)base=steel*.4f;
        occ=.25f+.75f*smoothstep(1.52f,1.8f,r);
    }else if(h.part==4){
        // Machined race and repeated latching dogs.
        base=steel*(.6f+.35f*shade);
        if(r<1.33f||r>1.51f)base=dark;
        if(abs(r-1.29f)<.012f)base=brass;
        n=normalize(n+radial*(.19f+.18f*sin(92.f*r)));
        float latch=box2(float2(along,r-1.413f),float2(.09,.113));
        if(latch<0.f){base=dark;n=normalize(n+tangent*along*5.f);}
        float led=box2(float2(along,r-1.43f),float2(.041,.015));
        emission=float3(.22,.8,1)*(ink(led,aa)*3.f+.7f*exp(-max(0.f,led)*30.f));
        occ=.55f+.45f*smoothstep(1.24f,1.48f,r);
    }else if(h.part==5){
        // Docking collar. Brushed titanium, black seals, alignment stripes and captive bolts.
        base=mix(steel,white,.22f+.38f*shade);polish=.88f;
        float race=abs(r-1.094f);
        n=normalize(n+radial*(.16f+.085f*sin(117.f*r)));
        if(race<.035f){base=dark;occ=.35f;}
        if(race<.022f)base=steel*.56f;
        if(abs(r-1.185f)<.007f||abs(r-.979f)<.008f)base=dark;
        if(abs(r-1.223f)<.009f)base=brass;
        if(abs(along)<.071f){
            base=dark;
            float light=box2(float2(along,r-1.158f),float2(.047,.021));
            float3 led=fmod(abs(sector),3.f)<.5f?float3(.15,1,.83):float3(1,.42,.065);
            emission=led*(ink(light,aa)*4.5f+.75f*exp(-max(0.f,light)*30.f));
            if(r<1.061f&&abs(along)<.036f)base=brass;
        }
        if(r<1.043f&&abs(along)>.17f){
            base=mix(dark,brass,ink(seam((along+r)*24.f)-.24f,aa*24.f));
        }
        if(r>.985f&&r<1.052f&&abs(along)<.145f&&abs(along)>.093f)base=dark;
        bevel=.019f;
    }else{
        // Recessed pressure hatch with keyed ribs and a sapphire inspection window.
        float a=fract(phase*8.f+.5f)-.5f;
        float axis=a*PI2*r/8.f;
        base=steel*(.20f+.19f*shade);
        occ=.36f+.52f*(1.f-smoothstep(.62f,.96f,r));
        if(r>.76f){
            base=dark;
            if(abs(r-.85f)<.024f)base=steel*.36f;
            if(seam(phase*64.f)<.16f&&r>.782f&&r<.916f)base=steel*.24f;
            if(abs(r-.807f)<.007f)base=brass;
            occ*=.7f;
        }else{
            float inset=box2(float2(axis,r-.533f),float2(.103,.167));
            if(inset<0.f)base*=.69f;
            if(abs(inset)<.005f)base=dark;
            if(abs(axis)<.025f&&r>.24f){
                base=dark;
                n=normalize(n+tangent*axis*40.f);
                if(abs(axis)<.011f&&r>.32f&&r<.67f)base=brass;
            }
            if(abs(axis)<.018f&&abs(r-.62f)<.06f)
                emission=float3(1,.47,.14)*.93f;
            if(r<.293f){
                base=dark;
                n=normalize(n+radial*sin((r-.22f)*76.f));
                if(r>.22f&&r<.27f)base=steel;
            }
            if(r<.204f){
                n=normalize(n+float3(p.xy*2.5f,0));base=float3(.004,.028,.048);
                emission=float3(.04,.96,.75)*(.055f/(.004f+34.f*r*r)+1.7f*ink(abs(r-.115f)-.0017f,aa));
                polish=1.f;
            }
        }
    }
    if(!side){
        float seamWidth=h.part<4?.012f:.004f;
        if(r>.3f){
            base*=1.f-ink(slot-seamWidth,aa)*.93f;
            n=normalize(n+sign(along)*tangent*.48f*exp(-abs(slot-seamWidth)/.006f));
        }
        if(h.part>3&&r>.31f){
            float2 bolt=float2(abs(along)-.118f,r-(h.part==5?1.153f:(h.part==4?1.41f:.696f)));
            float dist=length(bolt);
            if(dist<.024f){
                base=dist<.008f?dark:steel*.28f;
                n=normalize(float3(bolt*38.f,-.64f));occ*=.68f;
            }
        }
        n=normalize(n+radial*exp(-h.edge/bevel)*1.25f);
    }
    // A hard eclipse from the projecting flange and light bounced from the planet.
    float shadow=r-.96f+.23f*u.x+.32f*u.y;
    if(h.part==6)occ*=.48f+.52f*smoothstep(-.34f,-.30f,-shadow);
    n=normalize(n+fine*(radial*scratch*.13f+tangent*grit*.067f));
    base*=.77f+.34f*stain+fine*(scratch*.29f+grit*.11f);
    float3 lighting=paint(base,n,-d,occ,polish,key);
    float3 workLamp=float3(.6,.84,1)*base*.41f*occ*exp(-r*r*.37f);
    return lighting+workLamp+emission;
}

float3 arrayWing(float2 p,float pixel,float3 d){
    float x=abs(p.x)-6.6f,y=abs(p.y)-.54f;
    float tile=floor(x/6.85f);
    float2 q=float2(x-6.85f*tile,y);
    float2 edge=min(q,float2(6.32,8.1)-q);
    float aa=max(.0003f,pixel*.55f);
    float3 reflected=float3(.95,.47,.2)*pow(saturate(dot(d,normalize(float3(.43,.22,1)))),32.f);
    float2 st=q*float2(7.6,6.9);
    float rnd=grain(int2(floor(st)));
    float3 color=mix(float3(.009,.013,.035),float3(.045,.078,.175),rnd);
    color*=.45f+.62f*smoothstep(0.f,1.25f,x);
    float2 sub=abs(fract(st)-.5f);
    float pin=(1.f-smoothstep(.008f,.049f,pixel))*ink(.46f-max(sub.x,sub.y),aa*4.f);
    color+=pin*float3(.053,.06,.08);
    color+=reflected*(.075f+pin*.29f+rnd*.075f);
    float seamx=seam(q.x*1.58f)/1.58f;
    float seamy=seam(q.y*.98765f)/.98765f;
    float dist=min(min(edge.x,edge.y),min(seamx,seamy)+.031f);
    float joint=ink(dist-.042f,aa);
    float3 rib=mix(float3(.039,.04,.043),float3(.9,.59,.31),smoothstep(.02f,.036f,dist));
    color=mix(color,rib*(.28f+reflected),joint);
    return color;
}
float3 wings(float3 o,float3 d,float3 env,float time,thread float& blocked){
    if(d.z<.005f)return env;
    float3 p=o+d*((8.8f-o.z)/d.z);
    float x=abs(p.x),y=abs(p.y);
    float px=(8.8f-o.z)/1130.f;
    if(x<21.f&&y<10.f){
        float q=x-6.6f;
        if(q>=0.f&&q<13.17f&&fmod(q,6.85f)<6.32f&&y>.54f&&y<8.64f){
            env=arrayWing(p.xy,px,d);
            blocked=.88f;
        }
        if(x>2.f&&x<20.22f&&y<.61f){
            float beam=min(abs(y-.51f),abs(y-.41f)+.017f);
            float brace=abs(y-abs(fract(x*.56f)*2.f-1.f)*.51f);
            float rib=min(beam,min(brace+.022f,seam(x*.56f)+.023f));
            if(rib<.049f||y<.125f){
                float lit=smoothstep(.01f,.041f,rib)*.6f+.07f;
                if(y<.125f)lit=.08f+.36f*pow(saturate(.5f+4.f*p.y),4.f);
                env=float3(1,.82,.56)*lit;
                if(seam(x*.91f)<.038f)env*=.26f;
                blocked=1.f;
            }
        }
        if(abs(x-4.48f)<1.2f&&y<7.f){
            float w=x-4.48f;
            float brace=min(abs(abs(w)-.35f),abs(abs(w)-seam(y*.52f)*.7f)+.02f);
            if((brace<.043f&&y<5.39f)||(abs(w)<.02f&&y<6.37f)){
                env=float3(.32,.36,.39)*(.25f+smoothstep(.01f,.033f,brace));
                blocked=1.f;
            }
            float len=length(float2(w,y-6.37f));
            float flash=pow(max(0.f,cos(time*4.8f)),10.f);
            env+=float3(1,.087,.012)*(.5f+flash)*(.047f/(.002f+len*len));
        }
    }
    // Pressurised laboratory modules along the truss axis.
    float2 z=o.yz-float2(0,5.9);
    float b=dot(z,d.yz),a=dot(d.yz,d.yz);
    float delta=b*b-a*(dot(z,z)-1.33f*1.33f);
    if(delta>0.f){
        float t=(-b-sqrt(delta))/a;
        p=o+t*d;x=abs(p.x);
        if(t>0.f&&x<5.92f){
            float3 n=normalize(float3(0,p.y,p.z-5.9f));
            float angle=atan2(n.y,-n.z);
            float ring=min(seam((x-.02f)*.76f),abs(x-5.78f));
            float3 base=float3(.85,.84,.76);
            float v=seam(angle*2.85f);
            if(v<.017f||seam(x*1.52f)<.008f)base*=.16f;
            if(ring<.098f){
                base=ring<.043f?float3(.047,.057,.062):float3(.41,.43,.45);
                n=normalize(n+float3(sin(ring*86.f)*.6f,0,0));
            }
            if(abs(angle-.32f)<.22f&&x>3.35f&&x<5.15f){
                if(seam(x*3.37f)<.23f)base=float3(.012,.017,.024);
                if(abs(angle-.53f)<.028f)base=float3(.9,.39,.09);
            }
            float occ=.19f+.81f*smoothstep(2.8f,4.5f,x);
            float cast=smoothstep(-.04f,.04f,p.x+p.y*.83f-1.3f);
            env=paint(base,n,-d,occ,.31f,cast);
            env+=cool*float(x>3.35f&&x<5.15f&&abs(angle-.32f)<.07f&&seam(x*3.37f)<.13f)*.7f;
            blocked=1.f;
        }
    }
    return env;
}
float3 cinema(float2 uv,constant float *scene,texture2d<float> globe){
    constexpr sampler filtered(filter::linear,address::clamp_to_edge);
    float pitch=scene[2],time=scene[12]/60.f;
    float2 xy=uv*float2(1920,1080)-float2(960,502);
    float3 o=float3(scene[19],scene[1],scene[0])-.55f*float3(0,sin(pitch),cos(pitch));
    float3 d=normalize(float3(xy.x,-xy.y,1130));
    d.yz=turn(d.yz,-pitch);
    float2 skyUV=float2(uv.x,d.z<=0.f?0.f:(1042.f-1130.f*d.y/d.z)/2160.f);
    float3 skycol=globe.sample(filtered,skyUV).rgb;
    float2 sun=float2(360,-1130.f*tan(.221f-pitch));
    float2 ray=xy-sun;
    float ds=length(ray);
    float3 gold=float3(1,.56,.24);
    float3 color=skycol*skycol*1.28f;
    color+=gold*(42.f*ink(ds-15.f,2.f)+5.f/(1.f+sq(ds/25.f)));
    float blocked=0.f;
    o.xy=turn(o.xy,.215f);d.xy=turn(d.xy,.215f);
    if(d.z>.001f){
        float2 axis=o.xy-d.xy*(o.z/d.z);
        float bound=length(axis);
        if(bound<29.f+abs(d.x/d.z)*10.f){
            color=wings(o,d,color,time,blocked);
            Contact hit={1e8f,float3(0),0,0};
            shell(hit,o,d,3.36f,4.2f,7.4f,1);
            shell(hit,o,d,2.70f,2.4f,4.2f,2);
            shell(hit,o,d,2.03f,1.62f,2.4f,3);
            shell(hit,o,d,1.56f,.55f,1.65f,4);
            shell(hit,o,d,1.235f,.32f,.59f,5);
            lip(hit,o,d,.955f,1.235f,0.f,5);
            lip(hit,o,d,.972f,1.209f,.09f,5);
            lip(hit,o,d,.949f,1.223f,.205f,5);
            // Through the open collar the cover is recessed behind the docking plane.
            if(hit.part==5&&length(axis)<.955f){
                lip(hit,o,d,.894f,.955f,.225f,6);
                hit.part=6;
            }
            if(hit.part!=0){
                float3 p=o+d*hit.t;
                color=stationHull(p,d,hit,hit.t/1130.f,time);
                blocked=1.f;
            }
            if(-o.z>125.f){
                float flare=exp(-bound*bound/sq(max(1.f,-o.z*.0023f)));
                color+=float3(1,.21,.07)*flare*(1.f+pow(max(0.f,sin(time*2.f)),8.f));
            }
        }
    }
    // Sun visibility from the entrance pupil drives internal reflections and flare.
    float2 sp=o.xy+turn(float2(.319f,.225f),.215f)*(4.2f-o.z);
    float vis=smoothstep(3.22f,3.54f,length(sp))*smoothstep(-.1f,.3f,cos(pitch));
    float occult=ink(box2(abs(sp+turn(float2(.319f,.225f),.215f)*4.6f)-float2(13.19,4.59),float2(6.59,4.05)),.27f);
    vis*=1.f-occult*.96f;
    float streak=exp(-abs(ray.y)*.75f)*exp(-abs(ray.x)/330.f);
    float flare=.48f/(1.f+sq(ds/99.f))+1.6f*streak;
    float dust=pow(grain(int2(uv*float2(1600,900))),96.f);
    color+=gold*vis*flare*(.58f+.48f*dust);
    for(int k=1;k<=4;k++){
        float f=float(k)*.47f;
        float2 diff=xy-sun*(1.f-f);
        float a=length(diff);
        color+=(k%2?cool:gold)*vis*(.026f*exp(-sq(a/(14.f+f*24.f)))+.013f*exp(-abs(a-62.f*f)*.28f));
    }
    float2 edge=uv*2.f-1.f;
    color*=1.f-.24f*dot(edge,edge);
    color+=float3(.002,.006,.012)*smoothstep(.18f,.86f,uv.y);
    // Filmic shoulder, fine grain and the faint reflection of the instrument binnacle.
    float3 mapped=saturate((color*(2.51f*color+.03f))/(color*(2.43f*color+.59f)+.14f));
    float3 film=pow(mapped,float3(.45455f));
    film+=.021f*(grain(int2(xy)+int(time*23.f))-.5f);
    return film;
}
