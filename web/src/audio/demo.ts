import { clip, track, type Project } from "../store";
import { upload, wav } from "./io";
export async function demo(p: Project) {
  p.tracks = [];
  const names = ["Electric keys", "Drums", "Bass", "Lead synth", "Harmony"];
  const tau = Math.PI * 2;
  for (let i = 0; i < 5; i++) {
    const t = track(names[i], i, "stem");
    const pcm = new Float32Array(48000 * 20);
    let seed = 24;
    for (let j = 0; j < pcm.length; j++) {
      const time = j / 48000,
        beat = time * 1.6,
        step = Math.floor(beat * 2),
        s = (beat % 1) * 0.625,
        h = (beat % 0.5) * 0.625;
      const root = [45, 41, 48, 43][Math.floor(beat / 4) % 4],
        freq = (note: number) => 440 * 2 ** ((note - 69) / 12);
      const wave = (note: number) => Math.sin(tau * freq(note) * time);
      const fade = Math.min(1, h * 150, (0.3125 - h) * 70);
      seed = (seed * 16807) % 2147483647;
      const noise = seed / 1073741824 - 1;
      if (i === 0)
        pcm[j] =
          0.085 *
          [12, root === 45 ? 15 : 16, 19, 26].reduce(
            (a, n) => a + wave(root + n),
            0,
          ) *
          Math.exp(-1.6 * (beat % 2)) *
          Math.min(1, s * 80, (0.625 - s) * 40);
      if (i === 1)
        pcm[j] =
          0.39 *
            Math.sin(tau * (49 * s + 2.6 * (1 - Math.exp(-s * 29)))) *
            Math.exp(-12 * s) +
          noise *
            (0.09 * Math.exp(-h * 60) +
              (Math.floor(beat) % 2 ? 0.25 * Math.exp(-s * 17) : 0));
      if (i === 2)
        pcm[j] =
          0.24 *
          wave(root - 12 + (step % 8 === 7 ? 7 : 0)) *
          fade *
          Math.exp(-h * 4) *
          (step % 4 === 3 ? 0.35 : 1);
      if (i > 2) {
        const n = [0, 7, 12, 15, 19, 12, 7, 10, 0, 3, 7, 12, 7, 3, 0, 7][
          step % 16
        ];
        pcm[j] =
          (step % 7 === 5 ? 0 : 1) *
          0.115 *
          wave(root + n + (i === 3 ? 12 : 19)) *
          fade *
          Math.exp(-h * 6);
      }
    }
    const a = await upload(p.id, wav(pcm, names[i]));
    p.assets[a.id] = a;
    for (const [start, dur] of [
      [
        [0, 20],
        [20, 20],
      ],
      [
        [0, 20],
        [20, 15],
      ],
      [
        [2.5, 15],
        [20, 17.5],
      ],
      [
        [5, 7.5],
        [15, 10],
        [27.5, 10],
      ],
      [
        [10, 5],
        [20, 5],
        [30, 10],
      ],
    ][i]) {
      t.clips.push({
        ...clip(a, start),
        durationSec: dur,
        offsetSec: start % 5,
      });
    }
    t.volumeDb = [-3, -2, -4, -5, -8][i];
    t.pan = [-0.12, 0, 0, 0.08, 0.32][i];
    p.tracks.push(t);
  }
  return p;
}
