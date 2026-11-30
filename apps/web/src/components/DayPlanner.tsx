"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { City, ProfileId, RouteResponse, getCities, postBundle, postRoute } from "@/lib/api";
import { saveBundle, loadBundle } from "@/lib/bundleStore";
import { get, set } from "idb-keyval";
import { cacheCities, loadCachedCities } from "@/lib/venueStore";
import { OfflineRouter } from "@/lib/offlineRouter";
import { ItineraryLeg, LegInfo, Nudge, ParsedPlan, buildItinerary, fmt, nudgesFor, parseScheduleFallback, planDay } from "@/lib/itinerary";
import { speak } from "@/lib/speech";
import type { MapMarker } from "./RouteMap";

const RouteMap = dynamic(() => import("./RouteMap"), { ssr: false, loading: () => <div className="h-full w-full animate-pulse bg-slate-900" /> });

const EXAMPLES: Record<string, string> = {
  "berlin-mitte": "I'm at Alexanderplatz. Doctor at the town hall at 11am for an hour, then lunch at Hackescher Markt around 1, then the museum at 3pm.",
  "dubai-downtown": "I'm at Business Bay Metro. Dentist at the mall at 11am for an hour, then lunch at Souk Al Bahar at 1:30, then the opera at 7pm.",
};

function cityNowMin(tz: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  return Number(parts.find((p) => p.type === "hour")!.value) * 60 + Number(parts.find((p) => p.type === "minute")!.value);
}

interface SavedDay {
  cityId: string; profile: ProfileId; text: string; plan: ParsedPlan & { source: string }; legs: RouteResponse[];
  itinerary: ItineraryLeg[]; tomorrow: boolean; offlineSaved: string | null;
}

type SR = { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; start: () => void; stop: () => void };

