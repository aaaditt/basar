"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  City, LatLon, ProfileId, RouteResponse, StoredReport,
  getCities, getReports, postBundle, postReport, postRoute,
} from "@/lib/api";
import type { Context } from "@/lib/model";
import { OfflineRouter, OfflineRoute } from "@/lib/offlineRouter";
import { loadBundle, saveBundle } from "@/lib/bundleStore";
import { briefing, speak, stopSpeaking } from "@/lib/speech";
import type { MapMarker } from "./RouteMap";
import AppHeader from "@/components/ui/AppHeader";

const RouteMap = dynamic(() => import("./RouteMap"), { ssr: false, loading: () => <div className="h-full w-full animate-pulse bg-paper-2" /> });

const PROFILES: { id: ProfileId; label: string; hint: string }[] = [
  { id: "wheelchair", label: "Wheelchair", hint: "Step-free, curb cuts, smooth surfaces" },
  { id: "blind", label: "Blind / cane", hint: "Audible signals, tactile paving, marked crossings" },
  { id: "low_vision", label: "Low vision", hint: "Marked crossings, lighting after dark" },
];
const REPORT_KINDS = [
  ["barrier", "Barrier / blocked path"], ["construction", "Construction"], ["parked_vehicle", "Parked vehicle on path"],
  ["broken_elevator", "Elevator out of service"], ["wet_floor", "Wet / slippery"], ["crowd", "Heavy crowd"],
] as const;

type Pick = "origin" | "destination" | "report" | null;

