/**
 * Expected-chord test bench: `useExpectedChord` / `ExpectedChordDetector` on a
 * real mic, for trying piano and guitar against the detector and logging
 * attempts for threshold tuning. Served by the playground dev server at
 * /listen.html (`pnpm dev`, or `pnpm dev:https` for a phone on the LAN — the
 * mic needs a secure context off localhost); not part of the chordl.app build.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { PianoKeyboard, startPlayback, useExpectedChord } from "@pepperhorn/chordl-react";
import type { ExpectedChordListener, PlaybackController, PlaybackInstrument, PlaybackMode } from "@pepperhorn/chordl-react";
import {
  ChordListener, EXPECTED_CHORD_DEFAULTS, noteNameToPitchClass, parseChordSymbol, spellChord,
} from "@pepperhorn/chordl-listen";
import type { ColorTheme } from "@pepperhorn/chordl-core";
import type {
  ExpectedChordResult, FrameAnalysis, ListenerStatus, ParsedChord,
} from "@pepperhorn/chordl-listen";

// ------------------------------------------------------------------ constants

const ROOTS = ["C", "C#", "Db", "D", "Eb", "E", "F", "F#", "Gb", "G", "G#", "Ab", "A", "Bb", "B"];
const QUALITIES: Array<{ id: string; suffix: string }> = [
  { id: "maj", suffix: "" }, { id: "m", suffix: "m" }, { id: "7", suffix: "7" },
  { id: "maj7", suffix: "maj7" }, { id: "m7", suffix: "m7" }, { id: "6", suffix: "6" },
  { id: "m6", suffix: "m6" }, { id: "sus2", suffix: "sus2" }, { id: "sus4", suffix: "sus4" },
  { id: "dim", suffix: "dim" }, { id: "dim7", suffix: "dim7" }, { id: "aug", suffix: "aug" },
  { id: "m7b5", suffix: "m7b5" }, { id: "add9", suffix: "add9" }, { id: "9", suffix: "9" },
];
const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

/** Keyboard spans C2 (MIDI 36) to B5: a guitar's low E and a piano's comfortable range. */
const KEYBOARD_LOW_MIDI = 36;
const KEYBOARD_OCTAVES = 4;

const COLOR = {
  expected: { white: "#9cc0f5", black: "#3b6fd8" },
  heard: { white: "#7fdc98", black: "#1b8a3a" },
  extra: { white: "#f5a3a3", black: "#c62828" },
  idleWhite: "#fafafa",
  idleBlack: "#222222",
};

interface DetectorSettings {
  threshold: number;
  windowMs: number;
  sustainFrames: number;
  toneFrames: number;
  minToneSalience: number;
  extraRatio: number;
  requireBass: boolean;
  acceptPitchOnly: boolean;
}

const DEFAULT_SETTINGS: DetectorSettings = {
  threshold: EXPECTED_CHORD_DEFAULTS.threshold,
  windowMs: EXPECTED_CHORD_DEFAULTS.windowMs,
  sustainFrames: EXPECTED_CHORD_DEFAULTS.sustainFrames,
  toneFrames: EXPECTED_CHORD_DEFAULTS.toneFrames,
  minToneSalience: EXPECTED_CHORD_DEFAULTS.minToneSalience,
  extraRatio: EXPECTED_CHORD_DEFAULTS.extraRatio,
  requireBass: EXPECTED_CHORD_DEFAULTS.requireBass,
  acceptPitchOnly: EXPECTED_CHORD_DEFAULTS.acceptPitchOnly,
};

type InstrumentTag = "piano" | "guitar" | "other";

interface LogEntry {
  n: number;
  at: string;
  instrument: InstrumentTag;
  expected: string;
  result: string;
  matchConfidence: number;
  mode: string | null;
  style: { block: number; broken: number };
  timeToMatchMs: number | null;
  elapsedMs: number;
  heard: string[];
  missing: string[];
  extra: string[];
  bass: string | null;
  inversionMatch: boolean | null;
  detected: string | null;
  agreement: string;
  settings: DetectorSettings;
}

