import { useState, useEffect, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  AudioLines,
  Undo2,
  Redo2,
  Upload,
  Download,
  Play,
  Pause,
  Square,
  Circle,
  Repeat2,
  Settings2,
  Metronome,
  Scissors,
  Copy,
  Trash2,
  WandSparkles,
  Minus,
  Plus,
  SlidersHorizontal,
  X,
  ChevronDown,
  FolderOpen,
  Check,
  Magnet,
  SkipBack,
  Mic,
} from "lucide-react";
import {
  blank,
  current,
  edit,
  id,
  job,
  request,
  useProject,
  track,
  clip,
  type Project,
  type Asset,
} from "./store";
import { engine as e } from "./audio/engine";
import { buffers, peaks, decode, upload, exportUrl } from "./audio/io";
import { demo } from "./audio/demo";
import { Timeline, clock } from "./components/Timeline";
import { Rack, type Entry } from "./components/Rack";
import { StemSplitter } from "./components/StemSplitter";
import "./style.css";

let save = Promise.resolve(),
  timer = 0;
function persist(p: Project) {
  return (save = save
    .catch(() => {})
    .then(() => request("/projects/" + p.id, p, "PUT")));
}
const history = useProject.temporal.getState;
function App() {
  const p = useProject((s) => s.p);
  const [tid, setTid] = useState(""),
    [cid, setCid] = useState(""),
    [busy, setBusy] = useState("Opening studio…"),
    [message, setMessage] = useState(""),
    [modal, setModal] = useState(""),
    [version, setVersion] = useState(0),
    [zoom, setZoom] = useState(1),
    [snap, setSnap] = useState("Off"),
    [rack, setRack] = useState(true),
    [saved, setSaved] = useState(false),
    [entries, setEntries] = useState<Entry[]>([]),
    [projects, setProjects] = useState<Project[]>([]),
    [result, setResult] = useState<{
      name: string;
      lufs: number;
      dbtp: number;
    }>(),
    [name, setName] = useState("New session");
  const t = p.tracks.find((t) => t.id === tid) ?? p.tracks[0],
    c = t?.clips.find((c) => c.id === cid);
  const armed = useRef("");
  const file = useRef<HTMLInputElement>(null),
    time = useRef<HTMLSpanElement>(null),
    meter = useRef<HTMLDivElement>(null),
    peak = useRef<HTMLSpanElement>(null),
    player = useRef<HTMLAudioElement>(null);
  const refresh = () => setVersion((v) => v + 1);
  function select(track: string, clip: string) {
    setTid(track);
    setCid(clip);
  }
  async function run(fn: () => Promise<unknown>, label = "Working…") {
    setBusy(label);
    setMessage("");
    try {
      await fn();
    } catch (err) {
      setMessage(String(err));
    } finally {
      setBusy("");
      refresh();
    }
  }
  async function open(
    project?: Project,
    title = "Midnight session",
    example = false,
  ) {
    e.pause();
    e.pos = 0;
    e.loop = false;
    clearTimeout(timer);
    if (current().id) await persist(current());
    let next: Project = project
      ? await request("/projects/" + project.id)
      : await request("/projects", blank(title));
    if (example) {
      setBusy("Building local demo…");
      next = await demo(next);
      await persist(next);
    }
    for (const a of Object.values(next.assets)) await decode(a);
    for (const key of buffers.keys())
      if (!next.assets[key]) {
        buffers.delete(key);
        peaks.delete(key);
      }
    useProject.setState({ p: next });
    history().clear();
    select(next.tracks[0]?.id, next.tracks[0]?.clips[0]?.id || "");
    setModal("");
    setResult(undefined);
    setZoom(1);
    setSaved(true);
  }
  useEffect(() => {
    run(async () => {
      let list: Project[] = [];
      for (let attempt = 0; attempt < 20; attempt++) {
        try {
          list = await request("/projects");
          break;
        } catch (err) {
          if (attempt === 19)
            throw Error(
              "The local engine is unavailable. Start npm run dev and reload.",
            );
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
      }
      await open(list[0], undefined, !list.length);
      setEntries(await request("/plugins"));
    }, "Opening studio…");
    const off = useProject.subscribe(({ p }, old) => {
      if (!p.id || p.id !== old.p.id) return;
      if (e.playing && !e.recording && history().isTracking) {
        e.pos = Math.max(0, e.time());
        e.begin(0.005);
      }
      setSaved(false);
      clearTimeout(timer);
      timer = window.setTimeout(
        () =>
          persist(p)
            .then(() => {
              if (current() === p) setSaved(true);
            })
            .catch((err) => setMessage(String(err))),
        350,
      );
    });
    let frame = 0,
      last = 0;
    function update() {
      const s = e.time(),
        project = current();
      if (
        e.playing &&
        !e.recording &&
        !e.loop &&
        s >
          Math.max(
            1,
            ...project.tracks.flatMap((t) =>
              t.clips.map((c) => c.startTimeSec + c.durationSec),
            ),
          ) +
            3
      ) {
        e.pause();
        e.pos = 0;
        refresh();
      }
      if (time.current) time.current.textContent = clock(s);
      last = Math.max(e.peak, last * 0.94);
      const db = 20 * Math.log10(last);
      if (meter.current)
        meter.current.style.width =
          Math.max(0, Math.min(100, (db + 50) * 2)) + "%";
      if (peak.current) {
        peak.current.textContent = db < -60 ? "−∞" : db.toFixed(1);
        peak.current.style.color = db >= 0 ? "#ff706e" : "";
      }
      frame = requestAnimationFrame(update);
    }
    update();
    const flush = () => {
      if (current().id) void persist(current());
    };
    window.addEventListener("pagehide", flush);
    return () => {
      off();
      cancelAnimationFrame(frame);
      window.removeEventListener("pagehide", flush);
    };
  }, []);
  function add() {
    const a = track("Vocal " + (p.tracks.length + 1), p.tracks.length);
    edit((p) => p.tracks.push(a));
    select(a.id, "");
  }
  async function importFiles(files: File[]) {
    for (const f of files) {
      const a = await upload(p.id, f);
      if (/\.mp3$/i.test(f.name) && (f.size * 8) / a.durationSec < 192000)
        setMessage(
          "Low-bitrate MP3. WAV or FLAC usually separates more cleanly.",
        );
      const row = track(
        f.name.replace(/\.\w+$/, ""),
        p.tracks.length,
        "original",
      );
      row.clips = [clip(a)];
      edit((p) => {
        p.assets[a.id] = a;
        p.tracks.push(row);
      });
      select(row.id, row.clips[0].id);
      await decode(a);
    }
  }
  function modify(action: string) {
    if (!c) return;
    const at = e.time() - c.startTimeSec;
    if (action === "split" && (at <= 0.005 || at >= c.durationSec - 0.005)) {
      setMessage("Place the playhead inside the selected clip.");
      return;
    }
    edit((p) => {
      const row = p.tracks.find((a) => a.id === t.id)!,
        v = row.clips.find((v) => v.id === c.id)!;
      if (action === "delete") {
        row.clips = row.clips.filter((v) => v.id !== cid);
        setCid("");
        return;
      }
      const next = {
        ...v,
        id: id(),
        startTimeSec: v.startTimeSec + v.durationSec,
      };
      if (action === "split") {
        next.startTimeSec = v.startTimeSec + at;
        next.offsetSec += at;
        next.durationSec -= at;
        v.durationSec = at;
        v.fadeOutSec = next.fadeInSec = 0.003;
      }
      row.clips.push(next);
      setCid(next.id);
    });
  }
  async function stop(reset = false) {
    if (e.recording) {
      const { start, file } = e.take(),
        row = p.tracks.find((t) => t.id === armed.current)!;
      const a = await upload(p.id, file),
        v = clip(a, Math.max(0, start));
      v.offsetSec = Math.min(a.durationSec, Math.max(0, -start));
      v.durationSec -= v.offsetSec;
      edit((p) => {
        p.assets[a.id] = a;
        p.tracks.find((t) => t.id === row.id)!.clips.push(v);
      });
      select(row.id, v.id);
      await decode(a);
    } else e.pause();
    if (reset) e.pos = 0;
    refresh();
  }
  async function play() {
    if (e.playing) return stop();
    await e.init();
    if (e.loop && (e.pos >= e.right || e.pos < e.left)) e.pos = e.left;
    e.begin();
  }
  async function record() {
    if (e.recording) return stop();
    if (!p.tracks.some((t) => t.armed)) {
      const row = track("Vocal take", p.tracks.length, "vocal_lead");
      row.armed = true;
      edit((p) => p.tracks.push(row));
      select(row.id, "");
    }
    armed.current = current().tracks.find((t) => t.armed)!.id;
    await e.capture();
  }
  useEffect(() => {
    function key(ev: KeyboardEvent) {
      if (
        busy ||
        modal ||
        ev.target instanceof HTMLInputElement ||
        ev.target instanceof HTMLSelectElement
      )
        return;
      const k = ev.key.toLowerCase(),
        cmd = ev.metaKey || ev.ctrlKey;
      if (k === " ") run(play);
      else if (e.recording) return;
      else if (k === "s" && !cmd) modify("split");
      else if (cmd && k === "d") modify("duplicate");
      else if (k === "backspace" || k === "delete") modify("delete");
      else if (cmd && k === "z")
        ev.shiftKey ? history().redo() : history().undo();
      else return;
      ev.preventDefault();
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  async function process(mode: string, cleanup: boolean, parts?: string[]) {
    if (!c) return;
    setModal("");
    const result = await job(
      "/projects/" + p.id + (cleanup ? "/cleanup" : "/stems"),
      { clip: c, mode, parts },
      setBusy,
    );
    const assets: Asset[] = cleanup ? [result] : result;
    e.pause();
    edit((p) => {
      const row = p.tracks.find((v) => v.id === t.id)!;
      for (const a of assets) {
        p.assets[a.id] = a;
        if (cleanup) {
          const v = row.clips.find((v) => v.id === cid)!;
          v.cleanedAssetId = a.id;
          v.cleanupBlend = 1;
        } else {
          row.muted = true;
          const stem = track(a.name, p.tracks.length, "stem");
          stem.clips = [
            {
              ...clip(a, c.startTimeSec),
              durationSec: Math.min(c.durationSec, a.durationSec),
            },
          ];
          stem.muted =
            /vocal/i.test(a.name) &&
            !["4stem", "6stem", "families"].includes(mode);
          p.tracks.push(stem);
        }
      }
    });
    // Retain completed stems even if the browser loses its connection during decoding.
    await persist(current());
    for (const a of assets) await decode(a);
  }
  async function render(preview: boolean) {
    e.pause();
    const r = await job(
      "/projects/" + p.id + (preview ? "/preview" : "/master"),
      { project: p, start: e.pos },
      setBusy,
    );
    if (preview) {
      setModal("Audition");
      setTimeout(() => {
        if (player.current) {
          player.current.src = exportUrl(p.id, r.name + ".wav");
          player.current.play().catch(() => {});
        }
      }, 50);
    } else setResult(r);
  }
  function btn(
    label: string,
    icon: ReactNode,
    fn: () => void,
    active = false,
    disabled = false,
  ) {
    return (
      <button
        title={label}
        aria-label={label}
        disabled={disabled}
        className={active ? "active" : ""}
        onClick={fn}
      >
        {icon}
      </button>
    );
  }
  const toggle = (key: "click" | "count" | "monitor" | "loop") => {
    e[key] = !e[key];
    if (e.playing && !e.recording) e.seek(e.time());
    refresh();
  };
  const grid = snap === "Beat" ? 60 / p.bpm : snap === "Second" ? 1 : 0;
  return (
    <main
      onDragOver={(ev) => ev.preventDefault()}
      onDrop={(ev) => {
        ev.preventDefault();
        if (!busy && !e.recording)
          run(
            () => importFiles([...ev.dataTransfer.files]),
            "Importing audio…",
          );
      }}
    >
      <header>
        <div className="brand">
          <span>
            <AudioLines size={23} strokeWidth={2.5} />
          </span>
          Overdub
        </div>
        <button
          className="project"
          disabled={e.recording}
          onClick={() =>
            run(async () => {
              setProjects(await request("/projects"));
              setModal("Projects");
            })
          }
        >
          <FolderOpen size={16} />
          {p.name}
          <ChevronDown size={14} />
        </button>
        <div className="saved">
          <Check size={14} />
          {saved ? "Saved locally" : "Saving…"}
        </div>
        <div className="ml-auto flex gap-2">
          {btn(
            "Undo · ⌘Z",
            <Undo2 />,
            () => history().undo(),
            false,
            e.recording || !history().pastStates.length,
          )}
          {btn(
            "Redo · ⇧⌘Z",
            <Redo2 />,
            () => history().redo(),
            false,
            e.recording || !history().futureStates.length,
          )}
          <i />
          {btn(
            "Recording settings",
            <Settings2 />,
            () => setModal("Recording settings"),
            false,
            e.recording,
          )}
          <button
            className="outline"
            disabled={e.recording}
            onClick={() => file.current?.click()}
          >
            <Upload />
            Import audio
          </button>
          <input
            hidden
            ref={file}
            type="file"
            multiple
            accept=".wav,.flac,.aif,.aiff,.mp3,.m4a"
            onChange={(ev) => {
              const files = [...ev.target.files!];
              ev.target.value = "";
              run(() => importFiles(files), "Importing audio…");
            }}
          />
          <button
            className="primary"
            disabled={e.recording}
            onClick={() => {
              setResult(undefined);
              setModal("Render master");
            }}
          >
            <Download />
            Export
          </button>
        </div>
      </header>
      <div className="transport">
        <div className="flex items-center gap-2">
          <label className="bpm">
            <input
              type="number"
              aria-label="Tempo"
              min="30"
              max="300"
              key={p.bpm}
              defaultValue={p.bpm}
              onBlur={(ev) =>
                edit(
                  (p) =>
                    (p.bpm = Math.max(30, Math.min(300, +ev.target.value))),
                )
              }
              onKeyDown={(ev) => {
                if (ev.key === "Enter") ev.currentTarget.blur();
              }}
            />{" "}
            BPM
          </label>
          {btn("Metronome", <Metronome />, () => toggle("click"), e.click)}
          {btn("Four-beat count-in", "1234", () => toggle("count"), e.count)}
        </div>
        <div className="flex items-center gap-2">
          {btn(
            "Return to start",
            <SkipBack fill="currentColor" />,
            () => e.seek(0),
            false,
            e.recording,
          )}
          {btn("Stop", <Square fill="currentColor" />, () =>
            run(() => stop(true)),
          )}
          <button
            className="play"
            title={e.playing ? "Pause" : "Play"}
            onClick={() => run(play)}
          >
            {e.playing ? (
              <Pause fill="currentColor" />
            ) : (
              <Play fill="currentColor" />
            )}
          </button>
          <button
            title="Record"
            className={"record " + (e.recording ? "on" : "")}
            onClick={() => run(record, "Opening microphone…")}
          >
            <Circle fill="currentColor" />
          </button>
          {btn(
            "Loop region",
            <Repeat2 />,
            () => setModal("Loop region"),
            e.loop,
            false,
          )}
          <span className="clock" ref={time}>
            00:00.000
          </span>
        </div>
        <div className="master">
          <div>
            <span>MASTER</span>
            <span ref={peak} /> dB
          </div>
          <div className="meter">
            <div ref={meter} />
          </div>
        </div>
      </div>
      <div className="tools">
        {btn(
          "Split at playhead · S",
          <Scissors />,
          () => modify("split"),
          false,
          !c || e.recording,
        )}
        {btn(
          "Duplicate · ⌘D",
          <Copy />,
          () => modify("duplicate"),
          false,
          !c || e.recording,
        )}
        {btn(
          "Delete clip",
          <Trash2 />,
          () => modify("delete"),
          false,
          !c || e.recording,
        )}
        <i />
        <button
          disabled={!c || e.recording}
          onClick={() => setModal("Clip tools")}
        >
          <WandSparkles />
          AI tools
        </button>
        <button
          disabled={!c || e.recording}
          onClick={() => {
            e.pause();
            setModal("Stem splitter");
          }}
        >
          <AudioLines />
          Stem splitter
        </button>
        {c && (
          <small>
            {c.durationSec.toFixed(2)} s · {c.gainDb.toFixed(1)} dB
          </small>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Magnet size={15} />
          <select
            aria-label="Snap"
            value={snap}
            onChange={(ev) => setSnap(ev.target.value)}
          >
            {["Off", "Second", "Beat"].map((a) => (
              <option key={a} value={a}>
                Snap {a}
              </option>
            ))}
          </select>
          <i />
          {btn("Zoom out", <Minus />, () => setZoom(Math.max(0.5, zoom / 1.5)))}
          <input
            aria-label="Zoom"
            type="range"
            min=".5"
            max="12"
            step=".1"
            value={zoom}
            onChange={(ev) => setZoom(+ev.target.value)}
          />
          {btn("Zoom in", <Plus />, () => setZoom(Math.min(12, zoom * 1.5)))}
          <i />
          {btn(
            "Mixer",
            <>
              <SlidersHorizontal />
              Mixer
            </>,
            () => setRack(!rack),
            rack,
          )}
        </div>
      </div>
      <Timeline
        selected={cid}
        tid={t?.id}
        select={select}
        zoom={zoom}
        snap={grid}
        add={add}
        version={version}
      />
      {rack && t && (
        <Rack
          track={t}
          entries={entries}
          scan={() =>
            run(
              async () => setEntries(await job("/plugins", {}, setBusy)),
              "Scanning plugins…",
            )
          }
          preview={() => run(() => render(true), "Rendering preview…")}
        />
      )}
      <footer>
        <span className="dot" />
        Local engine <i /> 48 kHz <i /> 32-bit float{" "}
        <span className="ml-auto">
          {e.recording ? "Recording PCM" : p.tracks.length + " tracks"}
        </span>
        <i /> Space to play · S to split
      </footer>
      {modal && (
        <div
          className="shade"
          onMouseDown={(ev) => {
            if (ev.target === ev.currentTarget) setModal("");
          }}
        >
          <section
            role="dialog"
            aria-label={modal}
            className={modal === "Stem splitter" ? "dialog splitter" : "dialog"}
          >
            <h2>
              {modal}
              {btn("Close", <X />, () => setModal(""))}
            </h2>
            {modal === "Stem splitter" && c && (
              <StemSplitter
                pid={p.id}
                clip={c}
                name={p.assets[c.assetId].name}
                insert={(parts) => process("families", false, parts)}
                run={run}
                progress={setBusy}
              />
            )}
            {modal === "Projects" && (
              <>
                <label>
                  Session name
                  <input
                    value={p.name}
                    onChange={(ev) => edit((p) => (p.name = ev.target.value))}
                  />
                </label>
                {projects.map((v) => (
                  <button key={v.id} onClick={() => run(() => open(v))}>
                    <FolderOpen />
                    {v.name}
                  </button>
                ))}
                <label>
                  New project
                  <input
                    value={name}
                    onChange={(ev) => setName(ev.target.value)}
                  />
                </label>
                <button
                  className="primary"
                  onClick={() => run(() => open(undefined, name))}
                >
                  Create project
                </button>
              </>
            )}
            {modal === "Recording settings" && (
              <>
                <p>
                  Arm a track with R or press Record to create a new vocal
                  track. Use headphones for dry monitoring.
                </p>
                <button
                  className={e.monitor ? "active" : ""}
                  onClick={() => toggle("monitor")}
                >
                  <Mic /> Dry monitor · {e.monitor ? "On" : "Off"}
                </button>
                <label>
                  Recording offset (ms)
                  <input
                    type="number"
                    min="0"
                    value={p.recordingLatencyOffsetMs}
                    onChange={(ev) =>
                      edit(
                        (p) =>
                          (p.recordingLatencyOffsetMs = Math.max(
                            0,
                            +ev.target.value,
                          )),
                      )
                    }
                  />
                </label>
                <p>
                  Route the output back into the mic input at low volume.
                  Calibration plays one click.
                </p>
                <button
                  className="primary"
                  onClick={() =>
                    run(async () => {
                      const ms = await e.capture(true);
                      if (ms !== undefined)
                        edit(
                          (p) => (p.recordingLatencyOffsetMs = +ms.toFixed(4)),
                        );
                    }, "Listening for loopback…")
                  }
                >
                  Calibrate latency
                </button>
              </>
            )}
            {modal === "Loop region" && (
              <>
                {(["left", "right"] as const).map((k) => (
                  <label key={k}>
                    {k === "left" ? "Start" : "End"} (seconds)
                    <input
                      type="number"
                      step=".1"
                      min="0"
                      value={e[k]}
                      onChange={(ev) => {
                        e[k] = Math.max(0, +ev.target.value);
                        refresh();
                      }}
                    />
                  </label>
                ))}
                {c && (
                  <button
                    onClick={() => {
                      e.left = c.startTimeSec;
                      e.right = e.left + c.durationSec;
                      refresh();
                    }}
                  >
                    Use selected clip
                  </button>
                )}
                <button
                  className="primary"
                  disabled={e.right - e.left < 0.01}
                  onClick={() => {
                    e.loop = true;
                    e.seek(e.left);
                    refresh();
                    setModal("");
                  }}
                >
                  Loop region
                </button>
                <button
                  onClick={() => {
                    e.loop = false;
                    e.seek(e.time());
                    setModal("");
                  }}
                >
                  Disable loop
                </button>
              </>
            )}
            {modal === "Clip tools" && c && (
              <>
                <p>
                  Separate {c.durationSec.toFixed(2)} seconds. First use
                  downloads model weights to this computer.
                </p>
                <button
                  onClick={() => {
                    e.pause();
                    setModal("Stem splitter");
                  }}
                >
                  Stem splitter · 12 parts
                </button>
                {Object.entries({
                  "2stem": "Vocals + instrumental · MDX-Net (67 MB)",
                  clean_inst: "Clean instrumental · RoFormer ensemble",
                  karaoke: "Karaoke · keep backing vocals",
                  "4stem": "Split into 4 stems",
                  "6stem": "Split into 6 stems",
                }).map(([k, v]) => (
                  <button key={k} onClick={() => run(() => process(k, false))}>
                    {v}
                  </button>
                ))}
                <h3>Vocal cleanup · full source</h3>
                {["dereverb", "denoise", "both"].map((k) => (
                  <button key={k} onClick={() => run(() => process(k, true))}>
                    {k}
                  </button>
                ))}
                {c.cleanedAssetId && (
                  <label>
                    Clean blend · {Math.round(c.cleanupBlend * 100)}%
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step=".01"
                      value={c.cleanupBlend}
                      onChange={(ev) =>
                        edit(
                          (p) =>
                            (p.tracks
                              .find((a) => a.id === t.id)!
                              .clips.find((v) => v.id === cid)!.cleanupBlend =
                              +ev.target.value),
                        )
                      }
                    />
                  </label>
                )}
              </>
            )}
            {modal === "Audition" && <audio ref={player} controls loop />}
            {modal === "Render master" && (
              <>
                <p>48 kHz / 24-bit WAV and 320 kbps MP3 · −1 dBTP ceiling</p>
                <select
                  value={p.masterTargetLufs}
                  onChange={(ev) => {
                    setResult(undefined);
                    edit(
                      (p) =>
                        (p.masterTargetLufs = +ev.target.value as
                          -14 | -11 | -9),
                    );
                  }}
                >
                  <option value="-14">Streaming · −14 LUFS</option>
                  <option value="-11">Balanced · −11 LUFS</option>
                  <option value="-9">Club · −9 LUFS</option>
                </select>
                <button
                  className="primary"
                  onClick={() => run(() => render(false), "Mastering locally…")}
                >
                  Render master
                </button>
                {result && (
                  <>
                    <p>
                      {result.lufs ?? "Silent"} LUFS · {result.dbtp} dBTP
                    </p>
                    {["wav", "mp3"].map((ext) => (
                      <a
                        key={ext}
                        href={exportUrl(p.id, result.name + "." + ext)}
                      >
                        Download {ext.toUpperCase()}
                      </a>
                    ))}
                  </>
                )}
              </>
            )}
          </section>
        </div>
      )}
      {busy && (
        <div className="shade">
          <div className="loading">{busy}</div>
        </div>
      )}
      {message && (
        <div className="notice" role="alert">
          {message}
          {btn("Dismiss", <X />, () => setMessage(""))}
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
