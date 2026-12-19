import json
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
import pedalboard as pb
import pyloudnorm as pyln
import soundfile as sf
from scipy.ndimage import maximum_filter1d
from scipy.signal import resample_poly, oaconvolve

from .app import RATE as R
from .app import catalog, normalize, uid


def progress(value):
    if __name__ == "__main__":
        print("PROGRESS", value, flush=True)


def samples(s):
    return round(s * R)


def gain(db):
    return 0 if db <= -80 else 10 ** (db / 20)


def source(root, key):
    if not re.fullmatch("[a-f0-9]{32}", key):
        raise ValueError("Invalid asset")
    return root / "assets" / (key + ".wav")


def ai(root, tmp, data, cleanup):
    c = data["clip"]
    path = source(root, c["assetId"])
    if not cleanup and data["mode"] == "families":
        from .splitter import split

        return split(root, tmp, path, c, data["parts"], progress)
    from audio_separator.separator import Separator

    if not cleanup:
        x, _ = sf.read(
            path, start=samples(c["offsetSec"]), frames=samples(c["durationSec"])
        )
        path = tmp / "region.wav"
        sf.write(path, x, R, subtype="FLOAT")
    presets = {"clean_inst": "instrumental_clean", "karaoke": "karaoke"}
    models = {
        "6stem": "htdemucs_6s.yaml",
        "2stem": "UVR-MDX-NET-Inst_HQ_3.onnx",
        "4stem": "htdemucs.yaml",
        "dereverb": "dereverb_mel_band_roformer_anvuew_sdr_19.1729.ckpt",
        "denoise": "denoise_mel_band_roformer_aufr33_sdr_27.9959.ckpt",
    }
    modes = ["dereverb", "denoise"] if data["mode"] == "both" else [data["mode"]]
    for index, mode in enumerate(modes):
        progress(12 + index * 40)
        sep = Separator(
            model_file_dir=str(Path("models").resolve()),
            output_dir=str(tmp),
            output_format="WAV",
            use_soundfile=True,
            ensemble_preset=presets.get(mode),
        )
        # Avoid Core ML graph compilation and its memory spike for the small MDX split.
        if mode == "2stem" and sep.torch_device.type == "mps":
            sep.torch_device = sep.torch_device_cpu
            sep.onnx_execution_provider = ["CPUExecutionProvider"]
        if mode in presets:
            sep.load_model()
        else:
            sep.load_model(models[mode])
        progress(28 + index * 40)
        outputs = {}
        for filename in sep.separate(str(path)):
            f = tmp / Path(filename).name
            label = re.findall(r"\(([^()]+)\)", f.stem)[-1]
            outputs[label] = f
        if cleanup:
            path = next(
                (
                    v
                    for k, v in outputs.items()
                    if k.lower().replace(" ", "")
                    in [
                        "dry",
                        "noreverb",
                        "nonoise",
                        "clean",
                        "vocals",
                        "denoised",
                        "dereverb",
                    ]
                ),
                None,
            )
            if not path:
                raise ValueError(f"Unknown clean output {list(outputs)}")
    progress(90)
    if cleanup:
        return normalize(root, path, "Clean vocal")
    return [normalize(root, v, k) for k, v in outputs.items()]


def plugins(chain):
    if not chain:
        return []
    available = {p["id"]: p for p in catalog()}
    result = []
    for p in chain:
        if not p["enabled"]:
            continue
        entry = available[p["pluginId"]]
        try:
            fx = pb.load_plugin(entry["path"], plugin_name=entry["name"])
        except (ValueError, RuntimeError):
            fx = pb.load_plugin(entry["path"])
        for name, value in p["params"].items():
            if name in fx.parameters:
                setattr(fx, name, value)
        result.append(fx)
    return result


def effects(t):
    f = t["fx"]
    e = f["eq"]
    c = f["compressor"]
    chain = [
        pb.HighpassFilter(f["highPassHz"]),
        pb.LowShelfFilter(150, e["lowGainDb"]),
        pb.PeakFilter(e["midFreqHz"], e["midGainDb"]),
        pb.HighShelfFilter(8000, e["highGainDb"]),
    ]
    if c["enabled"]:
        chain.extend(
            [
                pb.Compressor(
                    c["thresholdDb"], c["ratio"], c["attackMs"], c["releaseMs"]
                ),
                pb.Gain(c["makeupGainDb"]),
            ]
        )
    return pb.Pedalboard(chain + plugins(t["plugins"]))


def assemble(root, t, n):
    out = np.zeros((2, n))
    for c in t["clips"]:
        i = samples(c["startTimeSec"])
        length = min(n - i, samples(c["durationSec"]))
        if length <= 0:
            continue
        x = np.zeros((2, length))
        mix = c["cleanupBlend"] if c.get("cleanedAssetId") else 0
        for key, weight in [(c["assetId"], 1 - mix), (c.get("cleanedAssetId"), mix)]:
            if weight:
                a, _ = sf.read(
                    source(root, key),
                    start=samples(c["offsetSec"]),
                    frames=length,
                    always_2d=True,
                )
                x[:, : len(a)] += a.T * weight
        for view, s in [(x, c["fadeInSec"]), (x[:, ::-1], c["fadeOutSec"])]:
            m = min(length, samples(s))
            if m:
                view[:, :m] *= np.sin(np.arange(m) * np.pi / (2 * m))
        out[:, i : i + length] += x * gain(c["gainDb"])
    return out


