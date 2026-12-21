#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include <SDL3/SDL.h>
#include <stdatomic.h>

// All GPU objects belong to the host. No guest buffers or shader source enter this API.
static id<MTLDevice> device;
static id<MTLCommandQueue> queue;
static id<MTLTexture> sky, glyphs, target, aa;
static id<MTLRenderPipelineState> pipeline;
static id<MTLBuffer> buffers[3];
static SDL_MetalView view;
static CAMetalLayer *layer;
static dispatch_semaphore_t slots;
static unsigned frame;
static id<MTLComputePipelineState> baker,moon;
static int lunar=-1;
static atomic_uint_fast64_t lastGPU;

static id<MTLTexture> texture(MTLPixelFormat fmt, int w,int h, MTLTextureUsage usage,int samples) {
    MTLTextureDescriptor *t=[MTLTextureDescriptor texture2DDescriptorWithPixelFormat:fmt width:w height:h mipmapped:NO];
    t.usage=usage;
    if(samples>1) {
        t.textureType=MTLTextureType2DMultisample;
        t.sampleCount=samples;
        t.storageMode=[device supportsFamily:MTLGPUFamilyApple1]?MTLStorageModeMemoryless:MTLStorageModePrivate;
    }
    return [device newTextureWithDescriptor:t];
}
void metal_stop(void){
    if(slots) for(int i=0;i<3;i++)dispatch_semaphore_wait(slots,DISPATCH_TIME_FOREVER);
    if(slots) for(int i=0;i<3;i++)dispatch_semaphore_signal(slots);
    for(int i=0;i<3;i++)buffers[i]=nil;
    if(view)SDL_Metal_DestroyView(view);
    baker=nil;moon=nil;lunar=-1;view=NULL;layer=nil;queue=nil;sky=nil;glyphs=nil;target=nil;aa=nil;pipeline=nil;device=nil;slots=nil;
}
int metal_start(SDL_Window *window,const char *code){
    @autoreleasepool{
        device=MTLCreateSystemDefaultDevice();
        if(!device)return 0;
        queue=[device newCommandQueue];
        NSError *err=nil;
        id<MTLLibrary> lib=[device newLibraryWithSource:[NSString stringWithUTF8String:code] options:nil error:&err];
        if(!lib){NSLog(@"Shader compile failed %@",err);return 0;}
        baker=[device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"sky"] error:&err];
        if(!baker){NSLog(@"Sky pipeline failed %@",err);return 0;}
        sky=texture(MTLPixelFormatRGBA8Unorm,1920,2160,MTLTextureUsageShaderRead|MTLTextureUsageShaderWrite,1);
        if(!sky||!queue)return 0;
        moon=[device newComputePipelineStateWithFunction:[lib newFunctionWithName:@"regolith"] error:&err];
        if(!moon)return 0;
        MTLRenderPipelineDescriptor *desc=[MTLRenderPipelineDescriptor new];
        desc.vertexFunction=[lib newFunctionWithName:@"project"];
        desc.fragmentFunction=[lib newFunctionWithName:@"shade"];
        desc.rasterSampleCount=4;
        MTLRenderPipelineColorAttachmentDescriptor *color=desc.colorAttachments[0];
        color.pixelFormat=MTLPixelFormatBGRA8Unorm;
        color.blendingEnabled=YES;
        color.sourceRGBBlendFactor=MTLBlendFactorOne;
        color.destinationRGBBlendFactor=MTLBlendFactorOneMinusSourceAlpha;
        color.sourceAlphaBlendFactor=MTLBlendFactorOne;
        color.destinationAlphaBlendFactor=MTLBlendFactorOneMinusSourceAlpha;
        pipeline=[device newRenderPipelineStateWithDescriptor:desc error:&err];
        if(!pipeline){NSLog(@"Scene pipeline failed %@",err);return 0;}
        if(window){
            view=SDL_Metal_CreateView(window);
            if(!view)return 0;
            layer=(__bridge CAMetalLayer *)SDL_Metal_GetLayer(view);
            if(!layer)return 0;
            layer.device=device;layer.pixelFormat=color.pixelFormat;
        }else{
            target=texture(color.pixelFormat,1920,1080,MTLTextureUsageRenderTarget,1);
            if(!target)return 0;
        }
        slots=dispatch_semaphore_create(3);
        fprintf(stderr,"Metal on %s, %s\n",device.name.UTF8String,window?"window":"offscreen");
        return 1;
    }
}
uint64_t metal_bytes(void){return device.currentAllocatedSize;}
uint64_t metal_time(void){return atomic_load(&lastGPU);}
int metal_prepare(int which){@autoreleasepool{
        if(lunar!=which){
        id<MTLCommandBuffer> cb=[queue commandBuffer];
        id<MTLComputeCommandEncoder> encoder=[cb computeCommandEncoder];
        [encoder setComputePipelineState:(which?moon:baker)];[encoder setTexture:sky atIndex:0];
        [encoder dispatchThreads:MTLSizeMake(1920,2160,1) threadsPerThreadgroup:MTLSizeMake(16,16,1)];
        [encoder endEncoding];[cb commit];[cb waitUntilCompleted];
        if(cb.status!=MTLCommandBufferStatusCompleted)return 0;
        lunar=which;
        }
 return 1;}}
