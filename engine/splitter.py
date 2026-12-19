"""Local stem splitter. Only immutable audio and model identifiers key the cache."""

import hashlib
import shutil
from pathlib import Path
from contextlib import ExitStack
import numpy as np
import soundfile as sf
from scipy.signal import resample_poly
from .app import RATE, asset

PARTS = {
    "Lead Vocals": ("vocals",),
    "Backing Vocals": ("vocals",),
    "Drums": ("drums",),
    "Bass": ("bass",),
    "Guitar": ("ac_guitar", "e_guitar"),
    "Keyboard": ("piano",),
    "Percussion": ("pitched_perc",),
    "Strings": ("strings", "sitar"),
    "Synth": ("keys",),
    "FX": ("sfx",),
    "Brass": ("wind",),
    "Woodwinds": ("wind",),
}
MODELS = {
    "deformer_s.pt": (
        "facebook/DeFormer/resolve/5e8783ca563f997dc697bc10c0241a1e42d63ee7",
        "b29e871046261030f0d8a589d7d5f6db57b5779897cd9c0c4ede0c9f18dd2718",
    ),
    "yamnet.onnx": (
        "zeropointnine/yamnet-onnx/resolve/main",
        "1510041dce24a2e9e84ec546807ac408ae496da6d1ed41bc3ccba649623f8e19",
    ),
}


def weights(name):
    import requests

    repo, digest = MODELS[name]
    path = Path("models") / name
    path.parent.mkdir(exist_ok=True)
    if not path.exists():
        tmp = path.with_suffix(".download")
        with requests.get(
            f"https://huggingface.co/{repo}/{name}", stream=True, timeout=90
        ) as r:
            r.raise_for_status()
            with tmp.open("wb") as f:
                for chunk in r.iter_content(1024 * 1024):
                    f.write(chunk)
        with tmp.open("rb") as f:
            if hashlib.file_digest(f, "sha256").hexdigest() != digest:
                raise ValueError("Model checksum failed: " + name)
        tmp.replace(path)
    return path


def wind_parts(x):
    """Soft time masks from AudioSet instrument scores. Simultaneous winds can bleed."""
    import onnxruntime as ort

    net = ort.InferenceSession(
        str(weights("yamnet.onnx")), providers=["CPUExecutionProvider"]
    )
    mono = resample_poly(x.mean(1), 1, 3)
    mono = mono / max(float(abs(mono).max()), 1e-6) * 0.8
    scores = net.run(
        ["output_0"], {"waveform": np.pad(mono, (0, max(0, 16000 - len(mono))))}
    )[0]
    brass = scores[:, 180:184].max(1)
    wood = scores[:, 190:194].max(1)
    ratio = (brass**2 + 1e-10) / (brass**2 + wood**2 + 2e-10)
    mask = np.interp(
        np.arange(len(x)), (np.arange(len(ratio)) + 1) * 0.48 * RATE, ratio
    ).astype("float32")
    horns = x * mask[:, None]
    return {"Brass": horns, "Woodwinds": x - horns}


def voice_parts(x, tmp):
    from audio_separator.separator import Separator

    sep = Separator(
        model_file_dir=str(Path("models").resolve()),
        output_dir=str(tmp),
        use_soundfile=True,
    )
    if sep.torch_device.type == "mps":
        sep.torch_device = sep.torch_device_cpu
        sep.onnx_execution_provider = ["CPUExecutionProvider"]
    sep.load_model("UVR_MDXNET_KARA_2.onnx")
    peak = max(float(abs(x).max()), 1e-6)
    stems = sep.separate_numpy(x / peak, RATE)
    lead = next(
        v
        for k, v in stems.items()
        if k.lower() in ("vocals", "lead vocals", "lead_vocals")
    )
    lead = resample_poly(lead, 160, 147, axis=0)[: len(x)] * peak
    lead = np.pad(lead, ((0, len(x) - len(lead)), (0, 0)))
    return {"Lead Vocals": lead, "Backing Vocals": x - lead}


def separate_windows(src, start, length, required, files, progress):
    from .families import load, window
    import torch

    model = load(weights("deformer_s.pt"))
    # Windows are aligned to the session clock. Keep only the crossfade in RAM.
    size = 4 * RATE
    overlap = RATE
    previous = {}
    for offset in range(0, length, size - overlap):
        n = min(size, length - offset)
        x, _ = sf.read(
            src, start=start + offset, frames=n, dtype="float32", always_2d=True
        )
        x = resample_poly(np.pad(x, ((0, size - len(x)), (0, 0))), 147, 160, axis=0)
        parts = window(model, torch.from_numpy(x.T.copy()), required)
        last = offset + n == length
        for name, values in parts.items():
            block = resample_poly(values.T, 160, 147, axis=0)[:n]
            if not np.isfinite(block).all():
                raise ValueError("Separation produced invalid audio")
            if offset:
                weight = (
                    np.sin(np.linspace(0, np.pi / 2, overlap, dtype="float32"))[:, None]
                    ** 2
                )
                block[:overlap] = (
                    previous[name] * (1 - weight) + block[:overlap] * weight
                )
            files[name].write(block if last else block[:-overlap])
            if not last:
                previous[name] = block[-overlap:].copy()
        progress(10 + round(65 * (offset + n) / length))
        if last:
            break


def split(root, tmp, src, c, selection, progress):
    start = round(c["offsetSec"] * RATE)
    length = min(round(c["durationSec"] * RATE), sf.info(src).frames - start)
    if start < 0 or length <= 0:
        raise ValueError("Choose a nonempty clip")
    if not selection or not set(selection) <= PARTS.keys():
        raise ValueError("Select valid stem types")
    paths = {}
    for name in PARTS:
        if name in selection:
            key = hashlib.sha256(
                f"family-v1:{src.stem}:{start}:{length}:{name}".encode()
            ).hexdigest()[:32]
            paths[name] = root / "assets" / (key + ".wav")
    missing = [k for k, v in paths.items() if not v.exists()]
    if missing:
        required = {s for name in missing for s in PARTS[name]}
        if (
            shutil.disk_usage(root).free
            < (len(required) + len(missing)) * length * 8 + 512 * 1024**2
        ):
            raise ValueError("Low disk space. Select fewer parts or shorten the clip.")
        with ExitStack() as stack:
            files = {
                k: stack.enter_context(
                    sf.SoundFile(tmp / (k + ".wav"), "w", RATE, 2, subtype="FLOAT")
                )
                for k in required
            }
            separate_windows(src, start, length, required, files, progress)

        def read(k):
            return sf.read(tmp / (k + ".wav"), dtype="float32")[0]

        def save(name, x):
            if name not in missing:
                return
            if len(x) != length or not np.isfinite(x).all():
                raise ValueError("Invalid " + name + " output")
            path = paths[name]
            staging = path.with_suffix(".part.wav")
            sf.write(staging, x, RATE, subtype="FLOAT")
            staging.replace(path)

        for name in missing:
            if PARTS[name][0] not in ("wind", "vocals"):
                save(name, sum(read(k) for k in PARTS[name]))
        progress(80)
        if "wind" in required:
            for name, x in wind_parts(read("wind")).items():
                save(name, x)
        progress(85)
        if "vocals" in required:
            for name, x in voice_parts(read("vocals"), tmp).items():
                save(name, x)
    return [asset(root, path, name) for name, path in paths.items()]
