#include <metal_stdlib>
using namespace metal;

// Angular sky map, generated once. Keep the noise field in sync with sky.rs.
float grain(int2 p) {
    uint n=uint(p.x)*0x7feb352du ^ uint(p.y)*0x846ca68bu;
    n=(n^(n>>16))*0x85ebca6bu;
    n=(n^(n>>13))*0xc2b2ae35u;
    return float(n^(n>>16))/4294967296.f;
}
float noise2(float2 p) {
    int2 ij=int2(floor(p));
    float2 f=smoothstep(0.f,1.f,fract(p));
    return mix(mix(grain(ij),grain(ij+int2(1,0)),f.x),
               mix(grain(ij+int2(0,1)),grain(ij+1),f.x),f.y);
}
float cloudField(float2 p) {
    float z=0.f, w=.47f;
    for(int i=0;i<8;i++){
        z+=w*noise2(p);
        w*=.55f;
        p=float2(1.65f*p.x+1.24f*p.y,1.65f*p.y-1.24f*p.x);
    }
    return z;
}
kernel void sky(texture2d<float,access::write> plate [[texture(0)]],
                uint2 id [[thread_position_in_grid]]) {
    float x=id.x, y=float(id.y)-540.f;
    float h=y-650.f+.235f*(x-960.f)-.000102f*(x-960.f)*(x-960.f);
    float glare=1.f/(1.f+pow(length(float2(x-1320.f,y-248.f))/66.f,1.68f));
    float g=grain(int2(id))-.5f;
    float3 rgb=float3(.8f,3,8);
    if(h<0.f){
        float star=max(grain(int2(id)+int2(9923,0))-.9989f,0.f)*183000.f;
        rgb+=star+exp(h/40.f)*float3(5,54,125)+exp(h/7.f)*float3(175,172,154);
    }else{
        float z=sqrt(h+5.f), u=x/(70.f+z*3.f);
        float2 uv=float2(u,z*.66f+.15f*u);
        uv+=cloudField(uv*float2(.45f,.35f))*2.f;
        float cloud=cloudField(uv);
        float shade=clamp(.42f+(cloud-cloudField(uv+float2(.042f,-.065f)))*2.5f+cloud*.52f,.15f,1.1f);
        float3 sea=float3(3,42,82)+exp(-abs(x-1560.f)/215.f)*float3(220,193,135)*(.8f+g*.25f);
        float3 lit=mix(sea,shade*float3(210,227,238),saturate((cloud-.395f)*3.9f))*clamp(.9f+x/3300.f-h/900.f,.18f,1.f);
        float fog=exp(-h/55.f);
        rgb=lit*(1.f-fog*.93f)+fog*float3(50,135,215)+exp(-h/6.f)*float3(190,130,75);
    }
    plate.write(float4((rgb+glare*float3(185,111,58)+g*3.f)/255.f,1),id);
}

struct Vertex {packed_float2 p,uv;uint color,kind;float power;};
struct Output {float4 p [[position]];float2 uv;float4 color;uint kind [[flat]];float power;};
vertex Output project(device const Vertex *vertices [[buffer(0)]], uint idx [[vertex_id]]){
    Vertex v=vertices[idx];
    Output o;
    o.p=float4(float2(v.p)/float2(960,-540)+float2(-1,1),0,1);
    o.uv=v.uv;
    o.kind=v.kind;
    o.color=unpack_unorm4x8_to_float(v.color).bgra;
    o.power=v.power;
    return o;
}
float3 apollo(float2,constant float *,texture2d<float>);
float3 cinema(float2,constant float *,texture2d<float>);
fragment float4 shade(Output i [[stage_in]],constant float *scene [[buffer(0)]],texture2d<float> globe [[texture(0)]],
                      texture2d<float> font [[texture(1)]]) {
    constexpr sampler smooth(filter::linear,address::clamp_to_edge);
    float a=i.color.a;
    if(i.kind==1){
        if(scene[27]==2.f)return float4(apollo(i.uv,scene,globe),1);
        return float4(cinema(i.uv,scene,globe),1);
    }
    if(i.kind==2) a*=font.sample(smooth,i.uv).r;
    if(i.kind==3) {
        float f=dot(i.uv,i.uv);
        float k=saturate(1.f-f);
        return float4(i.color.rgb*(i.power*k*k/(1.f+20.f*f)),0);
    }
    if(i.kind==4){
        float r=length(i.uv);
        a*=saturate(.5f+(1.f-r)/max(fwidth(r),.0001f));
    }
    return float4(i.color.rgb*a,a);
}