int metal_submit(const void *data,size_t count,const void *atlas,const float *scene){
    @autoreleasepool{
        int which=scene[27]==2.f;
        if(lunar!=which&&!metal_prepare(which))return 0;
        id<CAMetalDrawable> drawable=layer?[layer nextDrawable]:nil;
        id<MTLTexture> dst=drawable?drawable.texture:target;
        if(!dst)return 1; // minimized
        NSUInteger w=dst.width,h=dst.height;
        if(!aa||aa.width!=w||aa.height!=h)aa=texture(dst.pixelFormat,w,h,MTLTextureUsageRenderTarget,4);
        if(atlas){
            glyphs=texture(MTLPixelFormatR8Unorm,1024,1024,MTLTextureUsageShaderRead,1);
            [glyphs replaceRegion:MTLRegionMake2D(0,0,1024,1024) mipmapLevel:0 withBytes:atlas bytesPerRow:1024];
        }
        if(!glyphs||!aa)return 0;
        dispatch_semaphore_wait(slots,DISPATCH_TIME_FOREVER);
        int i=frame++%3;
        uint64_t seq=frame;
        size_t size=count*28;
        if(buffers[i].length<size)buffers[i]=[device newBufferWithLength:MAX(size,1024*1024) options:MTLResourceStorageModeShared];
        if(!buffers[i]){dispatch_semaphore_signal(slots);return 0;}
        memcpy(buffers[i].contents,data,size);
        MTLRenderPassDescriptor *pass=[MTLRenderPassDescriptor renderPassDescriptor];
        MTLRenderPassColorAttachmentDescriptor *a=pass.colorAttachments[0];
        a.texture=aa;a.resolveTexture=dst;a.loadAction=MTLLoadActionClear;
        a.clearColor=MTLClearColorMake(0,0,0,1);a.storeAction=MTLStoreActionMultisampleResolve;
        id<MTLCommandBuffer> cb=[queue commandBuffer];
        if(!cb){dispatch_semaphore_signal(slots);return 0;}
        id<MTLRenderCommandEncoder> enc=[cb renderCommandEncoderWithDescriptor:pass];
        double scale=MIN(w/1920.,h/1080.);
        MTLViewport vp={(w-1920*scale)/2,(h-1080*scale)/2,1920*scale,1080*scale,0,1};
        [enc setViewport:vp];
        [enc setScissorRect:(MTLScissorRect){vp.originX,vp.originY,vp.width,vp.height}];
        [enc setRenderPipelineState:pipeline];
        [enc setVertexBuffer:buffers[i] offset:0 atIndex:0];
        [enc setFragmentBytes:scene length:192 atIndex:0];
        [enc setFragmentTexture:sky atIndex:0];[enc setFragmentTexture:glyphs atIndex:1];
        [enc drawPrimitives:MTLPrimitiveTypeTriangle vertexStart:0 vertexCount:count];
        [enc endEncoding];
        if(drawable)[cb presentDrawable:drawable];
        [cb addCompletedHandler:^(id<MTLCommandBuffer> done){
            if(done.error)NSLog(@"Metal submission failed %@",done.error);
            atomic_store(&lastGPU,(seq<<32)|MIN(UINT32_MAX,(uint64_t)(1e9*(done.GPUEndTime-done.GPUStartTime))));
            dispatch_semaphore_signal(slots);
        }];
        [cb commit];
        return 1;
    }
}
void metal_read(void *out){
    @autoreleasepool{
        for(int i=0;i<3;i++)dispatch_semaphore_wait(slots,DISPATCH_TIME_FOREVER);
        [target getBytes:out bytesPerRow:7680 fromRegion:MTLRegionMake2D(0,0,1920,1080) mipmapLevel:0];
        for(int i=0;i<3;i++)dispatch_semaphore_signal(slots);
    }
}
