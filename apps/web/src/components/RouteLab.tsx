"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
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

const RouteMap = dynamic(() => import("./RouteMap"), { ssr: false, loading: () => <div className="h-full w-full animate-pulse bg-slate-900" /> });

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

  return (
    <div className="flex h-dvh flex-col bg-[#0b0f19] text-slate-100 lg:flex-row">
      <aside className="flex w-full flex-col gap-5 overflow-y-auto p-5 lg:w-[460px] lg:shrink-0" aria-label="Route planner">
        <header className="flex items-baseline justify-between">
          <h1 className="text-2xl font-bold tracking-tight">Pathwise <span className="text-amber-400">Route Lab</span></h1>
          <nav className="flex gap-3 text-sm text-slate-400"><Link href="/plan" className="hover:underline">Planner</Link><Link href="/indoor" className="hover:underline">Indoors</Link><Link href="/insights" className="hover:underline">Insights</Link></nav>
          <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${bundleAt ? "bg-emerald-500/15 text-emerald-300" : "bg-slate-800 text-slate-400"}`}>
            {bundleAt ? "Offline ready" : "Online only"}
          </span>
        </header>

        {apiError && <p role="alert" className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm">{apiError}</p>}

        <fieldset className="flex gap-2" aria-label="City">
          {cities && Object.entries(cities).map(([id, c]) => (
            <button key={id} onClick={() => selectCity(id, cities)} aria-pressed={cityId === id}
              className={`flex-1 rounded-xl border px-3 py-3 text-left transition ${cityId === id ? "border-amber-400 bg-amber-400/10" : "border-slate-700 hover:border-slate-500"}`}>
              <span className="block font-bold">{c.name}</span>
              <span className="text-xs text-slate-400">{c.country === "AE" ? "Heat-aware routing" : "Dense accessibility data"}</span>
            </button>
          ))}
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-sm font-bold uppercase tracking-wider text-slate-400">Mobility profile</legend>
          <div className="grid grid-cols-3 gap-2">
            {PROFILES.map((p) => (
              <button key={p.id} onClick={() => setProfile(p.id)} aria-pressed={profile === p.id} title={p.hint}
                className={`rounded-xl border px-2 py-3 text-sm font-bold transition ${profile === p.id ? "border-amber-400 bg-amber-400 text-[#0b0f19]" : "border-slate-700 hover:border-slate-500"}`}>
                {p.label}
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 text-sm">
          <legend className="mb-2 text-sm font-bold uppercase tracking-wider text-slate-400">Live conditions</legend>
          <label htmlFor="temp">Temp</label>
          <input id="temp" type="range" min={-5} max={48} value={ctx.temperature_c} onChange={(e) => setCtx({ ...ctx, temperature_c: +e.target.value })} className="accent-amber-400" />
          <output htmlFor="temp" className={`w-14 text-right font-bold ${ctx.temperature_c >= 32 ? "text-orange-400" : ""}`}>{ctx.temperature_c}°C</output>
          <div className="col-span-3 flex gap-2">
            <Toggle on={ctx.raining} onChange={(v) => setCtx({ ...ctx, raining: v })}>Raining</Toggle>
            <Toggle on={ctx.is_dark} onChange={(v) => setCtx({ ...ctx, is_dark: v })}>After dark</Toggle>
            <Toggle on={forceOffline} onChange={setForceOffline}>Airplane mode</Toggle>
          </div>
        </fieldset>

        <section className="grid gap-2" aria-label="Stops">
          {city && (["origin", "destination"] as const).map((which) => {
            const val = which === "origin" ? origin : destination;
            const set = which === "origin" ? setOrigin : setDestination;
            const current = Object.entries(city.demo_points).find(([, v]) => v.lat === val?.lat && v.lon === val?.lon)?.[0] ?? "";
            return (
              <div key={which} className="flex items-center gap-2">
                <span className={`h-3 w-3 shrink-0 rounded-full ${which === "origin" ? "bg-green-500" : "bg-amber-400"}`} aria-hidden />
                <label className="sr-only" htmlFor={which}>{which === "origin" ? "Start" : "Destination"}</label>
                <select id={which} value={current} onChange={(e) => set(city.demo_points[e.target.value])}
                  className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5">
                  {!current && <option value="">{pointName(val)}</option>}
                  {Object.keys(city.demo_points).map((n) => <option key={n} value={n}>{n}</option>)}
                </select>
                <button onClick={() => setPick(pick === which ? null : which)} aria-pressed={pick === which}
                  className="rounded-lg border border-slate-700 px-3 py-2.5 text-sm hover:border-slate-500 aria-pressed:border-amber-400">
                  Pin
                </button>
              </div>
            );
          })}
        </section>

        <div aria-live="polite" className="sr-only">{status}</div>
        {busy && <p className="text-sm text-amber-300" role="status">{busy}</p>}
        {error && <p role="alert" className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm">{error}</p>}

        {shown && (
          <section className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4" aria-label="Route result">
            <div className="flex items-center gap-4">
              <ScoreRing score={shown.ease_score} />
              <dl className="grid flex-1 grid-cols-2 gap-x-4 gap-y-1 text-sm">
                <dt className="text-slate-400">Realistic ETA</dt><dd className="font-bold">{Math.round(shown.eta_min)} min</dd>
                <dt className="text-slate-400">Distance</dt><dd className="font-bold">{Math.round(shown.length_m)} m</dd>
                {best && <><dt className="text-slate-400">Data confidence</dt>
                  <dd className={`font-bold ${best.confidence !== null && best.confidence < 0.6 ? "text-orange-400" : ""}`}>{best.confidence === null ? "n/a" : `${Math.round(best.confidence * 100)}%`}</dd></>}
                {offline && <><dt className="text-slate-400">Computed</dt><dd className="font-bold text-emerald-300">On-device</dd></>}
              </dl>
            </div>

            {result && (
              <>
                <p className="mt-4 text-base leading-snug">{result.comparison.summary}</p>
                <table className="mt-4 w-full text-sm">
                  <caption className="sr-only">Least-resistance route compared with shortest route</caption>
                  <thead><tr className="text-left text-slate-400"><th className="font-normal"><span className="sr-only">Measure</span></th><th className="font-normal">Easiest</th><th className="font-normal">Shortest</th></tr></thead>
                  <tbody>
                    <tr><th className="py-1 text-left font-normal text-slate-400">Ease</th><td className="font-bold text-amber-300">{result.best.ease_score}</td><td>{result.shortest.blocked_by.length ? <span className="text-red-400">Impassable</span> : result.shortest.ease_score}</td></tr>
                    <tr><th className="py-1 text-left font-normal text-slate-400">ETA</th><td>{Math.round(result.best.eta_min)} min</td><td>{Math.round(result.shortest.eta_min)} min</td></tr>
                    <tr><th className="py-1 text-left font-normal text-slate-400">Length</th><td>{Math.round(result.best.length_m)} m</td><td>{Math.round(result.shortest.length_m)} m</td></tr>
                  </tbody>
                </table>
                <Ledger title="Why this route" items={[...result.comparison.avoided.map((a) => ({ ...a, prefix: "Avoids" })), ...result.comparison.gained.map((g) => ({ ...g, kind: "good" as const, prefix: "Uses" }))]} />
                {result.best.confidence_detail.length > 0 && (
                  <ul className="mt-3 space-y-1 text-xs text-slate-400">
                    {result.best.confidence_detail.map((c) => (
                      <li key={c.label} className="flex items-center gap-2"><span className="w-40">{c.label}</span>
                        <span className="h-1.5 flex-1 overflow-hidden rounded bg-slate-800"><span className="block h-full bg-sky-400" style={{ width: `${c.coverage * 100}%` }} /></span>
                        <span className="w-9 text-right">{Math.round(c.coverage * 100)}%</span></li>
                    ))}
                  </ul>
                )}
                {result.best.dest_snap_m > 25 && (
                  <p className="mt-3 text-xs text-orange-300">Nearest accessible point is {result.best.dest_snap_m} m from your pin.</p>
                )}
              </>
            )}
            {offline && <Ledger title="On this route" items={offline.ledger.map((l) => ({ ...l, prefix: "" }))} />}

            <div className="mt-4 flex flex-wrap gap-2">
              {result && <button onClick={speakBriefing} className="rounded-lg bg-amber-400 px-4 py-2.5 font-bold text-[#0b0f19] hover:bg-amber-300">▶ Speak briefing</button>}
              <button onClick={stopSpeaking} className="rounded-lg border border-slate-700 px-3 py-2.5 text-sm">Stop</button>
              <button onClick={download} className="rounded-lg border border-slate-700 px-3 py-2.5 text-sm hover:border-emerald-400">⤓ Save offline</button>
            </div>
          </section>
        )}

        {best && (
          <section aria-label="Turn-by-turn steps">
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-slate-400">Turn-by-turn ({best.steps.length})</h2>
            <ol className="space-y-1.5 text-sm">
              {best.steps.map((s, i) => (
                <li key={i}>
                  <button onClick={() => speak(s.text)} className={`w-full rounded-lg px-3 py-2 text-left hover:bg-slate-800 ${s.instruction === "Cross the street" ? "border-l-4 border-sky-400 bg-slate-900" : ""}`}>
                    {s.text}
                  </button>
                </li>
              ))}
            </ol>
          </section>
        )}

        <section className="rounded-2xl border border-slate-800 p-4" aria-label="Report an obstacle">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-slate-400">Living map · {reports.length} active reports</h2>
          <div className="flex gap-2">
            <label htmlFor="rk" className="sr-only">Obstacle type</label>
            <select id="rk" value={reportKind} onChange={(e) => setReportKind(e.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5 text-sm">
              {REPORT_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <button onClick={() => setPick(pick === "report" ? null : "report")} aria-pressed={pick === "report"}
              className="rounded-lg border border-red-500/60 px-3 py-2.5 text-sm font-bold text-red-300 aria-pressed:bg-red-500/20">Report on map</button>
          </div>
        </section>
      </aside>

      <main className="relative min-h-[50vh] flex-1 overflow-hidden">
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
      className={`flex-1 rounded-lg border px-2 py-2 text-sm font-bold transition ${on ? "border-sky-400 bg-sky-400/15 text-sky-200" : "border-slate-700 text-slate-300"}`}>
      {children}
    </button>
  );
}

function ScoreRing({ score }: { score: number }) {
  const color = score >= 85 ? "#34d399" : score >= 65 ? "#f5a524" : score > 0 ? "#f97316" : "#ef4444";
  const c = 2 * Math.PI * 34;
  return (
    <div className="relative h-24 w-24 shrink-0" role="img" aria-label={`Ease score ${score} out of 100`}>
      <svg viewBox="0 0 80 80" className="h-full w-full -rotate-90">
        <circle cx="40" cy="40" r="34" stroke="#1e293b" strokeWidth="8" fill="none" />
        <circle cx="40" cy="40" r="34" stroke={color} strokeWidth="8" fill="none" strokeLinecap="round" strokeDasharray={`${(c * score) / 100} ${c}`} />
      </svg>
      <span className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold">{score}</span><span className="text-[10px] uppercase tracking-wider text-slate-400">ease</span>
      </span>
    </div>
  );
}

function Ledger({ title, items }: { title: string; items: { id: string; label: string; label_plural: string; amount: number; unit: string; kind: string; prefix: string }[] }) {
  if (!items.length) return null;
  const icon = (k: string) => (k === "good" ? "✓" : k === "uncertain" ? "?" : "✕");
  const tone = (k: string) => (k === "good" ? "text-emerald-300" : k === "uncertain" ? "text-sky-300" : "text-orange-300");
  return (
    <div className="mt-4">
      <h2 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">{title}</h2>
      <ul className="space-y-1 text-sm">
        {items.slice(0, 8).map((it) => (
          <li key={it.prefix + it.id} className="flex gap-2">
            <span className={`w-4 font-bold ${tone(it.kind)}`} aria-hidden>{icon(it.kind)}</span>
            <span>{it.prefix && <span className="text-slate-400">{it.prefix} </span>}
              {it.unit === "m" ? `${it.amount} m of ${it.label}` : `${it.amount} ${it.amount === 1 ? it.label : it.label_plural}`}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