// ------------------------------------------------------------------ helpers

/** A reference voicing: slash bass in octave 3, then the chord tones stacked upward. */
function voicingFor(parsed: ParsedChord): Array<{ midi: number; name: string }> {
  const names = spellChord(parsed);
  const out: Array<{ midi: number; name: string }> = [];
  let floor: number;
  if (parsed.bass != null) {
    const bass = 48 + parsed.bass;
    out.push({ midi: bass, name: parsed.bassName ?? SHARP_NAMES[parsed.bass] });
    floor = bass;
  } else {
    floor = 47; // root lands in C3..B3
  }
  parsed.pitchClasses.forEach((pc, i) => {
    let midi = floor + 1 + ((pc - (floor + 1)) % 12 + 12) % 12;
    if (midi <= floor) midi += 12;
    out.push({ midi, name: names[i] ?? SHARP_NAMES[pc] });
    floor = midi;
  });
  return out;
}

/** "note:octave" relative to the keyboard's first C, as mapHighlights expects. */
function keyFor(midi: number): string | null {
  const rel = Math.floor((midi - KEYBOARD_LOW_MIDI) / 12);
  if (rel < 0 || rel >= KEYBOARD_OCTAVES) return null;
  return `${SHARP_NAMES[midi % 12]}:${rel}`;
}

function pcOfKeyName(note: string): number {
  return noteNameToPitchClass(note) ?? -1;
}

function pick<T>(xs: readonly T[]): T {
  return xs[Math.floor(Math.random() * xs.length)];
}

function pct(x: number): string {
  return `${Math.round(x)}%`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  }
}

// ------------------------------------------------------------------ app shell

