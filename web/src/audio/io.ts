import { Input, BlobSource, WAVE, AudioBufferSink } from "mediabunny";
import { api, job, request, type Asset } from "../store";
export const buffers = new Map<string, AudioBuffer>();
export const peaks = new Map<string, Float32Array[]>();
const CACHE_NAME = "overdub-audio-v1";
// Keep individual responses small, retry only the failed range, and cache immutable WAVs.
async function readWav(a: Asset) {
  const cache =
    typeof caches !== "undefined" ? await caches.open(CACHE_NAME).catch(() => null) : null;
  if (cache) {
    const hit = await cache.match(a.url).catch(() => null);
    if (hit) return await hit.blob();
  }
  const save = (blob: Blob) => {
    if (cache)
      cache
        .put(a.url, new Response(blob, { headers: { "Content-Type": "audio/wav" } }))
        .catch(() => {});
    return blob;
  };
  const size = 4 * 1024 * 1024;
  const parts: Blob[] = [];
  for (let start = 0; ; start += size) {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(a.url, {
          headers: { Range: `bytes=${start}-${start + size - 1}` },
        });
        if (response.status === 416 && start)
          return save(new Blob(parts, { type: "audio/wav" }));
        if (!response.ok)
          throw Error(`Cannot load ${a.name} (HTTP ${response.status})`);
        const part = await response.blob();
        if (response.status === 200) return save(part);
        if (!part.size) throw Error("Empty WAV response");
        parts.push(part);
        if (part.size < size) return save(new Blob(parts, { type: "audio/wav" }));
        break;
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        if (attempt === 3)
          throw Error(
            `Lost connection to the local engine while loading ${a.name} at ${start / 1048576} MB. Reopen the project to retry.`,
          );
        await new Promise((resolve) =>
          setTimeout(resolve, 300 * (attempt + 1)),
        );
      }
    }
  }
}
export async function decode(a: Asset) {
  if (buffers.has(a.id)) return;
  const input = new Input({
    source: new BlobSource(await readWav(a)),
    formats: [WAVE],
  });
  try {
    const track = await input.getPrimaryAudioTrack();
    if (!track) throw Error("No audio track");
    const sink = new AudioBufferSink(track);
    const buffer = new AudioBuffer({
      numberOfChannels: a.channels,
      length: Math.round(a.durationSec * 48000),
      sampleRate: 48000,
    });
    let offset = 0;
    for await (const { buffer: b } of sink.buffers()) {
      for (let ch = 0; ch < a.channels; ch++)
        buffer.copyToChannel(b.getChannelData(ch), ch, offset);
      offset += b.length;
    }
    buffers.set(a.id, buffer);
    let level = new Float32Array(Math.ceil(buffer.length / 64));
    for (let ch = 0; ch < a.channels; ch++) {
      const x = buffer.getChannelData(ch);
      for (let i = 0; i < x.length; i++)
        level[i >> 6] = Math.max(level[i >> 6], Math.abs(x[i]));
    }
    const levels = [level];
    while (level.length > 1) {
      const next = new Float32Array(Math.ceil(level.length / 2));
      for (let i = 0; i < next.length; i++)
        next[i] = Math.max(level[i * 2], level[i * 2 + 1] || 0);
      levels.push(next);
      level = next;
    }
    peaks.set(a.id, levels);
  } finally {
    input.dispose();
  }
}
export async function upload(pid: string, file: File) {
  const form = new FormData();
  form.append("file", file);
  const path = "/projects/" + pid + "/assets";
  const asset: Asset = api
    ? await request(path, form)
    : await job(path, form, () => {});
  return asset;
}
export function wav(pcm: Float32Array, name: string) {
  const data = new ArrayBuffer(44 + pcm.byteLength),
    v = new DataView(data);
  const str = (i: number, s: string) =>
    [...s].forEach((c, j) => v.setUint8(i + j, c.charCodeAt(0)));
  str(0, "RIFF");
  str(8, "WAVEfmt ");
  str(36, "data");
  for (const [i, n] of [
    [4, data.byteLength - 8],
    [16, 16],
    [24, 48000],
    [28, 192000],
    [40, pcm.byteLength],
  ])
    v.setUint32(i, n, true);
  for (const [i, n] of [
    [20, 3],
    [22, 1],
    [32, 4],
    [34, 32],
  ])
    v.setUint16(i, n, true);
  new Float32Array(data, 44).set(pcm);
  return new File([data], name + ".wav", { type: "audio/wav" });
}
export const exportUrl = (pid: string, name: string) =>
  api + (api ? "" : "/api") + "/projects/" + pid + "/exports/" + name;
