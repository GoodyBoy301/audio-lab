"""Generate the three original stereo impulse responses bundled with the editor."""

from pathlib import Path
import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfilt


def generate():
    rng = np.random.default_rng(104)
    for name, seconds, pre, cutoff in [
        ("room", 0.85, 0.008, 6900),
        ("plate", 1.85, 0.019, 11500),
        ("hall", 2.9, 0.032, 8200),
    ]:
        t = np.arange(round(48000 * seconds)) / 48000
        x = rng.normal(size=(len(t), 2))
        x = sosfilt(
            butter(2, [150, cutoff], fs=48000, btype="bandpass", output="sos"),
            x,
            axis=0,
        )
        x *= np.where(t < pre, 0, np.exp(-6.91 * (t - pre) / seconds))[:, None]
        for ch in range(2):
            for delay in rng.uniform(pre, pre + 0.045, 12):
                x[round(delay * 48000), ch] += rng.uniform(-6, 6)
            x[:, ch] /= np.linalg.norm(x[:, ch])
        sf.write(Path("web/public") / (name + ".wav"), x, 48000, subtype="FLOAT")


if __name__ == "__main__":
    generate()
