import { useEffect, useRef, useState } from "react";
import { Play, Square, AudioLines } from "lucide-react";
import { job, type Asset, type Clip } from "../store";
import { clock } from "./Timeline";
import { engine } from "../audio/engine";

const names = [
  "Lead Vocals",
  "Backing Vocals",
  "Drums",
  "Bass",
  "Guitar",
  "Keyboard",
  "Percussion",
  "Strings",
  "Synth",
  "FX",
  "Brass",
  "Woodwinds",
];
type Props = {
  pid: string;
  clip: Clip;
  name: string;
  insert: (parts: string[]) => Promise<void>;
  run: (fn: () => Promise<unknown>, label?: string) => Promise<void>;
  progress: (label: string) => void;
};
export function StemSplitter({
  pid,
  clip,
  name,
  insert,
  run,
  progress,
}: Props) {
  const [selected, select] = useState(names);
  const [playing, setPlaying] = useState("");
  const audio = useRef<HTMLAudioElement>(null);
  const demos = useRef<Asset[]>([]);
  const duration = Math.min(4, clip.durationSec);
  const [offset] = useState(() =>
    Math.min(
      Math.max(engine.time() - clip.startTimeSec, 0),
      clip.durationSec - duration,
    ),
  );
  useEffect(() => {
    const player = audio.current;
    return () => player?.pause();
  }, []);
  function stop() {
    audio.current?.pause();
    setPlaying("");
  }
  async function audition(part: string) {
    stop();
    if (part === playing) return;
    if (!demos.current.length) {
      demos.current = await job(
        "/projects/" + pid + "/stems",
        {
          mode: "families",
          parts: names,
          clip: {
            ...clip,
            offsetSec: clip.offsetSec + offset,
            durationSec: duration,
          },
        },
        progress,
      );
    }
    const asset = demos.current.find((a) => a.name === part);
    if (!asset || !audio.current) throw Error("No demo available for " + part);
    audio.current.src = asset.url;
    await audio.current.play();
    setPlaying(part);
  }
  return (
    <div className="stem-panel">
      <div className="stem-source">
        <AudioLines size={19} />
        <b className="truncate">{name}</b>
        <span>{clock(clip.durationSec)}</span>
      </div>
      <div className="stem-actions">
        <span>{selected.length} of 12 selected</span>
        <button onClick={() => select(selected.length === 12 ? [] : names)}>
          {selected.length === 12 ? "Clear all" : "Select all"}
        </button>
      </div>
      <div className="stem-grid">
        {names.map((part, i) => (
          <div
            key={part}
            className={"stem-item " + (selected.includes(part) ? "picked" : "")}
          >
            <label>
              <input
                type="checkbox"
                checked={selected.includes(part)}
                onChange={() =>
                  select(
                    selected.includes(part)
                      ? selected.filter((s) => s !== part)
                      : [...selected, part],
                  )
                }
              />
              {part}
              {i >= 10 && <sup>*</sup>}
            </label>
            <button
              aria-label={(playing === part ? "Stop " : "Demo ") + part}
              onClick={() => run(() => audition(part), "Preparing demos…")}
              className={playing === part ? "active" : ""}
            >
              {playing === part ? <Square /> : <Play />}
              {playing === part ? "Stop" : "Demo"}
            </button>
          </div>
        ))}
      </div>
      <audio ref={audio} onEnded={stop} onError={() => setPlaying("")} />
      <p>
        Demos use {+duration.toFixed(2)} seconds from{" "}
        {clock(clip.startTimeSec + offset)}. The first demo prepares all 12
        parts. A full split can take several minutes.
      </p>
      <p>
        Keyboard covers piano, Synth includes other keys, and Percussion targets
        pitched percussion. *Brass and woodwinds are estimated from a shared
        wind stem and can overlap.
      </p>
      <button
        className="primary"
        disabled={!selected.length}
        onClick={() => {
          stop();
          run(() => insert(selected), "Separating selected stems…");
        }}
      >
        Split {selected.length} {selected.length === 1 ? "stem" : "stems"} into
        tracks
      </button>
      <small>DeFormer-S by Meta · CC BY-NC 4.0 · Noncommercial use only</small>
    </div>
  );
}