def peak(x):
    return max(
        np.max(
            np.abs(resample_poly(x[:, max(0, i - 64) : i + R * 8 + 64], 4, 1, axis=1))
        )
        for i in range(0, x.shape[1], R * 8)
    )


def master(x, target):
    meter = pyln.Meter(R)
    ceiling = gain(-1)
    for _ in range(3):
        loud = meter.integrated_loudness(x.T)
        if not np.isfinite(loud):
            break
        x *= gain(target - loud)
        envelope = maximum_filter1d(np.max(np.abs(x), axis=0), 481)
        reduction = np.minimum(1, ceiling / np.maximum(envelope, 1e-10))
        from scipy.ndimage import uniform_filter1d

        x *= uniform_filter1d(reduction, 241)
        x *= ceiling / max(peak(x), ceiling)
        if abs(loud - target) < 0.05:
            break
    return x


def render(root, d, preview):
    p = d["project"]
    tracks = p["tracks"]
    solo = any(t["solo"] for t in tracks)
    active = [
        t for t in tracks if not t["muted"] and (not solo or t["solo"]) and t["clips"]
    ] or tracks
    end = max(
        (c["startTimeSec"] + c["durationSec"] for t in active for c in t["clips"]),
        default=0,
    )
    if not end:
        raise ValueError("Add audio before rendering")
    n = samples(end + 3)
    mix = np.zeros((2, n))
    buses = {}
    for index, t in enumerate(tracks):
        progress(10 + int(index * 40 / len(tracks)))
        if t["muted"] or (solo and not t["solo"]) or not t["clips"]:
            continue
        x = effects(t)(assemble(root, t, n).astype("float32"), R)
        pan = t["pan"]
        a, b = np.cos(abs(pan) * np.pi / 2), np.sin(abs(pan) * np.pi / 2)
        if pan > 0:
            x[1] += x[0] * b
            x[0] *= a
        else:
            x[0] += x[1] * b
            x[1] *= a
        x *= gain(t["volumeDb"]) * (-1 if t["invert"] else 1)
        mix += x
        for name in ["reverbSend", "delaySend"]:
            s = t["fx"][name]
            if s["enabled"] and s["mix"]:
                key = (name, s.get("preset"), s.get("division"), s.get("feedback"))
                if key not in buses:
                    buses[key] = np.zeros_like(x)
                buses[key] += x * s["mix"]
    progress(52)
    for (_, room, division, fb), x in buses.items():
        if room:
            if room not in ("plate", "room", "hall"):
                raise ValueError("Invalid impulse")
            ir, _ = sf.read(Path("web/public") / (room + ".wav"))
            for ch in range(2):
                mix[ch] += oaconvolve(x[ch], ir[:, ch])[:n]
        else:
            seconds = 60 / p["bpm"] * {"1/4": 1, "1/8": 0.5, "1/8d": 0.75}[division]
            for i in range(2):
                mix[i] += pb.Pedalboard(
                    [
                        pb.HighpassFilter(180),
                        pb.LowpassFilter(6500),
                        pb.Delay(seconds * (1 + i * 0.015), fb, 1),
                    ]
                )(x[i], R)
    if d.get("endSec") is not None:
        mix = mix[:, : samples(d["endSec"])]
    else:
        audible = np.flatnonzero(np.max(np.abs(mix), axis=0) > 1e-4)
        last_audible = int(audible[-1]) + 1 if audible.size else 0
        mix = mix[:, : max(samples(end), last_audible)]
    chain = plugins(p["masterPlugins"]) or [
        pb.Compressor(-16, 1.5, 30, 150),
        pb.HighShelfFilter(10000, 0.7),
    ]
    x = pb.Pedalboard(chain)(
        (mix * gain(p["masterVolumeDb"])).astype("float32"), R
    ).astype(float)
    progress(65)
    x = master(x, p["masterTargetLufs"])
    progress(88)
    name = uid()
    base = root / "exports" / name
    if preview:
        i = samples(d["start"])
        x = x[:, i : i + 5 * R]
        if not x.size:
            raise ValueError("Move the playhead inside the song")
    if not preview:
        rng = np.random.default_rng()
        x += (rng.random(x.shape) - rng.random(x.shape)) / 2**23
    sf.write(base.with_suffix(".wav"), x.T, R, subtype="FLOAT" if preview else "PCM_24")
    if not preview:
        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-i",
                str(base) + ".wav",
                "-b:a",
                "320k",
                str(base) + ".mp3",
            ],
            check=True,
        )
    loud = pyln.Meter(R).integrated_loudness(x.T) if x.shape[1] >= R * 0.4 else -np.inf
    return dict(
        name=name,
        lufs=round(float(loud), 2) if np.isfinite(loud) else None,
        dbtp=round(float(20 * np.log10(max(peak(x), 1e-10))), 2),
    )


if __name__ == "__main__":
    root, action, out = sys.argv[1:]
    data = json.load(sys.stdin)
    result = (
        render(Path(root), data, action == "preview")
        if action in ["preview", "master"]
        else ai(Path(root), Path(out).parent, data, action == "cleanup")
    )
    Path(out).write_text(json.dumps(result))