function ListenDemo() {
  const [root, setRoot] = useState("C");
  const [quality, setQuality] = useState("maj");
  const [bass, setBass] = useState("");
  const [freeText, setFreeText] = useState("");
  const [instrument, setInstrument] = useState<InstrumentTag>("piano");
  const [active, setActive] = useState(false);
  const [settings, setSettings] = useState<DetectorSettings>(DEFAULT_SETTINGS);
  const [log, setLog] = useState<LogEntry[]>([]);

  const pickerSymbol = `${root}${QUALITIES.find((q) => q.id === quality)?.suffix ?? ""}${bass ? `/${bass}` : ""}`;
  const symbol = freeText.trim() || pickerSymbol;
  const parsed = useMemo(() => parseChordSymbol(symbol), [symbol]);

  // The last valid chord keeps the detector running while the free text is mid-edit.
  const lastValid = useRef<{ symbol: string; parsed: ParsedChord }>({ symbol: "C", parsed: parseChordSymbol("C")! });
  if (parsed) lastValid.current = { symbol, parsed };

  const randomize = () => {
    const r = pick(ROOTS);
    const q = pick(QUALITIES);
    setRoot(r);
    setQuality(q.id);
    setFreeText("");
    // One in four: an inversion, the bass on a non-root chord tone.
    const tones = spellChord(`${r}${q.suffix}`).slice(1);
    setBass(Math.random() < 0.25 && tones.length ? pick(tones) : "");
  };

  const appendLog = useCallback((entry: Omit<LogEntry, "n">) => {
    setLog((prev) => [...prev, { ...entry, n: prev.length + 1 }]);
  }, []);

  // Detector options are read once per mount; a settings change remounts the bench.
  const settingsKey = JSON.stringify(settings);

  return (
    <main className="listen-demo">
      <h1 className="listen-demo-title">Expected-chord bench</h1>
      <p className="listen-demo-subtitle">
        useExpectedChord / ExpectedChordDetector on a live mic. Pick a chord, start the mic, play it on piano or guitar.
      </p>
      {!window.isSecureContext && (
        <p className="listen-demo-warning">
          This page is not a secure context, so the browser will not offer the microphone. Use localhost, or
          run <code>pnpm dev:https</code> and open the https:// URL.
        </p>
      )}

      <section className="listen-card listen-picker">
        <h2 className="listen-card-title">Expected chord</h2>
        <div className="listen-row listen-picker-row">
          <label className="listen-field listen-field-root">Root
            <select className="listen-select listen-select-root" value={root} onChange={(e) => { setRoot(e.target.value); setFreeText(""); }}>
              {ROOTS.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
          <label className="listen-field listen-field-quality">Quality
            <select className="listen-select listen-select-quality" value={quality} onChange={(e) => { setQuality(e.target.value); setFreeText(""); }}>
              {QUALITIES.map((q) => <option key={q.id} value={q.id}>{q.id}</option>)}
            </select>
          </label>
          <label className="listen-field listen-field-bass">Bass (slash)
            <select className="listen-select listen-select-bass" value={bass} onChange={(e) => { setBass(e.target.value); setFreeText(""); }}>
              <option value="">none</option>
              {ROOTS.map((r) => <option key={r} value={r}>/{r}</option>)}
            </select>
          </label>
          <label className="listen-field listen-field-symbol">Or type a symbol
            <input
              className={`listen-input listen-input-symbol${parsed ? "" : " listen-input--invalid"}`}
              placeholder={pickerSymbol}
              value={freeText}
              onChange={(e) => setFreeText(e.target.value)}
            />
          </label>
          <button type="button" className="listen-btn listen-btn-random" onClick={randomize}>Random</button>
          <div className="listen-field listen-field-instrument">Instrument (log tag)
            <div className="listen-pill-group listen-instrument-pills">
              {(["piano", "guitar", "other"] as const).map((i) => (
                <button key={i} type="button" className={`listen-pill listen-pill-${i}`} data-active={instrument === i} onClick={() => setInstrument(i)}>{i}</button>
              ))}
            </div>
          </div>
        </div>
        {!parsed && <p className="listen-muted listen-symbol-error">"{symbol}" is not a chord symbol the detector knows; still listening for {lastValid.current.symbol}.</p>}
      </section>

      <Bench
        key={settingsKey}
        symbol={lastValid.current.symbol}
        parsed={lastValid.current.parsed}
        instrument={instrument}
        active={active}
        setActive={setActive}
        settings={settings}
        onApplySettings={setSettings}
        appendLog={appendLog}
      />

      <SessionLog log={log} clear={() => setLog([])} />
    </main>
  );
}

// ------------------------------------------------------------------ bench (owns the hook)

interface BenchProps {
  symbol: string;
  parsed: ParsedChord;
  instrument: InstrumentTag;
  active: boolean;
  setActive: (on: boolean) => void;
  settings: DetectorSettings;
  onApplySettings: (s: DetectorSettings) => void;
  appendLog: (entry: Omit<LogEntry, "n">) => void;
}

interface FrameReadout {
  loudnessDb: number;
  tuningCents: number;
  silent: boolean;
  suppressed: boolean;
}

function Bench({ symbol, parsed, instrument, active, setActive, settings, onApplySettings, appendLog }: BenchProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [playMode, setPlayMode] = useState<PlaybackMode>("block");
  const [playInstrument, setPlayInstrument] = useState<PlaybackInstrument>("acoustic_grand_piano");
  const [playError, setPlayError] = useState("");
  const [banner, setBanner] = useState<ExpectedChordResult | null>(null);
  const [listenerStatus, setListenerStatus] = useState<ListenerStatus | null>(null);
  const [frame, setFrame] = useState<FrameReadout | null>(null);

  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const frameRef = useRef<FrameAnalysis | null>(null);
  const context = useRef({ symbol, instrument, settings });
  context.current = { symbol, instrument, settings };

  // A real ChordListener, as the hook would build, with the frames teed off for
  // the level meter and tuning readout (the hook exposes neither).
  const createListener = useCallback(
    (onFrame: (a: FrameAnalysis) => void, onError: (e: Error) => void): ExpectedChordListener =>
      new ChordListener({
        onFrame: (_c, _chroma, a) => { frameRef.current = a; onFrame(a); },
        onError,
        onStatus: (s) => setListenerStatus(s),
        suppressWhile: () => isPlayingRef.current,
        playbackTailMs: EXPECTED_CHORD_DEFAULTS.playbackTailMs,
      }),
    [],
  );

  const toEntry = useCallback((r: ExpectedChordResult, expected: string): Omit<LogEntry, "n"> => ({
    at: new Date().toISOString(),
    instrument: context.current.instrument,
    expected,
    result: r.status,
    matchConfidence: r.matchConfidence,
    mode: r.mode,
    style: r.style,
    timeToMatchMs: r.timeToMatchMs ?? null,
    elapsedMs: Math.round(r.elapsedMs),
    heard: r.heardNotes.map((n) => n.name),
    missing: r.missingNames,
    extra: r.extraNames,
    bass: r.bass?.name ?? null,
    inversionMatch: r.inversionMatch ?? null,
    detected: r.detectedChord?.symbol ?? r.chordId.best,
    agreement: r.agreement,
    settings: context.current.settings,
  }), []);

  // Attempt bookkeeping for the session log: one entry per attempt.
  const attempt = useRef<{ last: ExpectedChordResult | null; expected: string; logged: boolean }>({
    last: null, expected: symbol, logged: false,
  });

  const onMatch = useCallback((r: ExpectedChordResult) => {
    setBanner(r);
    attempt.current.logged = true;
    appendLog(toEntry(r, context.current.symbol));
  }, [appendLog, toEntry]);

  const { status, result, matched, errorMsg, reset, unlock } = useExpectedChord({
    expected: symbol,
    active,
    isPlaying,
    onMatch,
    createListener,
    threshold: settings.threshold,
    windowMs: settings.windowMs,
    sustainFrames: settings.sustainFrames,
    toneFrames: settings.toneFrames,
    minToneSalience: settings.minToneSalience,
    extraRatio: settings.extraRatio,
    requireBass: settings.requireBass,
    acceptPitchOnly: settings.acceptPitchOnly,
  });

  useEffect(() => {
    const a = attempt.current;
    const finish = () => {
      const last = a.last;
      if (last && !a.logged && last.heard.length > 0) appendLog(toEntry(last, a.expected));
      a.logged = false;
      setBanner(null);
    };
    if (!result) {
      if (a.last) finish();
      a.last = null;
    } else {
      if (a.last && result.elapsedMs < a.last.elapsedMs) finish();
      a.last = result;
    }
    a.expected = context.current.symbol;
  }, [result, appendLog, toEntry]);

  // Level meter / tuning: sample the teed frame ~12 times a second.
  useEffect(() => {
    if (!active) { setFrame(null); return; }
    const id = window.setInterval(() => {
      const a = frameRef.current;
      if (a) setFrame({ loudnessDb: a.loudnessDb, tuningCents: a.tuningCents, silent: a.silent, suppressed: a.suppressed });
    }, 80);
    return () => window.clearInterval(id);
  }, [active]);

  // Reference playback, gating the detector through isPlaying.
  const voicing = useMemo(() => voicingFor(parsed), [parsed]);
  const playback = useRef<PlaybackController | null>(null);
  const play = async () => {
    playback.current?.cancel();
    setPlayError("");
    setIsPlaying(true);
    try {
      const ctrl = await startPlayback(voicing.map((v) => v.midi), { mode: playMode, instrument: playInstrument, duration: 2 });
      playback.current = ctrl;
      await ctrl.completion;
    } catch (e) {
      setPlayError((e as Error).message);
    } finally {
      setIsPlaying(false);
    }
  };
  const stopPlayback = () => playback.current?.cancel();

  // Keyboard: the reference voicing plus whatever is sounding now.
  const expectedPcs = useMemo(() => new Set(parsed.pitchClasses.concat(parsed.bass != null ? [parsed.bass] : [])), [parsed]);
  const heardPcs = useMemo(() => {
    const s = new Set<number>();
    result?.heard.forEach((h) => { if (h.role !== "extra" && h.frames > 0) s.add(h.pc); });
    result?.notes.forEach((n) => s.add(n.pc));
    return s;
  }, [result]);
  const keyboard = useMemo(() => {
    const keys: string[] = [];
    const names: string[] = [];
    const seen = new Set<number>();
    const add = (midi: number, name: string) => {
      const k = keyFor(midi);
      if (!k || seen.has(midi)) return;
      seen.add(midi);
      keys.push(k);
      names.push(name);
    };
    voicing.forEach((v) => add(v.midi, v.name));
    result?.notes.forEach((n) => { if (n.midi != null) add(n.midi, n.spelled); });
    return { keys, names };
  }, [voicing, result]);
  const theme = useMemo<ColorTheme>(() => {
    const fill = (black: boolean) => (note: string, highlighted: boolean) => {
      if (!highlighted) return black ? COLOR.idleBlack : COLOR.idleWhite;
      const pc = pcOfKeyName(note);
      const c = !expectedPcs.has(pc) ? COLOR.extra : heardPcs.has(pc) ? COLOR.heard : COLOR.expected;
      return black ? c.black : c.white;
    };
    return { name: "listen-bench", whiteKey: fill(false), blackKey: fill(true) };
  }, [expectedPcs, heardPcs]);

  const r = result;
  const shownStatus = status === "listening" ? (r?.status ?? "listening") : status;
  const meterPct = frame ? Math.max(0, Math.min(100, ((frame.loudnessDb + 100) / 90) * 100)) : 0;
  const floorPct = ((-70 + 100) / 90) * 100;

  return (
    <>
      <section className="listen-card listen-controls" style={{ marginTop: 12 }}>
        <div className="listen-row listen-controls-row">
          {!active ? (
            <button type="button" className="listen-btn listen-btn--primary listen-btn-mic-start" onClick={() => { unlock(); setActive(true); }}>
              Start mic
            </button>
          ) : (
            <button type="button" className="listen-btn listen-btn--danger listen-btn-mic-stop" onClick={() => setActive(false)}>
              Stop mic
            </button>
          )}
          <button type="button" className="listen-btn listen-btn-reset" onClick={() => { reset(); setBanner(null); }}>Reset attempt</button>
          {listenerStatus === "suspended" && (
            <button type="button" className="listen-btn listen-btn-resume" onClick={unlock}>Tap to resume audio</button>
          )}
          <span style={{ flex: 1 }} />
          <div className="listen-pill-group listen-play-mode">
            {(["block", "arpeggio"] as const).map((m) => (
              <button key={m} type="button" className={`listen-pill listen-pill-${m}`} data-active={playMode === m} onClick={() => setPlayMode(m)}>{m}</button>
            ))}
          </div>
          <select className="listen-select listen-select-play-instrument" value={playInstrument} onChange={(e) => setPlayInstrument(e.target.value as PlaybackInstrument)}>
            <option value="acoustic_grand_piano">piano</option>
            <option value="electric_guitar_clean">guitar</option>
          </select>
          {isPlaying ? (
            <button type="button" className="listen-btn listen-btn-play-stop" onClick={stopPlayback}>Stop reference</button>
          ) : (
            <button type="button" className="listen-btn listen-btn-play" onClick={play}>Play reference</button>
          )}
        </div>
        {playError && <p className="listen-muted listen-play-error">Playback failed: {playError}</p>}
        {errorMsg && <p className="listen-muted listen-mic-error">Mic: {errorMsg}</p>}

        <div className="listen-expected">
          <span className="listen-expected-symbol">{symbol}</span>
          <span className="listen-expected-tones">
            {spellChord(parsed).join(" ")}{parsed.bassName ? `, bass ${parsed.bassName}` : ""}
          </span>
        </div>
        <div className="listen-keyboard">
          <div className="listen-keyboard-inner">
            <PianoKeyboard
              size={KEYBOARD_OCTAVES * 7}
              startFrom="C"
              highlightKeys={keyboard.keys}
              displayNoteNames={keyboard.names}
              showNoteNames
              showPlayback={false}
              theme={theme}
              scale={1}
              uiTheme="light"
              className="listen-piano-keyboard"
            />
          </div>
        </div>
        <div className="listen-legend">
          <span className="listen-legend-item"><i className="listen-legend-swatch" style={{ background: COLOR.expected.black }} />expected, not heard yet</span>
          <span className="listen-legend-item"><i className="listen-legend-swatch" style={{ background: COLOR.heard.black }} />expected and heard</span>
          <span className="listen-legend-item"><i className="listen-legend-swatch" style={{ background: COLOR.extra.black }} />heard, not in the chord</span>
          <span className="listen-legend-item listen-muted">Keyboard C2–B5; colour is by pitch class.</span>
        </div>
      </section>

      {banner && (
        <div className="listen-banner" role="status">
          <span className="listen-banner-title">Matched {symbol}</span>
          <span className="listen-banner-detail">
            {banner.matchConfidence}% · {banner.mode ?? "?"} · {banner.agreement}
            {banner.timeToMatchMs != null ? ` · ${Math.round(banner.timeToMatchMs)} ms` : ""}
          </span>
        </div>
      )}

      <div className="listen-grid">
        <section className="listen-card listen-readout-match">
          <h2 className="listen-card-title">Match</h2>
          <span className={`listen-status listen-status--${shownStatus}`}>{shownStatus}{r?.suppressed ? " (suppressed: playback)" : ""}</span>
          {listenerStatus && <span className="listen-muted listen-listener-status"> · audio {listenerStatus}</span>}
          <div className="listen-big-confidence">{r ? pct(r.matchConfidence) : "–"}</div>
          <div className="listen-muted">matched: {String(matched)} · elapsed {r ? `${(r.elapsedMs / 1000).toFixed(1)} s` : "–"}</div>
          <div style={{ marginTop: 10 }}>
            <div className="listen-muted">style · mode <b>{r?.mode ?? "–"}</b></div>
            <div className="listen-bar listen-style-bar">
              <div className="listen-bar-block" style={{ width: `${r?.style.block ?? 0}%` }} />
              <div className="listen-bar-broken" style={{ width: `${r?.style.broken ?? 0}%` }} />
            </div>
            <div className="listen-muted">block {r?.style.block ?? 0}% · broken {r?.style.broken ?? 0}%</div>
          </div>
        </section>

        <section className="listen-card listen-readout-input">
          <h2 className="listen-card-title">Input</h2>
          <div className="listen-meter listen-level-meter">
            <div className="listen-meter-fill" style={{ width: `${meterPct}%` }} />
            <div className="listen-meter-floor" style={{ left: `${floorPct}%` }} title="silence floor -70 dB" />
          </div>
          <dl className="listen-kv" style={{ marginTop: 8 }}>
            <dt>level</dt><dd>{frame ? `${frame.loudnessDb.toFixed(1)} dB${frame.silent ? " (silent)" : ""}` : "–"}</dd>
            <dt>tuning</dt><dd>{frame ? `${frame.tuningCents >= 0 ? "+" : ""}${frame.tuningCents.toFixed(1)} cents` : "–"}</dd>
            <dt>playing ref</dt><dd>{String(isPlaying)}</dd>
          </dl>
        </section>

        <section className="listen-card listen-readout-notes">
          <h2 className="listen-card-title">Notes</h2>
          <div className="listen-muted">now</div>
          <div className="listen-chips listen-notes-now">
            {r?.notes.length ? r.notes.map((n) => (
              <span key={`${n.name}-${n.midi}`} className={`listen-chip ${expectedPcs.has(n.pc) ? "listen-chip--chord" : "listen-chip--extra"}`}>{n.name} {n.confidence}%</span>
            )) : <span className="listen-muted">–</span>}
          </div>
          <div className="listen-muted" style={{ marginTop: 6 }}>heard this attempt</div>
          <div className="listen-chips listen-notes-heard">
            {r?.heardNotes.length ? r.heardNotes.map((n) => (
              <span key={`${n.name}-${n.midi}`} className={`listen-chip ${expectedPcs.has(n.pc) ? "listen-chip--chord" : "listen-chip--extra"}`}>{n.name}</span>
            )) : <span className="listen-muted">–</span>}
          </div>
          <dl className="listen-kv" style={{ marginTop: 8 }}>
            <dt>missing</dt>
            <dd className="listen-chips">{r?.missingNames.map((m) => <span key={m} className="listen-chip listen-chip--missing">{m}</span>) ?? "–"}</dd>
            <dt>extra</dt>
            <dd className="listen-chips">{r?.extraNames.map((m) => <span key={m} className="listen-chip listen-chip--extra">{m}</span>) ?? "–"}</dd>
            <dt>bass</dt><dd>{r?.bass?.name ?? "–"}</dd>
            <dt>inversion</dt><dd>{r?.inversionMatch == null ? "n/a" : r.inversionMatch ? "matches" : "wrong bass"}</dd>
          </dl>
        </section>

        <section className="listen-card listen-readout-chord-id">
          <h2 className="listen-card-title">Chord ID</h2>
          <dl className="listen-kv">
            <dt>detected</dt><dd>{r?.detectedChord ? `${r.detectedChord.symbol} (${r.detectedChord.confidence}%)` : "–"}</dd>
            <dt>alternatives</dt>
            <dd>{r?.detectedChord?.alternatives.map((a) => `${a.symbol} ${a.confidence}%`).join(", ") || "–"}</dd>
            <dt>window best</dt><dd>{r?.chordId.best ?? "–"}</dd>
            <dt>rank / margin</dt><dd>{r ? `${r.chordId.expectedRank} / ${r.chordId.margin.toFixed(3)}` : "–"}</dd>
            <dt>score</dt><dd>{r ? r.chordId.score.toFixed(3) : "–"}</dd>
            <dt>agreement</dt><dd>{r?.agreement ?? "–"}</dd>
          </dl>
          {r?.messages.length ? (
            <ul className="listen-messages">{r.messages.map((m) => <li key={m}>{m}</li>)}</ul>
          ) : null}
        </section>
      </div>

      <DebugPanel result={r} settings={settings} onApply={onApplySettings} />
    </>
  );
}

// ------------------------------------------------------------------ debug panel

function DebugPanel({ result, settings, onApply }: {
  result: ExpectedChordResult | null;
  settings: DetectorSettings;
  onApply: (s: DetectorSettings) => void;
}) {
  const [draft, setDraft] = useState(settings);
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const slider = (key: keyof DetectorSettings, label: string, min: number, max: number, step: number) => (
    <label className={`listen-slider listen-slider-${key}`}>
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={draft[key] as number}
        onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })} />
      <span>{String(draft[key])}</span>
    </label>
  );
  return (
    <details className="listen-card listen-debug">
      <summary className="listen-debug-summary">Debug</summary>
      <div style={{ display: "grid", gap: 6, marginTop: 10 }} className="listen-debug-options">
        {slider("threshold", "threshold (chord ID)", 0.5, 1, 0.01)}
        {slider("windowMs", "window ms", 1000, 10000, 250)}
        {slider("sustainFrames", "block frames", 1, 10, 1)}
        {slider("toneFrames", "broken frames", 1, 10, 1)}
        {slider("minToneSalience", "min tone salience", 0.05, 0.6, 0.01)}
        {slider("extraRatio", "extra ratio", 0.1, 1.5, 0.05)}
        <label className="listen-checkbox listen-checkbox-require-bass">
          <input type="checkbox" checked={draft.requireBass} onChange={(e) => setDraft({ ...draft, requireBass: e.target.checked })} /> requireBass
        </label>
        <label className="listen-checkbox listen-checkbox-accept-pitch-only">
          <input type="checkbox" checked={draft.acceptPitchOnly} onChange={(e) => setDraft({ ...draft, acceptPitchOnly: e.target.checked })} /> acceptPitchOnly
        </label>
        <div className="listen-row">
          <button type="button" className="listen-btn listen-btn--primary listen-btn-apply" disabled={!dirty} onClick={() => onApply(draft)}>
            Apply (restarts the detector)
          </button>
          <button type="button" className="listen-btn listen-btn-defaults" onClick={() => setDraft(DEFAULT_SETTINGS)}>Defaults</button>
        </div>
      </div>
      <div className="listen-muted" style={{ margin: "10px 0 4px" }}>raw result</div>
      <pre className="listen-json listen-raw-result">{result ? JSON.stringify(result, null, 2) : "null"}</pre>
    </details>
  );
}

