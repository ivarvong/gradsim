#include <stdlib.h>
#include <SDL3/SDL.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>

static SDL_Window *window;
static SDL_Renderer *renderer;
static SDL_Texture *screen;
static SDL_Gamepad *pads[2];
static SDL_AudioStream *audio;
static int fullscreen;

#ifdef __APPLE__
extern int metal_start(SDL_Window *,const char *);
extern void metal_stop(void);
static int using_metal;
#endif
int start(const char *title,int width,const char *shader) {
    SDL_SetHint(SDL_HINT_JOYSTICK_HIDAPI_COMBINE_JOY_CONS, "1");
    if (!SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD))return 0;
    SDL_WindowFlags flags=SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY;
#ifdef __APPLE__
    if(shader && SDL_getenv("REOHM_OFFSCREEN") && strcmp(SDL_GetCurrentVideoDriver(),"dummy")==0) {
        if(!metal_start(NULL,shader)){metal_stop();return 0;}
        using_metal=1;
        goto audio_init;
    }
    if(shader && strcmp(SDL_GetCurrentVideoDriver(),"cocoa")==0) {
        window=SDL_CreateWindow(title,1280,720,flags|SDL_WINDOW_METAL);
        if(window&&metal_start(window,shader)){
            using_metal=1;
            goto audio_init;
        }
        metal_stop();
        if(window)SDL_DestroyWindow(window);
        window=NULL;
    }
#endif
    if (!SDL_CreateWindowAndRenderer(title,1280,720,flags,&window,&renderer) ||
        !(screen=SDL_CreateTexture(renderer, SDL_PIXELFORMAT_XRGB8888, SDL_TEXTUREACCESS_STREAMING,width,width*9/16))) {
        fprintf(stderr,"%s\n", SDL_GetError());
        return 0;
    }
    SDL_SetRenderLogicalPresentation(renderer,width,width*9/16,SDL_LOGICAL_PRESENTATION_LETTERBOX);
    SDL_SetTextureScaleMode(screen,width==640 ? SDL_SCALEMODE_NEAREST : SDL_SCALEMODE_LINEAR);
audio_init:;
    SDL_AudioSpec spec={.format=SDL_AUDIO_F32,.channels=1,.freq=48000};
    if (SDL_InitSubSystem(SDL_INIT_AUDIO)) {
        audio=SDL_OpenAudioDeviceStream(SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK,&spec,NULL,NULL);
        if (audio) SDL_ResumeAudioStreamDevice(audio);
    }
#ifdef __APPLE__
    if(using_metal)return 2;
