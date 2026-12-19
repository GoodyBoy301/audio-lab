import { current, type Track } from "../store";
import { buffers, wav } from "./io";
const finite = (v: unknown, fallback = 0) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const db = (v: number) => {
  const n = finite(v, 0);
  return n <= -80 ? 0 : 10 ** (n / 20);
};
export const engine = new (class {
  ctx!: AudioContext;
  master!: GainNode;
  safety!: AudioWorkletNode;
  playing = false;
  pos = 0;
  origin = 0;
  scheduled = 0;
  peak = 0;
  click = false;
  monitor = false;
  count = false;
  loop = false;
  left = 0;
  right = 10;
  recording = false;
  start = 0;
  nodes: AudioNode[] = [];
  sources: AudioScheduledSourceNode[] = [];
  stream?: MediaStream;
  mic?: AudioWorkletNode;
  chunks: { frame: number; data: Float32Array }[] = [];
  strips = new Map<string, GainNode>();
  impulses = new Map<string, AudioBuffer>();
  async init() {
    if (!this.ctx) {
      const c = (this.ctx = new AudioContext({ sampleRate: 48000 }));
      await c.audioWorklet.addModule("/pcm.js");
      await Promise.all(
        ["plate", "room", "hall"].map(async (name) => {
          const response = await fetch("/" + name + ".wav");
          this.impulses.set(
            name,
            await c.decodeAudioData(await response.arrayBuffer()),
          );
        }),
      );
      this.safety = new AudioWorkletNode(c, "safety", {
        outputChannelCount: [2],
      });
      this.safety.port.onmessage = (e) => (this.peak = e.data);
      this.master = c.createGain();
      this.master.connect(this.safety).connect(c.destination);
    }
    await this.ctx.resume();
  }
  time() {
    if (!this.playing) return this.pos;
    const now = this.ctx.currentTime - this.origin;
    return this.loop &&
      !this.recording &&
      this.right > this.left &&
      now >= this.right
      ? this.left + ((now - this.right) % (this.right - this.left))
      : now;
  }
  disconnect() {
    for (const s of this.sources)
      try {
        s.stop();
      } catch {}
    this.sources = [];
    for (const n of this.nodes) n.disconnect();
    this.nodes = [];
    this.strips.clear();
  }
  pause() {
    this.pos = Math.max(0, this.time());
    this.playing = false;
    this.disconnect();
  }
  seek(v: number) {
    if (this.recording) return;
    const play = this.playing;
    this.pause();
    this.pos = Math.max(0, v);
    if (play) this.begin();
  }
  strip(t: Track) {
    const c = this.ctx,
      f = t.fx,
      q = f.eq,
      k = f.compressor;
    const input = c.createGain();
    this.strips.set(t.id, input);
    let end: AudioNode = input;
    const add = (n: AudioNode) => {
      end.connect(n);
      end = n;
      this.nodes.push(n);
    };
    for (const [type, freq, g] of [
      ["highpass", f.highPassHz, 0],
      ["lowshelf", 150, q.lowGainDb],
      ["peaking", q.midFreqHz, q.midGainDb],
      ["highshelf", 8000, q.highGainDb],
    ] as const) {
      const n = c.createBiquadFilter();
      n.type = type;
      n.frequency.value = finite(freq, 1000);
      n.gain.value = finite(g, 0);
      add(n);
    }
    if (k.enabled) {
      const n = c.createDynamicsCompressor();
      n.threshold.value = finite(k.thresholdDb, -20);
      n.ratio.value = finite(k.ratio, 3);
      n.attack.value = finite(k.attackMs, 15) / 1000;
      n.release.value = finite(k.releaseMs, 120) / 1000;
      add(n);
    }
    const pan = c.createStereoPanner();
    pan.pan.value = finite(t.pan, 0);
    add(pan);
    const vol = c.createGain();
    vol.gain.value = finite(
      db(t.volumeDb) *
        (t.invert ? -1 : 1) *
        (k.enabled ? db(k.makeupGainDb) : 1),
      1,
    );
    add(vol);
    vol.connect(this.master);
    const r = f.reverbSend,
      d = f.delaySend;
    if (r.enabled) {
      const con = c.createConvolver(),
        wet = c.createGain();
      wet.gain.value = finite(r.mix, 0.18);
      con.normalize = false;
      con.buffer = this.impulses.get(r.preset)!;
      vol.connect(con).connect(wet).connect(this.master);
      this.nodes.push(con, wet);
    }
    if (d.enabled) {
      const split = c.createChannelSplitter(2),
        merge = c.createChannelMerger(2);
      vol.connect(split);
      merge.connect(this.master);
      this.nodes.push(split, merge);
      for (let i = 0; i < 2; i++) {
        const delay = c.createDelay(4),
          feedback = c.createGain(),
          wet = c.createGain(),
          hp = c.createBiquadFilter(),
          lp = c.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 180;
        lp.frequency.value = 6500;
        delay.delayTime.value = finite(
          (60 / finite(current().bpm, 120)) *
            (d.division === "1/4" ? 1 : d.division === "1/8" ? 0.5 : 0.75) *
            (1 + i * 0.015),
          0.25,
        );
        feedback.gain.value = finite(d.feedback, 0.35);
        wet.gain.value = finite(d.mix, 0.2);
        split.connect(hp, i).connect(lp).connect(delay);
        delay.connect(feedback).connect(delay);
        delay.connect(wet).connect(merge, 0, i);
        this.nodes.push(delay, feedback, wet, hp, lp);
      }
    }
  }
  begin(delay = 0.035) {
    this.disconnect();
    this.playing = true;
    this.origin = this.ctx.currentTime + delay - this.pos;
    this.scheduled = this.pos;
    const p = current();
    this.master.gain.value = db(p.masterVolumeDb);
    for (const t of p.tracks)
      if (!t.muted && (t.solo || !p.tracks.some((v) => v.solo))) this.strip(t);
    this.tick();
  }
  tone(at: number) {
    const o = this.ctx.createOscillator(),
      g = this.ctx.createGain();
    o.frequency.value = 1200;
    g.gain.setValueAtTime(0.22, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + 0.035);
    o.connect(g).connect(this.safety);
    o.start(at);
    o.stop(at + 0.04);
    this.sources.push(o);
    o.onended = () => {
      this.sources = this.sources.filter((s) => s !== o);
    };
  }
  tick() {
    if (!this.playing) return;
    const horizon = this.ctx.currentTime - this.origin + 0.25;
    const loop = this.loop && !this.recording && this.right - this.left >= 0.01;
    const period = this.right - this.left;
    while (this.scheduled < horizon) {
      const cycle =
        loop && this.scheduled >= this.right
          ? 1 + Math.floor((this.scheduled - this.right + 1e-9) / period)
          : 0;
      const shift = cycle * period;
      const until = loop ? Math.min(horizon, this.right + shift) : horizon;
      if (until <= this.scheduled) break;
      this.schedule(
        cycle && this.scheduled - shift < this.left + 1e-8
          ? this.left
          : this.scheduled - shift,
        until - shift,
        cycle ? this.left : this.pos,
        this.origin + shift,
        loop,
      );
      this.scheduled = until;
    }
  }
  schedule(
    from: number,
    to: number,
    position: number,
    origin: number,
    loop: boolean,
  ) {
    const p = current();
    const beat = 60 / p.bpm;
    if (this.click)
      for (let i = Math.ceil(from / beat); i * beat < to; i++)
        this.tone(origin + i * beat);
    for (const t of p.tracks) {
      const strip = this.strips.get(t.id);
      if (!strip) continue;
      for (const c of t.clips) {
        const start = Math.max(position, c.startTimeSec),
          elapsed = start - c.startTimeSec;
        if (start < from || start >= to || elapsed >= c.durationSec) continue;
        const blend = c.cleanedAssetId ? c.cleanupBlend : 0;
        for (const [key, w] of [
          [c.assetId, 1 - blend],
          [c.cleanedAssetId, blend],
        ] as const) {
          if (!key || !w) continue;
          const b = buffers.get(key);
          if (!b) continue;
          const src = this.ctx.createBufferSource(),
            g = this.ctx.createGain();
          src.buffer = b;
          src.connect(g).connect(strip);
          const at = origin + start,
            len = Math.min(
              c.durationSec - elapsed,
              loop ? this.right - start : Infinity,
            );
          const envelope = (s: number) =>
            w *
            db(c.gainDb) *
            Math.sin((Math.PI / 2) * Math.min(1, s / (c.fadeInSec || 1e-9))) *
            Math.sin(
              (Math.PI / 2) *
                Math.min(1, (c.durationSec - s) / (c.fadeOutSec || 1e-9)),
            );
          g.gain.setValueAtTime(envelope(elapsed), at);
          const points = [elapsed + len];
          for (let i = 0; i <= 32; i++)
            points.push(
              (c.fadeInSec * i) / 32,
              c.durationSec - (c.fadeOutSec * i) / 32,
            );
          for (const s of points.sort((a, b) => a - b))
            if (s > elapsed && s <= elapsed + len)
              g.gain.linearRampToValueAtTime(envelope(s), at + s - elapsed);
          src.start(at, c.offsetSec + elapsed, len);
          this.sources.push(src);
          src.onended = () => {
            this.sources = this.sources.filter((s) => s !== src);
          };
        }
      }
    }
  }
  async capture(calibrate = false) {
    this.pause();
    await this.init();
    const c = this.ctx;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
        sampleRate: 48000,
      },
    });
    this.chunks = [];
    this.mic = new AudioWorkletNode(c, "capture");
    this.mic.port.onmessage = (e) => this.chunks.push(e.data);
    const input = c.createMediaStreamSource(this.stream);
    input.connect(this.mic).connect(c.destination);
    if (this.monitor && !calibrate) input.connect(this.safety);
    const beat = 60 / current().bpm,
      delay = calibrate ? 0.5 : this.count ? beat * 4 + 0.1 : 0.1;
    this.recording = true;
    if (!calibrate) {
      this.begin(delay);
      if (this.count)
        for (let i = 4; i > 0; i--)
          this.tone(this.origin + this.pos - i * beat);
    }
    this.start = calibrate ? c.currentTime + delay : this.origin + this.pos;
    if (calibrate) {
      const impulse = c.createBuffer(1, 128, 48000);
      impulse.getChannelData(0)[0] = 0.5;
      const pulse = c.createBufferSource();
      pulse.buffer = impulse;
      pulse.connect(this.safety);
      pulse.start(this.start);
      await new Promise((r) => setTimeout(r, 1450));
      const pcm = this.finish(0);
      let best = 0;
      for (let i = 1; i < pcm.length; i++)
        if (Math.abs(pcm[i]) > Math.abs(pcm[best])) best = i;
      if (!(Math.abs(pcm[best]) > 0.01))
        throw Error("No loopback signal detected");
      return best / 48;
    }
  }
  finish(offset: number) {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.mic?.disconnect();
    this.mic?.port.close();
    this.recording = false;
    const first = Math.round(this.start * 48000 + offset * 48),
      pcm = new Float32Array(
        Math.max(0, Math.round(this.ctx.currentTime * 48000) - first),
      );
    for (const { frame, data } of this.chunks) {
      const i = frame - first;
      if (i + data.length <= 0 || i >= pcm.length) continue;
      pcm.set(
        data.subarray(Math.max(0, -i), Math.min(data.length, pcm.length - i)),
        Math.max(0, i),
      );
    }
    this.chunks = [];
    return pcm;
  }
  take() {
    const start =
      this.start - this.origin - current().recordingLatencyOffsetMs / 1000;
    const pcm = this.finish(0);
    this.pause();
    if (!pcm.length) throw Error("No audio captured");
    return { start, file: wav(pcm, "Take " + new Date().toLocaleTimeString()) };
  }
})();
setInterval(() => engine.tick(), 40);