// ------------------------------------------------------------------ session log

function SessionLog({ log, clear }: { log: LogEntry[]; clear: () => void }) {
  const [copied, setCopied] = useState("");
  const copy = async () => {
    const ok = await copyText(JSON.stringify({ userAgent: navigator.userAgent, attempts: log }, null, 2));
    setCopied(ok ? "Copied" : "Copy failed");
    window.setTimeout(() => setCopied(""), 2000);
  };
  const matched = log.filter((e) => e.result === "matched").length;
  return (
    <section className="listen-card listen-session-log" style={{ marginTop: 12 }}>
      <div className="listen-row">
        <h2 className="listen-card-title" style={{ margin: 0 }}>Session log · {log.length} attempts, {matched} matched</h2>
        <span style={{ flex: 1 }} />
        {copied && <span className="listen-muted">{copied}</span>}
        <button type="button" className="listen-btn listen-btn-copy-log" onClick={copy} disabled={!log.length}>Copy JSON</button>
        <button type="button" className="listen-btn listen-btn-clear-log" onClick={clear} disabled={!log.length}>Clear</button>
      </div>
      <div className="listen-log-scroll" style={{ marginTop: 8 }}>
        <table className="listen-log-table">
          <thead>
            <tr><th>#</th><th>time</th><th>instr</th><th>expected</th><th>result</th><th>conf</th><th>mode</th><th>to match</th><th>heard</th><th>extra</th><th>detected</th></tr>
          </thead>
          <tbody>
            {log.slice().reverse().map((e) => (
              <tr key={e.n} className={`listen-log-row listen-log-row--${e.result}`}>
                <td>{e.n}</td>
                <td>{e.at.slice(11, 19)}</td>
                <td>{e.instrument}</td>
                <td>{e.expected}</td>
                <td>{e.result}</td>
                <td>{e.matchConfidence}%</td>
                <td>{e.mode ?? "–"}</td>
                <td>{e.timeToMatchMs != null ? `${Math.round(e.timeToMatchMs)} ms` : "–"}</td>
                <td>{e.heard.join(" ")}</td>
                <td>{e.extra.join(" ")}</td>
                <td>{e.detected ?? "–"}</td>
              </tr>
            ))}
            {!log.length && <tr><td colSpan={11} className="listen-muted">No attempts yet. Each attempt is logged when it matches, or when it ends (silence, reset, chord change).</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<ListenDemo />);