#endif
    return 1;
}
static int axis(SDL_Gamepad *pad,int id,int keyboard) {
    int n=pad ? SDL_GetGamepadAxis(pad,id)/260 : 0;
    if (keyboard) return keyboard*127;
    return abs(n)>27?n:0;
}
int controls(uint32_t *sticks, int duo,int lunar) {
    SDL_Event e;
    int flags=0;
    while(SDL_PollEvent(&e)){
        if(e.type==SDL_EVENT_QUIT) return -1;
        if(e.type==SDL_EVENT_WINDOW_FOCUS_LOST) flags|=8;
        if(e.type==SDL_EVENT_GAMEPAD_ADDED){
            for(int i=0;i<2;i++) if(!pads[i]){
                pads[i]=SDL_OpenGamepad(e.gdevice.which);
                break;
            }
        }
        for(int i=0;i<2;i++){
            if(!pads[i]) continue;
            SDL_JoystickID id=SDL_GetGamepadID(pads[i]);
            if(e.type==SDL_EVENT_GAMEPAD_REMOVED && id==e.gdevice.which){
                SDL_CloseGamepad(pads[i]);pads[i]=NULL;flags|=8;
            }
            if(e.type==SDL_EVENT_GAMEPAD_BUTTON_DOWN && id==e.gbutton.which){
                int slot=(duo && !pads[1])?1:i;
                switch(e.gbutton.button){
                case SDL_GAMEPAD_BUTTON_EAST: case SDL_GAMEPAD_BUTTON_SOUTH: flags|=i?32:1;break;
                case SDL_GAMEPAD_BUTTON_START:flags|=2;break;
                case SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER:flags|=4<<(slot*8);break;
                case SDL_GAMEPAD_BUTTON_LEFT_SHOULDER:flags|=64<<(slot*8);break;
                case SDL_GAMEPAD_BUTTON_BACK:flags|=16;break;
                }
            }
        }
        if(e.type==SDL_EVENT_KEY_DOWN && !e.key.repeat){
            switch(e.key.key){
            case SDLK_Q:return -1;
            case SDLK_V:flags|=65536;break;
            case SDLK_F:fullscreen=!fullscreen; SDL_SetWindowFullscreen(window,fullscreen);break;
            case SDLK_RETURN:flags|=1;break;
            case SDLK_ESCAPE:case SDLK_P:flags|=2;break;
            case SDLK_1:if(!lunar)flags|=128;break;
            case SDLK_B:flags|=64;break;
            case SDLK_2:flags|=32;break;
            case SDLK_RSHIFT:flags|=4<<8;break;
            case SDLK_SPACE:flags|=4;break;
            case SDLK_TAB:flags|=16;break;
            }
        }
    }
    const bool *k=SDL_GetKeyboardState(NULL);
    int keys[2][4]={{k[SDL_SCANCODE_D]-k[SDL_SCANCODE_A],k[SDL_SCANCODE_S]-k[SDL_SCANCODE_W],
        k[SDL_SCANCODE_RIGHT]-k[SDL_SCANCODE_LEFT],k[SDL_SCANCODE_DOWN]-k[SDL_SCANCODE_UP]},
        {k[SDL_SCANCODE_L]-k[SDL_SCANCODE_J],k[SDL_SCANCODE_K]-k[SDL_SCANCODE_I],0,k[SDL_SCANCODE_O]-k[SDL_SCANCODE_U]}};
    for(int p=0;p<2;p++){
        SDL_Gamepad *pad=(duo && !pads[1])?(p?pads[0]:NULL):pads[p];
        if(lunar&&p)keys[p][2]=k[SDL_SCANCODE_M]-k[SDL_SCANCODE_N];
        sticks[p]=0;
        for(int i=0;i<4;i++) sticks[p]|=(uint32_t)(uint8_t)axis(pad,i,keys[p][i])<<(8*i);
        if(lunar){
            int yaw=p?k[SDL_SCANCODE_8]-k[SDL_SCANCODE_7]:k[SDL_SCANCODE_T]-k[SDL_SCANCODE_R];
            int roll=p?k[SDL_SCANCODE_0]-k[SDL_SCANCODE_9]:k[SDL_SCANCODE_X]-k[SDL_SCANCODE_Z];
            if(pad&&!yaw)yaw=SDL_GetGamepadButton(pad,SDL_GAMEPAD_BUTTON_DPAD_RIGHT)-SDL_GetGamepadButton(pad,SDL_GAMEPAD_BUTTON_DPAD_LEFT);
            if(pad&&!roll)roll=SDL_GetGamepadButton(pad,SDL_GAMEPAD_BUTTON_DPAD_UP)-SDL_GetGamepadButton(pad,SDL_GAMEPAD_BUTTON_DPAD_DOWN);
            if(yaw||roll){
                int pitch=(int8_t)(sticks[p]>>16);
                int rot=13+(pitch<0)-(pitch>0)+3*yaw+9*roll;
                sticks[p]=(sticks[p]&0xff00ffffu)|((uint32_t)rot<<16);
                flags|=128<<(8*p);
            }
        }
    }
    return flags;
}
void present(const uint32_t *pixels,int sound,int width){
    SDL_UpdateTexture(screen,NULL,pixels,width*4);
    SDL_RenderClear(renderer);
    SDL_RenderTexture(renderer,screen,NULL,NULL);
    SDL_RenderPresent(renderer);
    if(audio && sound && SDL_GetAudioStreamQueued(audio)<24000){
        float buf[6400],phase=0;
        int n=sound==1?1800:sound==2?3200:6400;
        float hz=sound==1?950:sound==2?230:sound==3?130:360;
        for(int i=0;i<n;i++){
            float t=(float)i/n;
            phase+=hz*0.0001309f*(sound==4?1+2*t:1-.85f*t);
            buf[i]=.14f*(1-t)*sinf(phase);
        }
        SDL_PutAudioStreamData(audio,buf,n*sizeof(float));
    }
}
void finish(void){
#ifdef __APPLE__
    if(using_metal)metal_stop();
#endif
    SDL_Quit();
}

void cabin_audio(const float *block){
    if(audio && SDL_GetAudioStreamQueued(audio)<24000)
        SDL_PutAudioStreamData(audio,block,800*sizeof(float));
}

#ifdef __APPLE__
#include <mach/mach.h>
#include <sys/resource.h>
void memory_sample(uint64_t *rss, uint64_t *peak, uint64_t *footprint) {
    task_vm_info_data_t vm;
    mach_msg_type_number_t count=TASK_VM_INFO_COUNT;
    if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&vm, &count)==KERN_SUCCESS) {
        *rss=vm.resident_size;
        if (count>=TASK_VM_INFO_REV1_COUNT) *footprint=vm.phys_footprint;
    }
    struct rusage usage;
    if (getrusage(RUSAGE_SELF,&usage)==0) *peak=usage.ru_maxrss;
}
#endif
