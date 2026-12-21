// Local ray coordinates (right, up, forward) and simulation coordinates
// (forward, up, right) differ by a reflection. Do the rotation in sim space.
float3 attitude(float3 ray,constant float *q,bool inverse){
    float3 a=float3(q[1],q[2],q[3])*(inverse?-1.f:1.f);
    float3 v=ray.zyx;
    float3 t=2.f*cross(a,v);
    return (v+q[0]*t+cross(a,t)).zyx;
}
float3 csm(float3 o,float3 d,float3 space,float time){
    Contact h={1.e7f,float3(0),0,0};
    // The probe tip is at z=0. Behind it sit the capture ring,
    // truncated command module cone and cylindrical service module.
    shell(h,o,d,1.94f,3.73f,11.1f,1);
    shell(h,o,d,1.99f,3.62f,3.85f,2);
    shell(h,o,d,.63f,.76f,1.11f,3);
    shell(h,o,d,.515f,.69f,.79f,4);
    shell(h,o,d,.31f,.63f,.77f,5);
    shell(h,o,d,.106f,.22f,.64f,6);
    shell(h,o,d,.069f,.035f,.24f,6);
    shell(h,o,d,.086f,0.f,.077f,7);
    float slope=.50f, intercept=.18f;
    float r=intercept+slope*o.z;
    float a=dot(d.xy,d.xy)-sq(slope*d.z);
    float b=dot(o.xy,d.xy)-r*slope*d.z;
    float c=dot(o.xy,o.xy)-r*r;
    float disc=b*b-a*c;
    if(disc>0.f&&abs(a)>1e-7f){
        float t=(-b-sqrt(disc))/a;
        float3 v=o+t*d;
        if(t>0.f&&t<h.t&&v.z>=.86f&&v.z<3.62f)
            h={t,normalize(float3(normalize(v.xy),-slope)),8,min(v.z-.86f,3.62f-v.z)};
    }
    LM extra={h.t,float3(0),float3(0),0,0};
    // Folded probe braces and four external RCS quads.
    for(int j=0;j<3;j++){
        float phi=.52f+float(j)*PI2/3.f;
        float3 u=float3(cos(phi),sin(phi),0);
        float3 w=float3(-u.y,u.x,0);
        float3 start=.092f*u+float3(0,0,.19);
        float3 axis=normalize(.29f*u+float3(0,0,.46));
        float3 normal=cross(axis,w);
        float t=dot(start-o,normal)/dot(d,normal);
        float3 q=o+t*d-start;
        if(t>0.f&&t<extra.t&&abs(dot(q,w))<.022f&&dot(q,axis)>=0.f&&dot(q,axis)<.55f)
            extra={t,-normal,q,0,1};
    }
    for(int j=0;j<4;j++){
        float phi=.73f+float(j)*PI2/4.f;
        float3 u=float3(cos(phi),sin(phi),0);
        float3 pod=u*2.08f+float3(0,0,4.7);
        block(extra,o,d,pod,float3(.21,.15,.29),phi,1);
        for(int i=-1;i<=1;i+=2){
            float3 q=pod+float3(-u.y,u.x,0)*float(i)*.21f;
            block(extra,o,d,q,float3(.11,.091,.12),phi,2);
            bulb(extra,o,d,q-float3(0,0,.14),float3(.088,.088,.074),4);
        }
        bulb(extra,o,d,pod-float3(0,0,.3),float3(.075),2);
    }
    if(extra.mat!=0)return eagleLight(extra,o,d);
    if(!h.part)return space;
    float3 p=o+h.t*d,n=h.n;
    float dist=length(p.xy);
    float angle=atan2(p.y,p.x), phase=angle/PI2;
    float aa=max(.0002f,h.t/1370.f);
    float3 radial=float3(p.xy/max(dist,.0001f),0);
    float3 dark=float3(.008,.013,.018),metal=float3(.58,.62,.63);
    float3 light=normalize(float3(-.86,.44,.32));
    float3 base=metal,glow=0;
    float polish=.65f;
    if(h.part==8){
        float2 st=float2(phase*56.f,p.z*2.6f);
        float tile=grain(int2(floor(st)));
        float tape=seam(st.x);
        float panel=seam(st.y);
        float line=min(tape*.115f,panel*.33f);
        float strip=floor(phase*56.f);
        float3 tangent=float3(-radial.y,radial.x,0);
        float ripple=noise2(float2(phase*490.f,p.z*29.f))-.5f;
        n=normalize(n+tangent*(.14f*(tile-.5f)+ripple*.13f)+float3(0,0,ripple*.093f));
        base*=.72f+.43f*tile;
        base*=1.f-.48f*ink(line-.002f,aa*.52f);
        if(p.z<1.31f||p.z>3.45f)base*=.17f;
        if(abs(p.z-1.225f)<.018f||abs(p.z-3.49f)<.016f)base=float3(.84,.47,.15);
        // Recessed triangular rendezvous windows and ablative hatch surround.
        float2 window=float2(abs(angle-1.57f)-.54f,p.z-2.24f);
        float edge=box2(window,float2(.145f+.079f*window.y,.37f));
        if(edge<.09f)base=dark;
        if(abs(edge-.052f)<.016f)base=metal;
        if(edge<0.f){
            base=float3(.002,.017,.034);
            glow=float3(.09,.24,.34)*smoothstep(.23f,-.25f,window.y);
            polish=.06f;
        }
        float hatch=box2(float2((angle-1.57f)*1.25f,p.z-2.68f),float2(.38,.46));
        if(abs(hatch)<.022f)base=dark;
        if(abs(hatch)<.045f&&seam(p.z*14.f)<.115f)base=dark;
        if(p.z>3.21f&&seam(phase*12.f)<.034f)base=dark;
        if(p.z<1.5f&&seam(phase*6.f)<.085f)base=dark;
    }else{
        if(h.part==3||h.part==5)base=dark;
        if(h.part==4){
            base=metal*(.34f+.52f*abs(cos(angle*18.f)));
            if(dist<.45f)base=dark;
            if(dist<.407f)base=metal*.46f;
            if(dist<.37f)base=dark;
            if(seam(phase*12.f)<.1f&&dist>.455f)base=float3(.78,.48,.16);
            if(abs(dist-.48f)<.008f&&seam(phase*24.f)<.088f)base=dark;
        }
        if(h.part==6&&seam(p.z*14.f)<.11f)base=dark;
        if(h.part==7)base=dist<.04f?dark:metal;
        n=normalize(n+radial*.71f*exp(-h.edge*64.f));
    }
    float3 refl=reflect(d,n);
    float sun=saturate(dot(light,n));
    float rim=pow(1.f-saturate(dot(-d,n)),3.f);
    float spec=pow(saturate(dot(refl,light)),84.f);
    float3 silver=base*(float3(.043,.051,.062)+float3(.29,.36,.45)*saturate(-n.y)+sun*float3(2.7,2.31,1.94));
    silver+=polish*(spec*float3(9,6,4)+float3(.52,.59,.71)*smoothstep(.18f,.21f,-refl.y)*.66f);
    silver+=float3(.7,.83,1)*exp(-abs(refl.y+.19f)*36.f)*polish;
    return silver+glow+rim*.042f;
}

