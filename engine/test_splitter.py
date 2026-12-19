"""Test range alignment, selection and cache reuse without fetching any model."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import soundfile as sf

from .app import RATE
from .splitter import split


class SplitterTest(unittest.TestCase):
    def test_window_join_and_cache(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "assets").mkdir()
            source = root / "original.wav"
            start = RATE // 2
            length = 7 * RATE + 17
            x = np.zeros((start + length, 2), dtype="float32")
            x[start:] = [0.2, -0.1]
            sf.write(source, x, RATE, subtype="FLOAT")
            clip = {"offsetSec": start / RATE, "durationSec": length / RATE}

            def infer(model, wave, requested):
                self.assertEqual(requested, {"bass", "drums"})
                return {"bass": wave.numpy(), "drums": wave.numpy() / 2}

            with (
                patch("engine.splitter.weights"),
                patch("engine.families.load"),
                patch("engine.families.window", side_effect=infer) as window,
            ):
                stems = split(
                    root, root, source, clip, ["Bass", "Drums"], lambda _: None
                )
                self.assertEqual(window.call_count, 3)
                cached = split(root, root, source, clip, ["Bass"], lambda _: None)
                self.assertEqual(window.call_count, 3)
            self.assertEqual([s["name"] for s in stems], ["Drums", "Bass"])
            self.assertEqual(cached, stems[1:])
            y, sr = sf.read(root / cached[0]["filePath"])
            self.assertEqual(sr, RATE)
            self.assertEqual(y.shape, (length, 2))
            np.testing.assert_allclose(y[32:-32], x[start + 32 : -32], atol=0.002)

    def test_rejects_invalid_selection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "source.wav"
            sf.write(source, np.zeros((RATE, 2)), RATE)
            for parts in [[], ["unknown"]]:
                with self.assertRaises(ValueError):
                    split(
                        root,
                        root,
                        source,
                        {"offsetSec": 0, "durationSec": 1},
                        parts,
                        lambda _: None,
                    )
