import io
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi.testclient import TestClient

from . import app
from .worker import assemble, render


class EngineTest(unittest.TestCase):
    def test_project(self):
        with tempfile.TemporaryDirectory() as folder:
            old = app.ROOT
            self.addCleanup(setattr, app, "ROOT", old)
            app.ROOT = Path(folder)
            client = TestClient(app.app)
            p = client.post("/projects", json={"name": "test"}).json()
            path = "/projects/" + p["id"]
            b = io.BytesIO()
            sf.write(
                b,
                0.2 * np.sin(440 * 2 * np.pi * np.arange(44100) / 44100),
                44100,
                format="WAV",
                subtype="FLOAT",
            )
            a = client.post(
                path + "/assets", files={"file": ("a.wav", b.getvalue())}
            ).json()
            root = app.ROOT / p["id"]
            info = sf.info(root / a["filePath"])
            self.assertEqual(
                (info.samplerate, info.channels, info.subtype), (48000, 2, "FLOAT")
            )
            clip = dict(
                assetId=a["id"],
                offsetSec=0.1,
                startTimeSec=0.25,
                durationSec=0.8,
                fadeInSec=0.01,
                fadeOutSec=0.02,
                gainDb=0,
            )
            fx = dict(
                highPassHz=20,
                eq=dict(lowGainDb=0, midGainDb=0, midFreqHz=1000, highGainDb=0),
                compressor=dict(enabled=False),
                reverbSend=dict(enabled=True, mix=0.1, preset="room"),
                delaySend=dict(enabled=True, mix=0.2, feedback=0.3, division="1/8"),
            )
            t = dict(
                clips=[clip],
                muted=False,
                solo=False,
                fx=fx,
                invert=False,
                volumeDb=0,
                pan=0,
                plugins=[],
            )
            x = assemble(root, t, 96000)
            self.assertEqual(abs(x[:, :12000]).max(), 0)
            self.assertAlmostEqual(abs(x).max(), 0.2, places=3)
            p.update(
                tracks=[t],
                bpm=96,
                masterVolumeDb=0,
                masterPlugins=[],
                masterTargetLufs=-14,
            )
            client.put(path, json=p)
            self.assertEqual(client.get(path).json(), p)
            result = render(root, dict(project=p), False)
            self.assertLessEqual(result["dbtp"], -0.99)
            self.assertEqual(
                sf.info(root / "exports" / (result["name"] + ".wav")).subtype, "PCM_24"
            )
            self.assertTrue((root / "exports" / (result["name"] + ".mp3")).exists())
            self.assertAlmostEqual(result["lufs"], -14, delta=0.15)

    def test_impulsive_master(self):
        from .worker import master, peak

        rng = np.random.default_rng(42)
        x = rng.normal(0, 0.04, (2, 96000))
        x[:, 24000] = 2
        processed = master(x, -9)
        self.assertLessEqual(20 * np.log10(peak(processed)), -0.999)
        self.assertTrue(np.isfinite(processed).all())
