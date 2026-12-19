import runpod
from hosted.audio_jobs import process_audio


def handler(event):
    return process_audio(event["input"])


if __name__ == "__main__":
    runpod.serverless.start({"handler": handler})
