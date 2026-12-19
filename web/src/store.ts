import { create } from "zustand";
import { temporal } from "zundo";
export const api =
  import.meta.env.VITE_API_BASE ??
  (import.meta.env.DEV ? "http://localhost:8000" : "");
export const id = () => crypto.randomUUID();
export type Asset = {
  id: string;
  name: string;
  url: string;
  filePath: string;
  durationSec: number;
  sampleRate: number;
  channels: 1 | 2;
  peaks: number[];
};
export type Clip = {
  id: string;
  assetId: string;
  cleanedAssetId?: string;
  cleanupBlend: number;
  startTimeSec: number;
  offsetSec: number;
  durationSec: number;
  fadeInSec: number;
  fadeOutSec: number;
  gainDb: number;
};
export type Plugin = {
  id: string;
  pluginId: string;
  path: string;
  enabled: boolean;
  params: Record<string, number | string | boolean>;
};
export const fx = () => ({
  highPassHz: 20,
  eq: { lowGainDb: 0, midFreqHz: 1200, midGainDb: 0, highGainDb: 0 },
  compressor: {
    enabled: false,
    thresholdDb: -20,
    ratio: 3,
    attackMs: 15,
    releaseMs: 150,
    makeupGainDb: 0,
  },
  reverbSend: { enabled: false, preset: "plate", mix: 0.18 },
  delaySend: { enabled: false, division: "1/8", feedback: 0.3, mix: 0.15 },
});
export type Track = {
  id: string;
  name: string;
  type: "original" | "stem" | "vocal_lead" | "vocal_bg";
  color: string;
  volumeDb: number;
  pan: number;
  muted: boolean;
  solo: boolean;
  armed: boolean;
  invert: boolean;
  clips: Clip[];
  fx: ReturnType<typeof fx>;
  plugins: Plugin[];
};
export type Project = {
  id: string;
  name: string;
  bpm: number;
  sampleRate: 48000;
  recordingLatencyOffsetMs: number;
  masterVolumeDb: number;
  masterTargetLufs: -14 | -11 | -9;
  masterPlugins: Plugin[];
  tracks: Track[];
  assets: Record<string, Asset>;
};
export const colors = [
  "#b39aff",
  "#51d7bd",
  "#ffad78",
  "#72b5ff",
  "#ec8fc4",
  "#ddce72",
];
export function track(
  name: string,
  i: number,
  type: Track["type"] = "vocal_bg",
): Track {
  return {
    id: id(),
    name,
    type,
    color: colors[i % colors.length],
    volumeDb: 0,
    pan: 0,
    muted: false,
    solo: false,
    armed: false,
    invert: false,
    clips: [],
    fx: fx(),
    plugins: [],
  };
}
export function clip(a: Asset, startTimeSec = 0): Clip {
  return {
    id: id(),
    assetId: a.id,
    startTimeSec,
    offsetSec: 0,
    durationSec: a.durationSec,
    cleanupBlend: 0,
    gainDb: 0,
    fadeInSec: 0.005,
    fadeOutSec: 0.005,
  };
}
export const blank = (name: string): Project => ({
  name,
  id: "",
  bpm: 96,
  sampleRate: 48000,
  recordingLatencyOffsetMs: 0,
  masterVolumeDb: 0,
  masterTargetLufs: -14,
  masterPlugins: [],
  assets: {},
  tracks: [track("Lead vocal", 1, "vocal_lead")],
});
export const useProject = create(
  temporal(() => ({ p: blank("Untitled") }), { limit: 100 }),
);
export const current = () => useProject.getState().p;
export function edit(fn: (p: Project) => void) {
  const p = structuredClone(current());
  fn(p);
  useProject.setState({ p });
}
export async function request(
  path: string,
  data?: unknown,
  method = data ? "POST" : "GET",
) {
  const r = await fetch((api || "/api") + path, {
    method,
    headers:
      data && !(data instanceof FormData)
        ? { "Content-Type": "application/json" }
        : {},
    body: data instanceof FormData ? data : JSON.stringify(data),
  });
  if (!r.ok)
    throw Error((await r.json().catch(() => null))?.detail || r.statusText);
  return r.json();
}
export async function job(
  path: string,
  data: unknown,
  progress: (s: string) => void,
) {
  const { jobId } = await request(path, data);
  while (true) {
    await new Promise((r) => setTimeout(r, api ? 600 : 2500));
    let state;
    for (let attempt = 0; ; attempt++) {
      try {
        state = await request("/jobs/" + jobId);
        break;
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
        if (attempt >= 8)
          throw Error(
            "Lost connection to the local engine while checking job " + jobId,
          );
        progress("Reconnecting to local engine…");
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    if (state.error) throw Error(state.error);
    if (state.progress === 100) return state.result;
    progress(
      state.progress ? "Processing · " + state.progress + "%" : "Queued…",
    );
  }
}
