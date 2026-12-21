// Only this adapter depends on the versioned sherpa-onnx C API.
#include "c-api.h"
#include <sys/resource.h>
#include <string.h>

long peak_kib(void) {
    struct rusage usage;
    if (getrusage(RUSAGE_SELF, &usage)) return -1;
#ifdef __APPLE__
    return usage.ru_maxrss / 1024;
#else
    return usage.ru_maxrss;
#endif
}

const void *load_unified(int threads) {
    SherpaOnnxOnlineRecognizerConfig c = {0};
    c.feat_config.sample_rate = 16000;
    c.feat_config.feature_dim = 80;
    c.model_config.transducer.encoder = "unified/encoder.int8.onnx";
    c.model_config.transducer.decoder = "unified/decoder.int8.onnx";
    c.model_config.transducer.joiner = "unified/joiner.int8.onnx";
    c.model_config.tokens = "unified/tokens.txt";
    c.model_config.provider = "cpu";
    c.model_config.num_threads = threads;
    c.decoding_method = "greedy_search";
    return SherpaOnnxCreateOnlineRecognizer(&c);
}
const void *load_offline(int threads,int unified) {
    SherpaOnnxOfflineRecognizerConfig c = {0};
    c.feat_config.sample_rate = 16000;
    c.feat_config.feature_dim = 80;
    if (unified) {
        c.model_config.transducer.encoder = "offline/encoder.int8.onnx";
        c.model_config.transducer.decoder = "offline/decoder.int8.onnx";
        c.model_config.transducer.joiner = "offline/joiner.int8.onnx";
        c.model_config.tokens = "offline/tokens.txt";
    } else {
        c.model_config.nemo_ctc.model = "model.int8.onnx";
        c.model_config.tokens = "tokens.txt";
    }
    c.model_config.provider = "cpu";
    c.model_config.num_threads = threads;
    c.decoding_method = "greedy_search";
    return SherpaOnnxCreateOfflineRecognizer(&c);
}
void release_model(const void *model,int online) {
    if(online) SherpaOnnxDestroyOnlineRecognizer(model);
    else SherpaOnnxDestroyOfflineRecognizer(model);
}
static int copy_text(char *out,int cap,const char *text) {
    if(!text || strlen(text)>=(size_t)cap) return -1;
    strcpy(out,text);
    return 0;
}
int offline_decode(const void *model,const float *samples,int n,char *out,int cap) {
    const SherpaOnnxOfflineStream *s=SherpaOnnxCreateOfflineStream(model);
    if(!s) return -1;
    SherpaOnnxAcceptWaveformOffline(s,16000,samples,n);
    SherpaOnnxDecodeOfflineStream(model,s);
    const SherpaOnnxOfflineRecognizerResult *r=SherpaOnnxGetOfflineStreamResult(s);
    int status=r ? copy_text(out,cap,r->text) : -1;
    if(r) SherpaOnnxDestroyOfflineRecognizerResult(r);
    SherpaOnnxDestroyOfflineStream(s);
    return status;
}
int unified_decode(const void *model,const float *samples,int n,char *out,int cap,int trace) {
    const SherpaOnnxOnlineStream *s=SherpaOnnxCreateOnlineStream(model);
    if(!s) return -1;
    int status=-1;
    for(int i=0; i<n+8960; i+=8960) {
        if(i<n) {
            int count=n-i<8960?n-i:8960;
            SherpaOnnxOnlineStreamAcceptWaveform(s,16000,samples+i,count);
        } else {
            SherpaOnnxOnlineStreamInputFinished(s);
        }
        while(SherpaOnnxIsOnlineStreamReady(model,s)){
            SherpaOnnxDecodeOnlineStream(model,s);
            const SherpaOnnxOnlineRecognizerResult *r=SherpaOnnxGetOnlineStreamResult(model,s);
            if(!r) goto done;
            status=copy_text(out,cap,r->text);
            SherpaOnnxDestroyOnlineRecognizerResult(r);
            if(status) goto done;
            if(trace && i<n && *out) {
                extern void partial(int,const char *);
                partial(i+8960<n?i+8960:n,out);
            }
        }
    }
done:
    SherpaOnnxDestroyOnlineStream(s);
    return status;
}