export default function DayPlanner() {
  const [cities, setCities] = useState<Record<string, City> | null>(null);
  const [cityId, setCityId] = useState("dubai-downtown");
  const [profile, setProfile] = useState<ProfileId>("wheelchair");
  const [text, setText] = useState(EXAMPLES["dubai-downtown"]);
  const [plan, setPlan] = useState<(ParsedPlan & { source: string }) | null>(null);
  const [legs, setLegs] = useState<RouteResponse[]>([]);
  const [itinerary, setItinerary] = useState<ItineraryLeg[]>([]);
  const [tomorrow, setTomorrow] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offlineSaved, setOfflineSaved] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [clock, setClock] = useState<number | null>(null);   // simulated minutes-of-day, null = real clock
  const [fired, setFired] = useState<Set<number>>(new Set());
  const [log, setLog] = useState<string[]>([]);
  const recRef = useRef<SR | null>(null);
  const city = cities?.[cityId];

  // The last planned day survives a reload with no signal (airplane mode mid-journey).
  useEffect(() => {
    getCities().then((c) => { cacheCities(c); return c; }).catch(() => loadCachedCities()).then(async (c) => {
      if (!c) { setError("Routing service unreachable on :8000."); return; }
      setCities(c);
      const d = await get<SavedDay>("day:last");
      if (!d || !c[d.cityId]) return;
      setCityId(d.cityId); setProfile(d.profile); setText(d.text); setPlan(d.plan); setLegs(d.legs);
      setItinerary(d.itinerary); setTomorrow(d.tomorrow); setOfflineSaved(d.offlineSaved);
    });
  }, []);

  const startPlace = plan?.start ?? (city ? Object.keys(city.demo_points)[0] : "");

  const makePlan = useCallback(async () => {
    if (!city) return;
    setBusy("Understanding your day…"); setError(null); setOfflineSaved(null); setFired(new Set()); setLog([]); setClock(null);
    try {
      let p: ParsedPlan & { source: string };
      try {
        const res = await fetch("/api/plan", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ cityId, text }),
        });
        p = (await res.json()) as ParsedPlan & { source: string };
        if (!res.ok) throw new Error(String(res.status));
      } catch {
        // No signal: the same rule parser the server falls back to, run on the device.
        p = { ...parseScheduleFallback(text, Object.keys(city.demo_points), city.aliases ?? {}), source: "rules (offline)" };
      }
      if (!p.stops?.length) throw new Error("I couldn't find any known places in that. Try naming a destination.");
      setPlan(p);

      const start = p.start ?? Object.keys(city.demo_points)[0];
      const names = [start, ...p.stops.map((s) => s.place)];
      setBusy(`Scoring ${p.stops.length} accessible routes…`);
      const ctx = city.default_context;
      const bundle = await loadBundle(cityId, profile);
      const routed: RouteResponse[] = [];
      const infos: LegInfo[] = [];
      for (let i = 0; i + 1 < names.length; i++) {
        const o = city.demo_points[names[i]], d = city.demo_points[names[i + 1]];
        try {
          const r = await postRoute({ city: cityId, profile, origin: o, destination: d, context: ctx });
          routed.push(r);
          infos.push({ eta_min: r.best.eta_min, ease_score: r.best.ease_score, confidence: r.best.confidence, summary: r.comparison.summary });
        } catch (e) {
          if (!(e instanceof TypeError) || !bundle) throw e;
          // Offline: re-plan the day on-device from the morning bundle.
          const r = new OfflineRouter(bundle.graph, bundle.weights, bundle.reports).route(o, d, profile, ctx);
          infos.push({ eta_min: r.eta_min, ease_score: r.ease_score, confidence: null, summary: "Routed on-device." });
        }
      }
      setLegs(routed);
      const day = planDay(cityNowMin(city.timezone), p.stops);
      const it = buildItinerary(start, day.startMin, p.stops, infos);
      setItinerary(it);
      setTomorrow(day.tomorrow);
      set("day:last", { cityId, profile, text, plan: p, legs: routed, itinerary: it, tomorrow: day.tomorrow, offlineSaved: null } satisfies SavedDay);
      const first = it[0];
      speak(`I've planned ${it.length} trips${day.tomorrow ? " for tomorrow" : ""}. First, leave ${first.from} at ${fmt(first.depart_min)} for ${first.to}. Ease score ${first.ease_score}.` +
        (it.some((l) => l.late_by_min > 0) ? " Heads up: one connection is too tight; I've marked it." : ""));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(null); }
  }, [city, cityId, profile, text]);

  const downloadDay = async () => {
    if (!city || !plan) return;
    setBusy("Downloading street graph, scores and crowd reports for the whole day…");
    try {
      const names = [startPlace, ...plan.stops.map((s) => s.place)];
      const b = await postBundle({ city: cityId, profile, stops: names.map((n) => city.demo_points[n]), context: city.default_context });
      await saveBundle(b);
      const saved = `${b.graph.nodes.length.toLocaleString()} intersections · ${b.legs.length} routes · ${b.reports.length} reports · ${Math.round(JSON.stringify(b).length / 1024)} KB`;
      setOfflineSaved(saved);
      const d = await get<SavedDay>("day:last");
      if (d) set("day:last", { ...d, offlineSaved: saved });
      speak("Your whole day is saved for offline use. You can lose signal and I'll keep guiding you.");
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  };

  // ---- nudge engine: real clock, or a simulated one at 1 min/second for demos
  const nudges: Nudge[] = useMemo(() => nudgesFor(itinerary), [itinerary]);
  useEffect(() => {
    if (!nudges.length || !city) return;
    const id = setInterval(() => {
      if (clock === null && tomorrow) return; // tomorrow's plan: only the simulator fires today
      const now = clock ?? cityNowMin(city.timezone);
      nudges.forEach((n, i) => {
        if (n.at_min <= now && now - n.at_min < 3 && !fired.has(i)) {
          setFired((f) => new Set(f).add(i));
          setLog((l) => [`${fmt(n.at_min)} — ${n.text}`, ...l]);
          speak(n.text, { interrupt: false });
          if ("Notification" in window && Notification.permission === "granted") new Notification("Pathwise", { body: n.text });
        }
      });
      if (clock !== null) setClock((c) => (c === null ? c : c + 1));
    }, 1000);
    return () => clearInterval(id);
  }, [nudges, clock, fired, city, tomorrow]);

  const simulate = () => {
    if (!nudges.length) return;
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
    setFired(new Set()); setLog([]);
    setClock(nudges[0].at_min - 2);
  };

  const listen = () => {
    const Ctor = (window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR }).SpeechRecognition
      ?? (window as unknown as { webkitSpeechRecognition?: new () => SR }).webkitSpeechRecognition;
    if (!Ctor) { setError("Voice input isn't supported in this browser. Try Chrome or Edge."); return; }
    if (listening) { recRef.current?.stop(); return; }
    const rec = new Ctor();
    rec.lang = "en-US"; rec.interimResults = true;
    rec.onresult = (e) => setText(Array.from(e.results).map((r) => r[0].transcript).join(" "));
    rec.onend = () => setListening(false);
    recRef.current = rec; rec.start(); setListening(true);
  };

  const markers = useMemo<MapMarker[]>(() => {
    if (!city || !plan) return [];
    const names = [startPlace, ...plan.stops.map((s) => s.place)];
    return names.map((n, i) => ({ ...city.demo_points[n], kind: i === 0 ? "origin" : "destination", label: n }));
  }, [city, plan, startPlace]);
  const line = useMemo(() => legs.flatMap((l) => l.best.geometry), [legs]);
  const nextNudge = clock !== null ? nudges.find((n, i) => !fired.has(i) && n.at_min >= clock) : undefined;

  return (
    <div className="flex h-dvh flex-col bg-[#0b0f19] text-slate-100 lg:flex-row">
      <aside className="flex w-full flex-col gap-5 overflow-y-auto p-5 lg:w-[480px] lg:shrink-0" aria-label="Day planner">
        <header className="flex items-baseline justify-between">
          <h1 className="text-2xl font-bold tracking-tight">Pathwise <span className="text-amber-400">Day Planner</span></h1>
          <nav className="flex gap-3 text-sm text-slate-400"><Link href="/" className="hover:underline">Routes</Link><Link href="/indoor" className="hover:underline">Indoors</Link><Link href="/insights" className="hover:underline">Insights</Link></nav>
        </header>

        <div className="flex gap-2">
          {cities && Object.entries(cities).map(([id, c]) => (
            <button key={id} aria-pressed={cityId === id} onClick={() => { setCityId(id); setText(EXAMPLES[id]); setPlan(null); setItinerary([]); setLegs([]); }}
              className={`flex-1 rounded-xl border px-3 py-2.5 font-bold ${cityId === id ? "border-amber-400 bg-amber-400/10" : "border-slate-700"}`}>{c.name}</button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Mobility profile">
          {(["wheelchair", "blind", "low_vision"] as ProfileId[]).map((p) => (
            <button key={p} aria-pressed={profile === p} onClick={() => setProfile(p)}
              className={`rounded-xl border px-2 py-2.5 text-sm font-bold ${profile === p ? "border-amber-400 bg-amber-400 text-[#0b0f19]" : "border-slate-700"}`}>
              {p === "low_vision" ? "Low vision" : p === "blind" ? "Blind / cane" : "Wheelchair"}
            </button>
          ))}
        </div>

        <section aria-label="Tell me your day">
          <label htmlFor="day" className="mb-2 block text-sm font-bold uppercase tracking-wider text-slate-400">Where do you need to be today?</label>
          <textarea id="day" value={text} onChange={(e) => setText(e.target.value)} rows={4}
            className="w-full rounded-xl border border-slate-700 bg-slate-900 p-3 text-base leading-relaxed" />
          <div className="mt-2 flex gap-2">
            <button onClick={listen} aria-pressed={listening}
              className={`rounded-lg border px-4 py-2.5 font-bold ${listening ? "border-red-400 bg-red-500/20 text-red-200" : "border-slate-700"}`}>
              {listening ? "● Listening… tap to stop" : "🎤 Speak"}
            </button>
            <button onClick={makePlan} disabled={!!busy} className="flex-1 rounded-lg bg-amber-400 px-4 py-2.5 font-bold text-[#0b0f19] hover:bg-amber-300 disabled:opacity-60">
              Plan my day
            </button>
          </div>
        </section>

        {busy && <p role="status" className="text-sm text-amber-300">{busy}</p>}
        {error && <p role="alert" className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm">{error}</p>}

        {itinerary.length > 0 && (
          <section aria-label="Your itinerary" aria-live="polite">
            <div className="mb-2 flex items-baseline justify-between">
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400">{tomorrow ? "Tomorrow" : "Today"} · {itinerary.length} trips</h2>
              <span className="text-xs text-slate-400">parsed by {plan?.source === "claude" ? "Claude" : "on-device rules"}</span>
            </div>
            <ol className="relative space-y-3 border-l-2 border-slate-800 pl-5">
              <li className="text-sm text-slate-400"><span className="absolute -left-[7px] mt-1.5 h-3 w-3 rounded-full bg-green-500" />Start at <b className="text-slate-200">{startPlace}</b></li>
              {itinerary.map((l, i) => (
                <li key={i} className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
                  <span className="absolute -left-[7px] mt-1.5 h-3 w-3 rounded-full bg-amber-400" />
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-lg font-bold">Leave {fmt(l.depart_min)}</p>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${l.ease_score >= 85 ? "bg-emerald-500/15 text-emerald-300" : l.ease_score >= 65 ? "bg-amber-500/15 text-amber-300" : "bg-orange-500/15 text-orange-300"}`}>ease {l.ease_score}</span>
                  </div>
                  <p className="text-sm">→ <b>{l.to}</b>{l.arrive_by_min !== null && <> by {fmt(l.arrive_by_min)}</>} · {l.eta_min} min trip · stay {l.stay_min} min</p>
                  {l.late_by_min > 0 && <p className="mt-1 text-sm font-bold text-red-300">⚠ Too tight: you&apos;d arrive {l.late_by_min} min late. Shorten the previous stop or move this one.</p>}
                  <p className="mt-1 text-xs text-slate-400">{l.summary}</p>
                  <p className="mt-1 text-xs text-slate-400">Buffer {l.buffer_min} min: {l.buffer_reasons.join("; ")}</p>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex flex-wrap gap-2">
              <button onClick={downloadDay} className="rounded-lg border border-emerald-500/60 px-4 py-2.5 font-bold text-emerald-300 hover:bg-emerald-500/10">⤓ Save whole day offline</button>
              <button onClick={simulate} className="rounded-lg border border-sky-500/60 px-4 py-2.5 font-bold text-sky-300 hover:bg-sky-500/10">▶ Simulate day (1 min/sec)</button>
            </div>
            {offlineSaved && <p className="mt-2 text-sm text-emerald-300">Offline: {offlineSaved}</p>}
          </section>
        )}

        {(clock !== null || log.length > 0) && (
          <section aria-label="Glasses nudges" className="rounded-2xl border border-sky-900 bg-sky-950/30 p-4">
            <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-sky-300">Glasses · {clock !== null ? `simulated ${fmt(clock)}` : "live"}</h2>
            {nextNudge && <p className="mb-2 text-xs text-slate-400">Next nudge at {fmt(nextNudge.at_min)}</p>}
            <ul className="space-y-1.5 text-sm" aria-live="assertive">
              {log.map((l, i) => <li key={i} className={i === 0 ? "font-bold" : "text-slate-400"}>{l}</li>)}
            </ul>
          </section>
        )}
      </aside>
      <main className="relative min-h-[50vh] flex-1 overflow-hidden">
        {city && <RouteMap center={city.center} best={line.length ? line : undefined} markers={markers} />}
      </main>
    </div>
  );
}
