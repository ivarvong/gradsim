// The host opens the microphone only for an explicitly requested utterance.
#include <SDL3/SDL.h>
#include <poll.h>
#include <unistd.h>
#include <stdio.h>

int capture(float *pcm, int samples) {
    if (!SDL_Init(SDL_INIT_AUDIO)) {
        fprintf(stderr, "%s\n", SDL_GetError());
        return -1;
    }
    SDL_AudioSpec fmt = {.format=SDL_AUDIO_F32,.channels=1,.freq=16000};
    SDL_AudioStream *s = SDL_OpenAudioDeviceStream(
        SDL_AUDIO_DEVICE_DEFAULT_RECORDING, &fmt, NULL, NULL);
    int bytes = -1;
    if (!s || !SDL_ResumeAudioStreamDevice(s)) goto done;
    fprintf(stderr, "Listening locally. Enter stops recording (10s maximum).\n");
    struct pollfd input = {.fd=0,.events=POLLIN};
    int ready = poll(&input, 1, 10000);
    SDL_PauseAudioStreamDevice(s);
    if (ready < 0) goto done;
    if (ready > 0) { char c; while (read(0, &c, 1) == 1 && c != '\n') {} }
    SDL_FlushAudioStream(s);
    bytes = SDL_GetAudioStreamData(s, pcm, samples * (int)sizeof(float));
done:
    if (bytes < 0) fprintf(stderr, "%s\n", SDL_GetError());
    if (s) SDL_DestroyAudioStream(s);
    SDL_Quit();
    return bytes < 0 ? -1 : bytes / (int)sizeof(float);
}