float3 overhead(float2 uv){
    float2 p=uv*float2(1920,1080);
    float2 q=abs(p-float2(960,452));
    float k=max(max(q.x-684.f,q.y-407.f),(.75f*q.x+q.y-824.f)*.8f);
    if(k<0.f)return float3(-1);
    float light=.14f+.52f*exp(-length((p-float2(80,65))*.0025f));
    float3 casing=float3(.71,.78,.69)*light;
    float dust=.036f*(grain(int2(p))-.5f)+.016f*(noise2(p*.18f)-.5f);
    if(k<58.f){
        casing*=.22f+.52f*smoothstep(21.f,46.f,k);
        casing+=light*(.67f*exp(-abs(k-4.f))+.33f*exp(-abs(k-17.f)*.48f));
        if(abs(k-37.f)<9.f)casing+=screw(float2(k-37.f,seam(q.y/79.f)*79.f));
    }else if(p.y>882.f){
        casing*=.53f;
        casing+=.07f*exp(-abs(p.y-906.f)*.27f);
    }else if(q.x>765.f){
        float2 pos=float2(q.x-841.f,seam(q.y/81.f)*81.f);
        float outline=box2(pos,float2(32,26));
        casing*=.28f+.42f*smoothstep(-2.f,4.f,outline);
        casing+=.22f*exp(-abs(outline-3.f));
        if(length(pos)<15.f)casing=float3(.93,.58,.23)*exp(-abs(length(pos)-9.f)*.37f);
    }
    return max(0.f,casing+dust);
}
