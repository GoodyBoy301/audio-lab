import os
from pathlib import Path

import modal

root = Path(__file__).resolve().parent
app = modal.App("overdub-audio")
audio_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg", "git", "libsndfile1", "libgomp1", "build-essential")
    .workdir("/app")
    .add_local_file(root / "engine/requirements.txt", "/app/engine/requirements.txt", copy=True)
    .add_local_file(root / "engine/ai.txt", "/app/engine/ai.txt", copy=True)
    .run_commands("pip install -r /app/engine/ai.txt boto3")
    .add_local_dir(root / "engine", "/app/engine", ignore=["__pycache__", "*.pyc"])
    .add_local_dir(root / "hosted", "/app/hosted", ignore=["__pycache__", "*.pyc"])
    .add_local_dir(root / "web/public", "/app/web/public")
)


@app.function(image=audio_image, gpu=os.getenv("OVERDUB_MODAL_GPU") or None, cpu=4, memory=8192, timeout=3600, scaledown_window=5)
def separate(payload):
    from hosted.audio_jobs import process_audio

    return process_audio(payload)


@app.function(image=audio_image, memory=4096, timeout=1800, scaledown_window=5)
def process(payload):
    from hosted.audio_jobs import process_audio

    return process_audio(payload)


@app.function(image=modal.Image.debian_slim().pip_install("fastapi"), scaledown_window=5)
@modal.asgi_app(requires_proxy_auth=True)
def api():
    from fastapi import FastAPI

    web = FastAPI()

    @web.post("/run")
    def submit(body: dict):
        payload = body["input"]
        fn = separate if payload["action"] in ("stems", "cleanup") else process
        return {"id": fn.spawn(payload).object_id, "status": "IN_QUEUE"}

    @web.get("/status/{job_id}")
    def status(job_id: str):
        try:
            result = modal.FunctionCall.from_id(job_id).get(timeout=0)
        except (TimeoutError, modal.exception.TimeoutError):
            return {"status": "IN_PROGRESS"}
        except Exception:
            return {"status": "FAILED", "error": "Audio processing failed. See the Modal job logs."}
        return {"status": "COMPLETED", "output": result}

    return web
