import { useState } from "react";
import { Power, Plus, Trash2, AudioLines } from "lucide-react";
import { edit, id, type Plugin, type Track, useProject } from "../store";
export type Entry = {
  id: string;
  name: string;
  path: string;
  params: Plugin["params"];
};
export function Rack({
  track,
  entries,
  scan,
  preview,
}: {
  track?: Track;
  entries: Entry[];
  scan: () => void;
  preview: () => void;
}) {
  const p = useProject((s) => s.p),
    [master, setMaster] = useState(false),
    [native, setNative] = useState(false);
  const t = track,
    f = t?.fx,
    chain = master ? p.masterPlugins : (t?.plugins ?? []);
  function change(fn: (t: Track) => void) {
    edit((p) => fn(p.tracks.find((a) => a.id === t?.id)!));
  }
  function plugins(fn: (chain: Plugin[]) => void) {
    edit((p) =>
      fn(
        master
          ? p.masterPlugins
          : p.tracks.find((a) => a.id === t?.id)!.plugins,
      ),
    );
  }
  function slider(
    label: string,
    v: number,
    min: number,
    max: number,
    step: number,
    set: (n: number) => void,
  ) {
    return (
      <label className="control" key={label}>
        {label}
        <output>{+v.toFixed(2)}</output>
        <input
          type="range"
          value={v}
          min={min}
          max={max}
          step={step}
          onChange={(ev) => set(+ev.target.value)}
        />
      </label>
    );
  }
  function power(key: "compressor" | "reverbSend" | "delaySend") {
    return (
      <button
        title="Toggle effect"
        className={f?.[key].enabled ? "active" : ""}
        onClick={() => change((t) => (t.fx[key].enabled = !t.fx[key].enabled))}
      >
        <Power size={13} />
      </button>
    );
  }
  return (
    <section className="rack">
      <div className="rackhead">
        <AudioLines size={16} color={master ? "#ddd" : t?.color} />
        <b>{master ? "Master" : t?.name}</b>
        <button
          className={!master && !native ? "active" : ""}
          onClick={() => {
            setMaster(false);
            setNative(false);
          }}
        >
          Channel strip
        </button>
        <button
          className={native ? "active" : ""}
          onClick={() => setNative(true)}
        >
          Plugins ({chain.length})
        </button>
        <button
          className={master ? "active" : ""}
          onClick={() => setMaster(!master)}
        >
          Master bus
        </button>
        <button className="ml-auto" onClick={preview}>
          Preview 5s region
        </button>
      </div>
      <div className="modules">
        {native ? (
          <>
            <article>
              <h3>VST3 / Audio Units</h3>
              <button onClick={scan}>Scan installed plugins</button>
              <select
                aria-label="Add plugin"
                value=""
                onChange={(ev) => {
                  const entry = entries.find((v) => v.id === ev.target.value);
                  if (entry)
                    plugins((c) =>
                      c.push({
                        id: id(),
                        enabled: true,
                        pluginId: entry.id,
                        path: entry.path,
                        params: { ...entry.params },
                      }),
                    );
                }}
              >
                <option value="" disabled>
                  Add plugin…
                </option>
                {entries.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.id}
                  </option>
                ))}
              </select>
            </article>
            {chain.map((slot, i) => (
              <article key={slot.id}>
                <h3>
                  {slot.pluginId}
                  <button
                    title="Bypass"
                    className={slot.enabled ? "active" : ""}
                    onClick={() =>
                      plugins((c) => (c[i].enabled = !slot.enabled))
                    }
                  >
                    <Power size={14} />
                  </button>
                  <button
                    title="Remove"
                    onClick={() => plugins((c) => c.splice(i, 1))}
                  >
                    <Trash2 size={14} />
                  </button>
                </h3>
                {Object.entries(slot.params).map(([key, v]) => {
                  const set = (x: typeof v) =>
                    plugins((c) => (c[i].params[key] = x));
                  return typeof v === "number" ? (
                    <div key={key}>
                      {slider(
                        key,
                        v,
                        Math.min(-100, v),
                        Math.max(100, v),
                        0.01,
                        set,
                      )}
                      <input
                        aria-label={key}
                        type="number"
                        step="any"
                        value={v}
                        onChange={(ev) => set(+ev.target.value)}
                      />
                    </div>
                  ) : (
                    <label key={key}>
                      {key}
                      <input
                        type={typeof v === "boolean" ? "checkbox" : "text"}
                        checked={!!v}
                        value={String(v)}
                        onChange={(ev) =>
                          set(
                            typeof v === "boolean"
                              ? ev.target.checked
                              : ev.target.value,
                          )
                        }
                      />
                    </label>
                  );
                })}
              </article>
            ))}
          </>
        ) : master ? (
          <article>
            <h3>Master output</h3>
            {slider("Level · dB", p.masterVolumeDb, -80, 6, 0.5, (v) =>
              edit((p) => (p.masterVolumeDb = v)),
            )}
            <button onClick={() => setNative(true)}>
              <Plus size={14} /> Native plugins
            </button>
          </article>
        ) : (
          t &&
          f && (
            <>
              <article>
                <h3>Channel</h3>
                <input
                  aria-label="Track name"
                  value={t.name}
                  onChange={(ev) => change((t) => (t.name = ev.target.value))}
                />
                {slider("Volume · dB", t.volumeDb, -80, 6, 0.5, (v) =>
                  change((t) => (t.volumeDb = v)),
                )}
                {slider("Pan", t.pan, -1, 1, 0.01, (v) =>
                  change((t) => (t.pan = v)),
                )}
                <button
                  className={t.invert ? "active" : ""}
                  onClick={() => change((t) => (t.invert = !t.invert))}
                >
                  Ø Invert phase
                </button>
              </article>
              <article>
                <h3>Equalizer</h3>
                {slider("High-pass · Hz", f.highPassHz, 20, 250, 1, (v) =>
                  change((t) => (t.fx.highPassHz = v)),
                )}
                {(
                  ["lowGainDb", "midFreqHz", "midGainDb", "highGainDb"] as const
                ).map((k, i) =>
                  slider(
                    ["Low · dB", "Mid · Hz", "Mid · dB", "High · dB"][i],
                    f.eq[k],
                    i === 1 ? 200 : -18,
                    i === 1 ? 8000 : 18,
                    i === 1 ? 10 : 0.5,
                    (v) => change((t) => (t.fx.eq[k] = v)),
                  ),
                )}
              </article>
              <article>
                <h3>Compressor {power("compressor")}</h3>
                {(
                  [
                    "thresholdDb",
                    "ratio",
                    "attackMs",
                    "releaseMs",
                    "makeupGainDb",
                  ] as const
                ).map((k, i) =>
                  slider(
                    [
                      "Threshold · dB",
                      "Ratio",
                      "Attack · ms",
                      "Release · ms",
                      "Makeup · dB",
                    ][i],
                    f.compressor[k],
                    [-60, 1, 1, 5, 0][i],
                    [0, 20, 200, 1000, 24][i],
                    i === 1 ? 0.1 : 1,
                    (v) => change((t) => (t.fx.compressor[k] = v)),
                  ),
                )}
              </article>
              <article>
                <h3>Reverb {power("reverbSend")}</h3>
                <select
                  value={f.reverbSend.preset}
                  onChange={(ev) =>
                    change((t) => (t.fx.reverbSend.preset = ev.target.value))
                  }
                >
                  {["room", "plate", "hall"].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                {slider("Send A", f.reverbSend.mix, 0, 1, 0.01, (v) =>
                  change((t) => (t.fx.reverbSend.mix = v)),
                )}
              </article>
              <article>
                <h3>Stereo delay {power("delaySend")}</h3>
                <select
                  value={f.delaySend.division}
                  onChange={(ev) =>
                    change((t) => (t.fx.delaySend.division = ev.target.value))
                  }
                >
                  {["1/4", "1/8", "1/8d"].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                {slider("Send B", f.delaySend.mix, 0, 1, 0.01, (v) =>
                  change((t) => (t.fx.delaySend.mix = v)),
                )}
                {slider("Feedback", f.delaySend.feedback, 0, 0.9, 0.01, (v) =>
                  change((t) => (t.fx.delaySend.feedback = v)),
                )}
              </article>
            </>
          )
        )}
      </div>
    </section>
  );
}