export default function RouteLab() {
  const [cities, setCities] = useState<Record<string, City> | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [cityId, setCityId] = useState("berlin-mitte");
  const [profile, setProfile] = useState<ProfileId>("wheelchair");
  const [ctx, setCtx] = useState<Context>({ temperature_c: 12, raining: false, is_dark: false });
  const [origin, setOrigin] = useState<LatLon | null>(null);
  const [destination, setDestination] = useState<LatLon | null>(null);
  const [pick, setPick] = useState<Pick>(null);
  const [reportKind, setReportKind] = useState<string>("barrier");
  const [result, setResult] = useState<RouteResponse | null>(null);
  const [offline, setOffline] = useState<OfflineRoute | null>(null);
  const [forceOffline, setForceOffline] = useState(false);
  const [bundleAt, setBundleAt] = useState<number | null>(null);
  const [reports, setReports] = useState<StoredReport[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const reqId = useRef(0);

  const city = cities?.[cityId];

  // Switching city resets stops and live conditions to that city's defaults.
  const selectCity = useCallback((id: string, all: Record<string, City>) => {
    const c = all[id];
    const pts = Object.values(c.demo_points);
    setCityId(id);
    // Each city opens on its showcase trip (the shortest path is impassable for wheelchairs).
    const [o, d] = c.demo_route ?? ["", ""];
    setOrigin(c.demo_points[o] ?? pts[0]);
    setDestination(c.demo_points[d] ?? pts[2] ?? pts[1]);
    setCtx(c.default_context);
    setResult(null);
    setOffline(null);
    getReports(id).then(setReports).catch(() => {});
  }, []);

  useEffect(() => {
    getCities()
      .then((all) => { setCities(all); selectCity("berlin-mitte", all); })
      .catch(() => setApiError("Routing service unreachable. Start it with: cd services/route && uv run python -m uvicorn app.main:app --port 8000"));
  }, [selectCity]);

  useEffect(() => {
    loadBundle(cityId, profile).then((b) => setBundleAt(b?.downloaded_at ?? null));
  }, [cityId, profile]);

  const routeOffline = useCallback(async () => {
    const b = await loadBundle(cityId, profile);
    if (!b || !origin || !destination) throw new Error("No offline bundle for this city and profile yet. Download one first.");
    const r = new OfflineRouter(b.graph, b.weights, b.reports);
    return r.route(origin, destination, profile, ctx);
  }, [cityId, profile, origin, destination, ctx]);

  const run = useCallback(async () => {
    if (!origin || !destination) return;
    const id = ++reqId.current;
    setBusy("Finding the path of least resistance…");
    setError(null);
    try {
      if (forceOffline) {
        const r = await routeOffline();
        if (id !== reqId.current) return;
        setOffline(r); setResult(null);
        setStatus(`Routed on-device. Ease score ${r.ease_score}, ${Math.round(r.eta_min)} minutes.`);
      } else {
        const r = await postRoute({ city: cityId, profile, origin, destination, context: ctx });
        if (id !== reqId.current) return;
        setResult(r); setOffline(null);
        setStatus(`Route found. Ease score ${r.best.ease_score}, ${Math.round(r.best.eta_min)} minutes. ${r.comparison.summary}`);
      }
    } catch (e) {
      if (id !== reqId.current) return;
      // Network dropped mid-trip? Fall back to the on-device bundle automatically.
      if (!forceOffline && e instanceof TypeError) {
        try {
          const r = await routeOffline();
          setOffline(r); setResult(null);
          setStatus("Connection lost. Routed on-device from your offline bundle.");
          return;
        } catch { /* fall through */ }
      }
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (id === reqId.current) setBusy(null);
    }
  }, [origin, destination, forceOffline, routeOffline, cityId, profile, ctx]);

  // Re-route whenever inputs change; debounced so dragging the temperature slider
  // doesn't fire a request per pixel.
  useEffect(() => {
    const t = setTimeout(run, 250);
    return () => clearTimeout(t);
  }, [run]);

  const download = async () => {
    if (!origin || !destination) return;
    setBusy("Downloading street graph, scores and reports for offline use…");
    try {
      const b = await postBundle({ city: cityId, profile, stops: [origin, destination], context: ctx });
      await saveBundle(b);
      setBundleAt(Date.now());
      const kb = Math.round(JSON.stringify(b).length / 1024);
      setStatus(`Offline bundle saved: ${b.graph.nodes.length.toLocaleString()} intersections, ${kb} KB.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); }
  };

  const onPick = async (p: LatLon) => {
    if (pick === "origin") { setOrigin(p); setPick(null); }
    else if (pick === "destination") { setDestination(p); setPick(null); }
    else if (pick === "report") {
      setPick(null);
      try {
        const rep = await postReport({ city: cityId, lat: p.lat, lon: p.lon, kind: reportKind });
        setReports(await getReports(cityId));
        setStatus(rep.confirmations > 1 ? `Confirmed an existing ${reportKind.replace("_", " ")} report (${rep.confirmations} people). Rerouting.` : `Reported ${reportKind.replace("_", " ")}. Everyone's routes now avoid it.`);
        run();
      } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    }
  };

  const best = result?.best ?? null;
  const shown = best ?? offline;

  const markers = useMemo<MapMarker[]>(() => {
    const m: MapMarker[] = [];
    if (origin) m.push({ ...origin, kind: "origin", label: "Start" });
    if (destination) m.push({ ...destination, kind: "destination", label: "Destination" });
    const badLabels = new Set(best?.ledger.filter((l) => l.kind !== "good").map((l) => l.label));
    for (const s of best?.steps ?? []) {
      if (s.lat !== undefined && s.lon !== undefined) {
        m.push({ lat: s.lat, lon: s.lon, kind: s.notes.some((n) => badLabels.has(n)) ? "crossing_bad" : "crossing_good", label: s.text });
      }
    }
    for (const r of reports) m.push({ lat: r.lat, lon: r.lon, kind: "report", label: r.kind });
    return m;
  }, [origin, destination, best, reports]);

  const speakBriefing = () => {
    if (!result) return;
    speak(briefing({ ease: result.best.ease_score, etaMin: result.best.eta_min, summary: result.comparison.summary, confidence: result.best.confidence, firstSteps: result.best.steps.slice(0, 2).map((s) => s.text) }));
  };

  const pointName = (p: LatLon | null) =>
    !p || !city ? "—" : Object.entries(city.demo_points).find(([, v]) => v.lat === p.lat && v.lon === p.lon)?.[0] ?? `Pinned ${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}`;

  const input = "min-w-0 flex-1 rounded-md border border-ink-2 bg-paper px-3 py-2.5 text-ink";
  const secondaryBtn = "rounded-md border border-ink/30 bg-paper px-3 py-2.5 text-sm font-bold text-ink hover:border-ink hover:bg-paper-2";

  return (
    <div className="flex h-dvh flex-col bg-paper text-ink lg:flex-row">
      <aside className="flex w-full flex-col overflow-y-auto border-rule px-5 pb-8 pt-5 lg:w-[460px] lg:shrink-0 lg:border-r" aria-label="Route planner">
        <AppHeader title="Least-resistance routes">
          <span className={`rounded-md border px-2 py-1 text-xs font-bold ${bundleAt ? "border-teal bg-teal-2 text-teal" : "border-rule bg-paper-2 text-ink-2"}`}>
            <span aria-hidden>{bundleAt ? "✓ " : "○ "}</span>{bundleAt ? "Offline ready" : "Online only"}
          </span>
        </AppHeader>

        {apiError && <p role="alert" className="mt-5 border-l-4 border-oxide bg-oxide-2 p-3 text-sm text-ink"><strong className="text-oxide">Service offline. </strong>{apiError}</p>}

        <fieldset className="mt-5 grid grid-cols-2 border-y border-rule" aria-label="City">
          {cities && Object.entries(cities).map(([id, c], i) => (
            <button key={id} onClick={() => selectCity(id, cities)} aria-pressed={cityId === id}
              className={`relative px-3 py-3 text-left transition ${i > 0 ? "border-l border-rule" : ""} ${cityId === id ? "bg-paper-2" : "hover:bg-paper-2"}`}>
              {cityId === id && <span className="absolute inset-x-0 top-0 h-1 bg-saffron" aria-hidden />}
              <span className="block font-display text-xl font-semibold leading-tight">{c.name}</span>
              <span className="text-xs text-ink-2">{c.country === "AE" ? "Heat-aware routing" : "Dense accessibility data"}</span>
            </button>
          ))}
        </fieldset>

        <fieldset className="mt-5">
          <legend className="eyebrow mb-2">Mobility profile</legend>
          <div className="grid grid-cols-3 gap-2">
            {PROFILES.map((p) => (
              <button key={p.id} onClick={() => setProfile(p.id)} aria-pressed={profile === p.id} title={p.hint}
                className={`rounded-md border px-2 py-2.5 text-sm font-bold transition ${profile === p.id ? "border-ink bg-saffron text-ink" : "border-ink/30 bg-paper text-ink hover:border-ink"}`}>
                {p.label}
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-ink-2">{PROFILES.find((p) => p.id === profile)?.hint}</p>
        </fieldset>

        <div className="mt-5 border-t border-rule pt-4">
        <fieldset className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 text-sm">
          <legend className="eyebrow mb-2">Live conditions</legend>
          <label htmlFor="temp" className="font-bold">Temperature</label>
          <input id="temp" type="range" min={-5} max={48} value={ctx.temperature_c} onChange={(e) => setCtx({ ...ctx, temperature_c: +e.target.value })} className="accent-teal" />
          <output htmlFor="temp" className={`w-20 text-right font-bold tabular-nums ${ctx.temperature_c >= 32 ? "text-oxide" : ""}`}>
            {ctx.temperature_c}°C{ctx.temperature_c >= 32 && <span className="block text-[11px] uppercase tracking-wider">Heat</span>}
          </output>
          <div className="col-span-3 flex gap-2">
            <Toggle on={ctx.raining} onChange={(v) => setCtx({ ...ctx, raining: v })}>Raining</Toggle>
            <Toggle on={ctx.is_dark} onChange={(v) => setCtx({ ...ctx, is_dark: v })}>After dark</Toggle>
            <Toggle on={forceOffline} onChange={setForceOffline}>Airplane mode</Toggle>
          </div>
        </fieldset>
        </div>

        <section className="mt-5 grid gap-2 border-t border-rule pt-4" aria-label="Stops">
          <h2 className="eyebrow">Trip</h2>
          {city && (["origin", "destination"] as const).map((which) => {
            const val = which === "origin" ? origin : destination;
            const set = which === "origin" ? setOrigin : setDestination;
            const current = Object.entries(city.demo_points).find(([, v]) => v.lat === val?.lat && v.lon === val?.lon)?.[0] ?? "";
            return (
              <div key={which} className="flex items-center gap-2">
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 border-ink text-[11px] font-bold ${which === "origin" ? "bg-teal text-paper" : "bg-saffron text-ink"}`} aria-hidden>
                  {which === "origin" ? "A" : "B"}
                </span>
                <label className="sr-only" htmlFor={which}>{which === "origin" ? "Start" : "Destination"}</label>
                <select id={which} value={current} onChange={(e) => set(city.demo_points[e.target.value])} className={input}>
                  {!current && <option value="">{pointName(val)}</option>}
                  {Object.keys(city.demo_points).map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
                <button onClick={() => setPick(pick === which ? null : which)} aria-pressed={pick === which}
                  className={`rounded-md border px-3 py-2.5 text-sm font-bold ${pick === which ? "border-ink bg-saffron text-ink" : "border-ink/30 bg-paper text-ink hover:border-ink"}`}>
                  {pick === which ? "Pinning…" : "Pin on map"}
                </button>
              </div>
            );
          })}
        </section>

        <div aria-live="polite" className="sr-only">{status}</div>
        {busy && <p className="mt-4 flex items-center gap-2 text-sm text-ink-2" role="status"><span className="h-2 w-2 animate-pulse rounded-full bg-saffron" aria-hidden />{busy}</p>}
        {error && <p role="alert" className="mt-4 border-l-4 border-oxide bg-oxide-2 p-3 text-sm text-ink"><strong className="text-oxide">Error. </strong>{error}</p>}

        {shown && (
          <section className="mt-6 border-t-2 border-ink pt-4" aria-label="Route result">
            <h2 className="eyebrow">{offline ? "On-device route" : "Least-resistance route"}</h2>
            <div className="mt-3 flex items-center gap-5">
              <ScoreRing score={shown.ease_score} />
              <dl className="grid flex-1 grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                <dt className="text-ink-2">Realistic ETA</dt><dd className="text-right font-bold tabular-nums">{Math.round(shown.eta_min)} min</dd>
                <dt className="text-ink-2">Distance</dt><dd className="text-right font-bold tabular-nums">{Math.round(shown.length_m)} m</dd>
                {best && <><dt className="text-ink-2">Data confidence</dt>
                  <dd className={`text-right font-bold tabular-nums ${best.confidence !== null && best.confidence < 0.6 ? "text-oxide" : ""}`}>
                    {best.confidence === null ? "n/a" : `${Math.round(best.confidence * 100)}%`}{best.confidence !== null && best.confidence < 0.6 && " (low)"}
                  </dd></>}
                {offline && <><dt className="text-ink-2">Computed</dt><dd className="text-right font-bold text-teal">✓ On-device</dd></>}
              </dl>
            </div>

            {result && (
              <>
                <p className="mt-5 font-display text-lg leading-snug">{result.comparison.summary}</p>
                <table className="mt-4 w-full border-collapse text-sm tabular-nums">
                  <caption className="sr-only">Least-resistance route compared with shortest route</caption>
                  <thead>
                    <tr className="border-b border-ink text-left">
                      <th className="pb-1.5 font-normal"><span className="sr-only">Measure</span></th>
                      <th className="pb-1.5 text-right"><span className="eyebrow">Easiest</span></th>
                      <th className="pb-1.5 text-right"><span className="eyebrow">Shortest</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-b border-rule">
                      <th className="py-2 text-left font-normal text-ink-2">Ease</th>
                      <td className="py-2 text-right"><span className="numeral text-xl">{result.best.ease_score}</span></td>
                      <td className="py-2 text-right">{result.shortest.blocked_by.length
                        ? <span className="font-bold text-oxide"><span aria-hidden>✕ </span>Impassable</span>
                        : <span className="numeral text-xl">{result.shortest.ease_score}</span>}</td>
                    </tr>
                    <tr className="border-b border-rule"><th className="py-2 text-left font-normal text-ink-2">ETA</th><td className="py-2 text-right font-bold">{Math.round(result.best.eta_min)} min</td><td className="py-2 text-right">{Math.round(result.shortest.eta_min)} min</td></tr>
                    <tr className="border-b border-rule"><th className="py-2 text-left font-normal text-ink-2">Length</th><td className="py-2 text-right font-bold">{Math.round(result.best.length_m)} m</td><td className="py-2 text-right">{Math.round(result.shortest.length_m)} m</td></tr>
                  </tbody>
                </table>
                <Ledger title="Why this route" items={[...result.comparison.avoided.map((a) => ({ ...a, prefix: "Avoids" })), ...result.comparison.gained.map((g) => ({ ...g, kind: "good" as const, prefix: "Uses" }))]} />
                {result.best.confidence_detail.length > 0 && (
                  <div className="mt-5">
                    <h3 className="eyebrow mb-1.5">Data coverage</h3>
                    <ul className="space-y-1.5 text-xs text-ink-2">
                      {result.best.confidence_detail.map((c) => (
                        <li key={c.label} className="flex items-center gap-2"><span className="w-40">{c.label}</span>
                          <span className="h-1.5 flex-1 overflow-hidden bg-paper-3"><span className="block h-full bg-teal" style={{ width: `${c.coverage * 100}%` }} /></span>
                          <span className="w-9 text-right font-bold tabular-nums text-ink">{Math.round(c.coverage * 100)}%</span></li>
                      ))}
                    </ul>
                  </div>
                )}
                {result.best.dest_snap_m > 25 && (
                  <p className="mt-3 text-xs text-oxide"><span aria-hidden>! </span>Nearest accessible point is {result.best.dest_snap_m} m from your pin.</p>
                )}
              </>
            )}
            {offline && <Ledger title="On this route" items={offline.ledger.map((l) => ({ ...l, prefix: "" }))} />}

            <div className="mt-5 flex flex-wrap gap-2">
              {result && <button onClick={speakBriefing} className="rounded-md bg-ink px-4 py-2.5 font-bold text-paper hover:bg-ink-2">Speak briefing</button>}
              <button onClick={stopSpeaking} className={secondaryBtn}>Stop speaking</button>
              <button onClick={download} className={secondaryBtn}>Save for offline</button>
            </div>
          </section>
        )}

        {best && (
          <section className="mt-6 border-t border-rule pt-4" aria-label="Turn-by-turn steps">
            <h2 className="eyebrow mb-2">Turn-by-turn · {best.steps.length} steps</h2>
            <ol className="text-sm">
              {best.steps.map((s, i) => {
                const crossing = s.instruction === "Cross the street";
                return (
                  <li key={i} className="border-b border-rule last:border-b-0">
                    <button onClick={() => speak(s.text)} className={`flex w-full gap-3 px-2 py-2.5 text-left hover:bg-paper-2 ${crossing ? "bg-saffron-2" : ""}`}>
                      <span className="w-6 shrink-0 text-right font-bold tabular-nums text-ink-2" aria-hidden>{i + 1}</span>
                      <span>{crossing && <span className="eyebrow mr-1.5 text-ink">Crossing</span>}{s.text}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        )}

        <section className="mt-6 border-t border-rule pt-4" aria-label="Report an obstacle">
          <h2 className="eyebrow mb-2">Living map · {reports.length} active reports</h2>
          <div className="flex gap-2">
            <label htmlFor="rk" className="sr-only">Obstacle type</label>
            <select id="rk" value={reportKind} onChange={(e) => setReportKind(e.target.value)} className={`${input} text-sm`}>
              {REPORT_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <button onClick={() => setPick(pick === "report" ? null : "report")} aria-pressed={pick === "report"}
              className={`rounded-md border px-3 py-2.5 text-sm font-bold ${pick === "report" ? "border-oxide bg-oxide text-paper" : "border-oxide bg-paper text-oxide hover:bg-oxide-2"}`}>
              {pick === "report" ? "Tap the map…" : "Report on map"}
            </button>
          </div>
        </section>
      </aside>

      <main className="relative min-h-[50vh] flex-1 overflow-hidden border-t border-rule lg:border-t-0">
        {city && (
          <RouteMap center={city.center} best={shown?.geometry} shortest={result && !result.comparison.same_route ? result.shortest.geometry : undefined}
            markers={markers} onPick={pick ? onPick : undefined}
            pickHint={pick === "report" ? "Tap where the obstacle is" : pick ? `Tap to set ${pick}` : null} />
        )}
      </main>
    </div>
  );
}

function Toggle({ on, onChange, children }: { on: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <button role="switch" aria-checked={on} onClick={() => onChange(!on)}
      className={`flex flex-1 items-center justify-center gap-1.5 rounded-md border px-2 py-2 text-sm font-bold transition ${on ? "border-ink bg-saffron text-ink" : "border-ink/30 bg-paper text-ink hover:border-ink"}`}>
      <span aria-hidden className="text-xs">{on ? "●" : "○"}</span>
      {children}
    </button>
  );
}

function ScoreRing({ score }: { score: number }) {
  const color = score >= 85 ? "#0b5c63" : score >= 65 ? "#16181d" : "#9f3519";
  const c = 2 * Math.PI * 36;
  return (
    <div className="relative h-28 w-28 shrink-0" role="img" aria-label={`Ease score ${score} out of 100`}>
      <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90">
        <circle cx="40" cy="40" r="36" stroke="#c9bfac" strokeWidth="2" fill="none" />
        <circle cx="40" cy="40" r="36" stroke={color} strokeWidth="3.5" fill="none" strokeDasharray={`${(c * score) / 100} ${c}`} />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="numeral text-[2.6rem] leading-none">{score}</span>
        <span className="eyebrow mt-1 text-[10px]">Ease / 100</span>
      </span>
    </div>
  );
}

function Ledger({ title, items }: { title: string; items: { id: string; label: string; label_plural: string; amount: number; unit: string; kind: string; prefix: string }[] }) {
  if (!items.length) return null;
  const icon = (k: string) => (k === "good" ? "✓" : k === "uncertain" ? "?" : "✕");
  const tone = (k: string) => (k === "good" ? "text-teal" : k === "uncertain" ? "text-ink-2" : "text-oxide");
  return (
    <div className="mt-5">
      <h3 className="eyebrow mb-1.5">{title}</h3>
      <ul className="text-sm">
        {items.slice(0, 8).map((it) => (
          <li key={it.prefix + it.id} className="flex gap-2.5 border-b border-rule py-1.5 last:border-b-0">
            <span className={`w-4 shrink-0 text-center font-bold ${tone(it.kind)}`} aria-hidden>{icon(it.kind)}</span>
            <span>{it.prefix && <span className={`font-bold ${tone(it.kind)}`}>{it.prefix} </span>}
              {it.unit === "m" ? `${it.amount} m of ${it.label}` : `${it.amount} ${it.amount === 1 ? it.label : it.label_plural}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
