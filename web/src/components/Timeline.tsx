import { useEffect, useRef, useState, type PointerEvent } from "react";
import {
  AudioLines,
  Mic,
  Drum,
  Piano,
  Guitar,
  Plus,
  ChevronUp,
  ChevronDown,
} from "lucide-react";
import { engine as e } from "../audio/engine";
import { peaks } from "../audio/io";
import { useProject, edit, current, type Track, type Clip } from "../store";
const H = 96,
  L = 236,
  R = 34;
export const clock = (s: number) => {
  const ms = Math.max(0, Math.round(s * 1000));
  return (
    [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60]
      .map((v) => String(v).padStart(2, "0"))
      .join(":") +
    "." +
    String(ms % 1000).padStart(3, "0")
  );
};
export function Timeline({
  selected,
  tid,
  select,
  zoom,
  snap,
  add,
  version,
}: {
  selected: string;
  tid: string;
  select: (t: string, c: string) => void;
  zoom: number;
  snap: number;
  add: () => void;
  version: number;
}) {
  const p = useProject((s) => s.p),
    box = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    line = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0),
    [scrollTop, setScrollTop] = useState(0),
    [width, setWidth] = useState(1100);
  const end = Math.max(
    45,
    ...p.tracks.flatMap((t) =>
      t.clips.map((c) => c.startTimeSec + c.durationSec + 4),
    ),
  );
  const scale = zoom * Math.max(1, (width - L) / 45),
    height = R + p.tracks.length * H;
  useEffect(() => {
    const ro = new ResizeObserver(() => setWidth(box.current!.clientWidth));
    ro.observe(box.current!);
    let frame = 0;
    function draw() {
      const el = box.current;
      if (!el) return;
      const x = e.time() * scale - el.scrollLeft;
      line.current!.style.transform = "translateX(" + x + "px)";
      line.current!.style.visibility = x < 0 ? "hidden" : "visible";
      if (e.playing && (x > el.clientWidth - L || x < 0) && e.time() >= 0)
        el.scrollLeft = e.time() * scale;
      frame = requestAnimationFrame(draw);
    }
    draw();
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [scale]);
  useEffect(() => {
    const c = canvas.current!,
      d = devicePixelRatio,
      w = Math.max(1, width - L);
    c.width = w * d;
    c.height = height * d;
    const g = c.getContext("2d")!;
    g.scale(d, d);
    const step =
      [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60].find(
        (n) => n * scale >= 65,
      ) || 120;
    for (
      let j = Math.floor((scroll / scale / step) * 5);
      ((j * step) / 5) * scale < scroll + w;
      j++
    ) {
      const s = (j * step) / 5,
        x = Math.round(s * scale - scroll);
      g.fillStyle = j % 5 ? "#27282f" : "#33343b";
      g.fillRect(x, R, 1, height);
    }
    p.tracks.forEach((t, i) => {
      const top = R + i * H;
      if (t.id === tid) {
        g.fillStyle = t.color + "09";
        g.fillRect(0, top, w, H);
      }
      g.fillStyle = "#303138";
      g.fillRect(0, top + H - 1, w, 1);
      for (const clip of t.clips) {
        const x = clip.startTimeSec * scale - scroll,
          y = top + 7,
          b = clip.durationSec * scale,
          h = H - 14;
        if (x > w || x + b < 0) continue;
        g.save();
        g.globalAlpha = t.muted ? 0.4 : 1;
        g.beginPath();
        g.roundRect(x + 0.5, y, Math.max(1, b - 1), h, 5);
        g.fillStyle = "#191a21";
        g.fill();
        g.fillStyle = t.color + "2c";
        g.fill();
        g.strokeStyle = t.color + (selected === clip.id ? "ff" : "80");
        g.lineWidth = selected === clip.id ? 2 : 1;
        g.stroke();
        g.clip();
        g.fillStyle = t.color + "22";
        g.fillRect(x, y, b, 19);
        g.fillStyle = t.color;
        g.font = "500 11px system-ui";
        g.fillText(
          p.assets[clip.assetId].name.replace(/\.\w+$/, ""),
          Math.max(x + 10, 6),
          y + 14,
        );
        const levels = peaks.get(clip.assetId),
          mid = y + 50;
        if (levels) {
          const level = Math.min(
              levels.length - 1,
              Math.max(0, Math.floor(Math.log2(48000 / scale / 64))),
            ),
            arr = levels[level],
            rate = 48000 / (64 * 2 ** level);
          for (
            let j = Math.max(0, Math.floor(x));
            j < Math.min(w, x + b);
            j++
          ) {
            const s = (j - x) / scale,
              k = Math.max(0, Math.floor((s + clip.offsetSec) * rate)),
              amp = Math.max(arr[k] || 0, arr[k + 1] || 0);
            const m = Math.max(
              0.5,
              Math.min(
                29,
                amp *
                  75 *
                  10 ** (clip.gainDb / 20) *
                  Math.sin(
                    (Math.PI / 2) *
                      Math.max(
                        0,
                        Math.min(
                          1,
                          s / (clip.fadeInSec || 0.001),
                          (clip.durationSec - s) / (clip.fadeOutSec || 0.001),
                        ),
                      ),
                  ),
              ),
            );
            g.fillRect(j, mid - m, 1, 2 * m);
          }
        }
        g.fillStyle = t.color + "85";
        g.fillRect(x, mid, b, 1);
        if (selected === clip.id) {
          g.fillStyle = "#fff";
          g.fillRect(x + b / 2 - 10, mid - 2, 20, 4);
          for (const dir of [1, -1]) {
            const edge = dir === 1 ? x : x + b,
              len = (dir === 1 ? clip.fadeInSec : clip.fadeOutSec) * scale;
            g.fillRect(edge + dir * 5 - 3, y + 4, 6, 7);
            g.beginPath();
            g.moveTo(edge, y + h);
            g.quadraticCurveTo(
              edge + dir * len * 0.25,
              y + 21,
              edge + dir * len,
              y + 21,
            );
            g.strokeStyle = "#ffffffaa";
            g.stroke();
          }
        }
        g.restore();
      }
    });
    // Draw sticky ruler on top of scrolled track lanes
    g.fillStyle = "#191a20";
    g.fillRect(0, scrollTop, w, R);
    g.font = "11px ui-monospace,monospace";
    for (
      let j = Math.floor((scroll / scale / step) * 5);
      ((j * step) / 5) * scale < scroll + w;
      j++
    ) {
      const s = (j * step) / 5,
        x = Math.round(s * scale - scroll);
      g.fillStyle = "#555660";
      g.fillRect(x, scrollTop + R - (j % 5 ? 5 : 10), 1, 10);
      if (!(j % 5)) {
        g.fillStyle = "#a8a9b6";
        g.fillText(clock(s).slice(0, step < 1 ? 8 : 5), x + 5, scrollTop + 18);
      }
    }
    if (e.loop) {
      g.fillStyle = "#ae94ff30";
      g.fillRect(
        e.left * scale - scroll,
        scrollTop,
        (e.right - e.left) * scale,
        R,
      );
    }
    g.fillStyle = "#393a44";
    g.fillRect(0, scrollTop + R - 1, w, 1);
  }, [p, scroll, scrollTop, scale, width, height, selected, tid, version]);
  function hit(ev: PointerEvent<HTMLCanvasElement>) {
    const rect = ev.currentTarget.getBoundingClientRect(),
      s = (ev.clientX - rect.left + scroll) / scale,
      y = ev.clientY - rect.top - R,
      i = Math.floor(y / H),
      t = p.tracks[i];
    const c = t?.clips.findLast(
      (c) => s >= c.startTimeSec && s < c.startTimeSec + c.durationSec,
    );
    const left = c ? (s - c.startTimeSec) * scale : 0,
      right = c ? c.durationSec * scale - left : 0;
    const mode = !c
      ? "seek"
      : Math.min(left, right) < 9
        ? y % H < 25
          ? left < right
            ? "fadeIn"
            : "fadeOut"
          : left < right
            ? "left"
            : "right"
        : Math.abs((y % H) - 57) < 6
          ? "gain"
          : "move";
    return { s, i, t, c, mode };
  }
  function down(ev: PointerEvent<HTMLCanvasElement>) {
    if (e.recording) return;
    const { s, i, t, c, mode } = hit(ev),
      x = ev.clientX,
      y = ev.clientY;
    const grid = (v: number) => (snap ? Math.round(v / snap) * snap : v);
    if (t) select(t.id, c?.id || "");
    if (!c) e.seek(grid(s));
    const before = current();
    let moved = false;
    function move(evt: globalThis.PointerEvent) {
      const delta = (evt.clientX - x) / scale;
      if (!c) {
        e.seek(grid(s + delta));
        return;
      }
      if (!moved && Math.abs(evt.clientX - x) + Math.abs(evt.clientY - y) < 3)
        return;
      if (!moved) {
        useProject.temporal.getState().pause();
        moved = true;
      }
      const copy = structuredClone(before),
        row = copy.tracks[i],
        v = row.clips.find((v) => v.id === c.id)!;
      const max = p.assets[c.assetId].durationSec - c.offsetSec;
      if (mode === "move") {
        v.startTimeSec = Math.max(0, grid(c.startTimeSec + delta));
        const target = copy.tracks[i + Math.round((evt.clientY - y) / H)];
        if (target && target !== row) {
          row.clips = row.clips.filter((a) => a !== v);
          target.clips.push(v);
          select(target.id, c.id);
        } else select(t.id, c.id);
      }
      if (mode === "gain")
        v.gainDb = Math.min(
          24,
          Math.max(-60, c.gainDb + (y - evt.clientY) / 3),
        );
      if (mode === "left") {
        const d = Math.max(
          -c.offsetSec,
          -c.startTimeSec,
          Math.min(
            c.durationSec - 0.01,
            grid(c.startTimeSec + delta) - c.startTimeSec,
          ),
        );
        v.offsetSec += d;
        v.startTimeSec += d;
        v.durationSec -= d;
      }
      if (mode === "right")
        v.durationSec = Math.max(
          0.01,
          Math.min(
            max,
            grid(c.startTimeSec + c.durationSec + delta) - c.startTimeSec,
          ),
        );
      if (mode === "fadeIn") v.fadeInSec = Math.max(0, c.fadeInSec + delta);
      if (mode === "fadeOut") v.fadeOutSec = Math.max(0, c.fadeOutSec - delta);
      v.fadeInSec = Math.min(v.durationSec, v.fadeInSec);
      v.fadeOutSec = Math.min(v.durationSec, v.fadeOutSec);
      useProject.setState({ p: copy });
    }
    function up() {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (moved) {
        const after = current();
        useProject.setState({ p: before });
        useProject.temporal.getState().resume();
        useProject.setState({ p: after });
      }
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  }
  function toggle(t: Track, key: "muted" | "solo" | "armed") {
    if (e.recording && key === "armed") return;
    edit((p) => {
      for (const a of p.tracks)
        if (a.id === t.id) a[key] = !a[key];
        else if (key === "armed") a.armed = false;
    });
  }
  return (
    <div
      className="timeline"
      ref={box}
      onScroll={(ev) => {
        setScroll(ev.currentTarget.scrollLeft);
        setScrollTop(ev.currentTarget.scrollTop);
      }}
    >
      <div
        style={{
          width: L + end * scale,
          height: height + 46,
          position: "relative",
        }}
      >
        <div
          className="lanes"
          style={{ width: width - L, left: L, marginLeft: L, height }}
        >
          <canvas
            ref={canvas}
            style={{ width: width - L, height }}
            onPointerDown={down}
            onPointerMove={(ev) => {
              const m = hit(ev).mode;
              ev.currentTarget.style.cursor =
                m === "move"
                  ? "grab"
                  : m === "seek"
                    ? "crosshair"
                    : m === "gain"
                      ? "ns-resize"
                      : "ew-resize";
            }}
          />
          <div className="playhead" ref={line} />
        </div>
        <div className="headers">
          <div className="rowlabel">
            TRACKS <span>{p.tracks.length}</span>
            <button onClick={add} title="Add track">
              <Plus size={16} />
            </button>
          </div>
          {p.tracks.map((t, i) => {
            const Icon = t.type.startsWith("vocal")
              ? Mic
              : t.name === "Drums"
                ? Drum
                : t.name === "Bass"
                  ? Guitar
                  : t.name === "Electric keys"
                    ? Piano
                    : AudioLines;
            return (
              <div
                key={t.id}
                className={"track " + (tid === t.id ? "chosen" : "")}
                style={{ borderLeftColor: t.color }}
                onClick={() => select(t.id, t.clips[0]?.id || "")}
              >
                <div className="flex items-center gap-3">
                  <Icon size={17} color={t.color} />
                  <strong className="truncate">{t.name}</strong>
                  <small className="ml-auto flex items-center gap-0.5">
                    <button
                      type="button"
                      title="Move track up"
                      aria-label={`Move ${t.name} up`}
                      disabled={i === 0}
                      className="!w-4 !h-4 !p-0 flex items-center justify-center opacity-60 hover:opacity-100 disabled:opacity-20"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        edit((p) => {
                          if (i > 0) {
                            const [moved] = p.tracks.splice(i, 1);
                            p.tracks.splice(i - 1, 0, moved);
                          }
                        });
                      }}
                    >
                      <ChevronUp size={12} />
                    </button>
                    <button
                      type="button"
                      title="Move track down"
                      aria-label={`Move ${t.name} down`}
                      disabled={i === p.tracks.length - 1}
                      className="!w-4 !h-4 !p-0 flex items-center justify-center opacity-60 hover:opacity-100 disabled:opacity-20"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        edit((p) => {
                          if (i < p.tracks.length - 1) {
                            const [moved] = p.tracks.splice(i, 1);
                            p.tracks.splice(i + 1, 0, moved);
                          }
                        });
                      }}
                    >
                      <ChevronDown size={12} />
                    </button>
                    <span className="ml-1">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                  </small>
                </div>
                <div className="flex items-center gap-1 mt-3">
                  {(["muted", "solo", "armed"] as const).map((k, j) => (
                    <button
                      key={k}
                      title={["Mute", "Solo", "Arm for recording"][j]}
                      className={t[k] ? k : ""}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        toggle(t, k);
                      }}
                    >
                      {"MSR"[j]}
                    </button>
                  ))}
                  <input
                    aria-label={t.name + " volume"}
                    style={{ accentColor: t.color }}
                    type="range"
                    min="-80"
                    max="6"
                    step=".5"
                    value={t.volumeDb}
                    onChange={(ev) =>
                      edit((p) => (p.tracks[i].volumeDb = +ev.target.value))
                    }
                  />
                  <small>{t.volumeDb === -80 ? "−∞" : t.volumeDb}</small>
                </div>
              </div>
            );
          })}
          <button className="add" onClick={add}>
            <Plus size={15} /> Add track
          </button>
        </div>
      </div>
    </div>
  );
}
