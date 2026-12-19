import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi import FastAPI, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pedalboard.io import AudioFile

ROOT = Path(os.getenv("PROJECTS", "projects")).resolve()
ROOT.mkdir(exist_ok=True)
RATE = 48000
app = FastAPI()
origins = ["http://localhost:5173", "http://127.0.0.1:5173"]
app.add_middleware(
    CORSMiddleware, allow_origins=origins, allow_methods=["*"], allow_headers=["*"]
)
app.add_middleware(
    TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1", "testserver"]
)
pool = ThreadPoolExecutor(1)
jobs = {}


@app.middleware("http")
async def local(request: Request, call_next):
    if request.headers.get("origin") not in [None, *origins]:
        return JSONResponse({"detail": "Local editor only"}, 403)
    return await call_next(request)


def uid():
    return uuid.uuid4().hex


def folder(pid):
    if not re.fullmatch("[a-f0-9]{32}", pid) or not (ROOT / pid).is_dir():
        raise HTTPException(404, "Project not found")
    return ROOT / pid


def save(path, data):
    tmp = path.with_suffix("." + uid())
    tmp.write_text(json.dumps(data, allow_nan=False))
    tmp.replace(path)


@app.get("/projects")
def projects():
    files = sorted(
        ROOT.glob("*/project.json"), key=lambda p: p.stat().st_mtime, reverse=True
    )
    return [
        dict(id=f.parent.name, name=json.loads(f.read_text())["name"]) for f in files
    ]


@app.post("/projects")
def create(data: dict):
    pid = uid()
    for sub in ["assets", "exports"]:
        (ROOT / pid / sub).mkdir(parents=True)
    data["id"] = pid
    save(ROOT / pid / "project.json", data)
    return data


@app.get("/projects/{pid}")
def load(pid: str):
    return json.loads((folder(pid) / "project.json").read_text())


@app.put("/projects/{pid}")
def update(pid: str, data: dict):
    data["id"] = pid
    save(folder(pid) / "project.json", data)
    return {"saved": True}


@app.get("/projects/{pid}/{kind}/{name}")
def download(pid: str, kind: str, name: str):
    if kind not in ("assets", "exports") or not re.fullmatch(
        r"[\w-]+\.(wav|mp3)", name
    ):
        raise HTTPException(404)
    path = folder(pid) / kind / name
    if not path.is_file():
        raise HTTPException(404)
    return FileResponse(path, filename=name if kind == "exports" else None)


def asset(root, path, name):
    info = sf.info(path)
    return dict(
        id=path.stem,
        name=name,
        filePath="assets/" + path.name,
        url=f"http://localhost:8000/projects/{root.name}/assets/{path.name}",
        durationSec=info.duration,
        sampleRate=RATE,
        channels=info.channels,
        peaks=[],
    )


def normalize(root, src, name):
    out = root / "assets" / (uid() + ".wav")
    try:
        with (
            AudioFile(str(src)) as f,
            f.resampled_to(RATE) as reader,
            sf.SoundFile(out, "w", RATE, 2, subtype="FLOAT") as dest,
        ):
            while True:
                x = reader.read(RATE * 5)
                if not x.shape[1]:
                    break
                dest.write(np.broadcast_to(x[:2], (2, x.shape[1])).T)
        if not sf.info(out).frames:
            raise ValueError()
    except Exception:
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-y",
                "-protocol_whitelist",
                "file,pipe",
                "-i",
                str(src),
                "-ar",
                "48000",
                "-ac",
                "2",
                "-c:a",
                "pcm_f32le",
                str(out),
            ],
            check=True,
        )
    return asset(root, out, name)


@app.post("/projects/{pid}/assets")
def upload(pid: str, file: UploadFile):
    root = folder(pid)
    ext = Path(file.filename).suffix.lower()
    if ext not in [".wav", ".flac", ".aif", ".aiff", ".mp3", ".m4a"]:
        raise HTTPException(415)
    with tempfile.NamedTemporaryFile(suffix=ext) as f:
        shutil.copyfileobj(file.file, f)
        f.flush()
        try:
            return normalize(root, f.name, file.filename)
        except Exception:
            raise HTTPException(
                422, "Cannot decode audio. Check the file and FFmpeg installation."
            )


def enqueue(task, *args):
    key = uid()
    state = jobs[key] = {"progress": 0}

    def run():
        try:
            state["progress"] = 5
            result = task(*args, state=state) if task is process else task(*args)
            state.update(result=result, progress=100)
        except Exception as e:
            state.update(error=str(e) or type(e).__name__)

    pool.submit(run)
    return {"jobId": key}


@app.get("/jobs/{key}")
def status(key: str):
    if key not in jobs:
        raise HTTPException(404)
    return jobs[key]


def catalog(scan=False):
    from pedalboard_pluginary.core import PedalboardPluginary, get_cache_path

    Path(get_cache_path("plugins.db")).parent.mkdir(parents=True, exist_ok=True)
    pp = PedalboardPluginary()
    if scan:
        pp.scan()
    return pp.list_plugins()


@app.get("/plugins")
def plugins():
    return catalog()


@app.post("/plugins")
def scan():
    return enqueue(catalog, True)


def process(root, action, data, state):
    with tempfile.TemporaryDirectory() as t:
        result = Path(t) / "result.json"
        with tempfile.TemporaryFile(mode="w+") as log:
            payload = Path(t) / "input.json"
            payload.write_text(json.dumps(data))
            with (
                payload.open() as stream,
                subprocess.Popen(
                    [
                        sys.executable,
                        "-m",
                        "engine.worker",
                        str(root),
                        action,
                        str(result),
                    ],
                    stdin=stream,
                    stdout=subprocess.PIPE,
                    stderr=log,
                    text=True,
                ) as worker,
            ):
                for line in worker.stdout:
                    if line.startswith("PROGRESS "):
                        state["progress"] = int(line.split()[1])
                if worker.wait():
                    log.seek(0)
                    raise RuntimeError(
                        log.read()[-800:]
                        or f"Worker exited with code {worker.returncode}"
                    )
        return json.loads(result.read_text())


@app.post("/projects/{pid}/{action}")
def job(pid: str, action: str, data: dict):
    if action not in ["preview", "master", "stems", "cleanup"]:
        raise HTTPException(404)
    return enqueue(process, folder(pid), action, data)
