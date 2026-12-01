"use client";

import dynamic from "next/dynamic";
import AppHeader from "@/components/ui/AppHeader";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { City, ProfileId, RouteResponse, getCities, postBundle, postRoute } from "@/lib/api";
import { saveBundle, loadBundle } from "@/lib/bundleStore";
import { get, set } from "idb-keyval";
import { cacheCities, loadCachedCities } from "@/lib/venueStore";
import { OfflineRouter } from "@/lib/offlineRouter";
import { ItineraryLeg, LegInfo, Nudge, ParsedPlan, buildItinerary, fmt, nudgesFor, parseScheduleFallback, planDay } from "@/lib/itinerary";
import { speak } from "@/lib/speech";
import type { MapMarker } from "./RouteMap";

const RouteMap = dynamic(() => import("./RouteMap"), { ssr: false, loading: () => <div className="h-full w-full animate-pulse bg-paper-2" /> });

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
          if ("Notification" in window && Notification.permission === "granted") new Notification("Baseera", { body: n.text });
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

  const btnBase = "rounded-md border px-4 py-2.5 font-bold transition-colors";
  const toggle = (on: boolean) => on ? "border-ink bg-saffron text-ink" : "border-ink/30 bg-paper text-ink hover:bg-paper-2";
  const secondary = "border-ink/30 bg-paper text-ink hover:bg-paper-2";
  const easeBadge = (s: number) => s >= 85 ? "bg-teal-2" : s >= 65 ? "bg-saffron-2" : "bg-oxide-2";
  const easeWord = (s: number) => s >= 85 ? "easy" : s >= 65 ? "fair" : "hard";

  return (
    <div className="flex h-dvh flex-col bg-paper text-ink lg:flex-row">
      <aside className="flex w-full flex-col gap-6 overflow-y-auto border-rule px-5 py-5 lg:w-[470px] lg:shrink-0 lg:border-r" aria-label="Day planner">
        <AppHeader title="Plan your day" />

        <div className="space-y-3">
          <p className="eyebrow" id="city-label">City</p>
          <div className="flex gap-2" role="group" aria-labelledby="city-label">
            {cities && Object.entries(cities).map(([id, c]) => (
              <button key={id} aria-pressed={cityId === id} onClick={() => { setCityId(id); setText(EXAMPLES[id]); setPlan(null); setItinerary([]); setLegs([]); }}
                className={`flex-1 ${btnBase} ${toggle(cityId === id)}`}>{c.name}</button>
            ))}
          </div>
          <p className="eyebrow pt-1" aria-hidden="true">Travelling as</p>
          <div className="grid grid-cols-3 gap-2" role="group" aria-label="Mobility profile">
            {(["wheelchair", "blind", "low_vision"] as ProfileId[]).map((p) => (
              <button key={p} aria-pressed={profile === p} onClick={() => setProfile(p)}
                className={`${btnBase} px-2 text-sm ${toggle(profile === p)}`}>
                {p === "low_vision" ? "Low vision" : p === "blind" ? "Blind / cane" : "Wheelchair"}
              </button>
            ))}
          </div>
        </div>

        <section aria-label="Tell me your day" className="border-t border-rule pt-5">
          <label htmlFor="day" className="mb-2 block font-display text-xl font-semibold leading-snug">Where do you need to be today?</label>
          <textarea id="day" value={text} onChange={(e) => setText(e.target.value)} rows={4}
            className="w-full rounded-md border border-ink/40 bg-paper-2/60 p-3 text-base leading-relaxed text-ink" />
          <div className="mt-3 flex gap-2">
            <button onClick={listen} aria-pressed={listening}
              className={`${btnBase} ${listening ? "border-oxide bg-oxide-2 text-oxide" : secondary}`}>
              {listening ? "● Listening… tap to stop" : "Speak"}
            </button>
            <button onClick={makePlan} disabled={!!busy} className={`flex-1 ${btnBase} border-ink bg-ink text-paper hover:bg-ink/90 disabled:opacity-60`}>
              Plan my day
            </button>
          </div>
        </section>

        {busy && <p role="status" className="border-l-4 border-saffron pl-3 text-sm text-ink-2">{busy}</p>}
        {error && <p role="alert" className="rounded-md border-l-4 border-oxide bg-oxide-2 p-3 text-sm text-oxide"><b>Problem: </b>{error}</p>}

        {itinerary.length > 0 && (
          <section aria-label="Your itinerary" aria-live="polite" className="border-t border-rule pt-5">
            <div className="mb-4 flex items-baseline justify-between gap-3">
              <h2 className="font-display text-2xl font-semibold">{tomorrow ? "Tomorrow" : "Today"} <span className="text-ink-2">· {itinerary.length} trips</span></h2>
              <span className="text-xs text-ink-2">parsed by {plan?.source === "claude" ? "Claude" : "on-device rules"}</span>
            </div>
            <ol className="relative ml-[5.5rem] border-l-2 border-ink">
              <li className="relative pb-5 pl-5">
                <span aria-hidden="true" className="absolute -left-[7px] top-1.5 h-3 w-3 rounded-full border-2 border-ink bg-teal" />
                <span className="eyebrow absolute -left-[5.5rem] top-0.5 w-[4.75rem] pr-2 text-right">Start</span>
                <p className="text-base">at <b>{startPlace}</b></p>
              </li>
              {itinerary.map((l, i) => (
                <li key={i} className="relative border-t border-rule pb-5 pl-5 pt-4">
                  <span aria-hidden="true" className="absolute -left-[7px] top-6 h-3 w-3 rounded-full border-2 border-ink bg-saffron" />
                  <p className="absolute -left-[5.5rem] top-4 w-[4.75rem] pr-2 text-right leading-tight">
                    <span className="eyebrow block">Leave</span>
                    <span className="numeral block text-2xl text-ink">{fmt(l.depart_min)}</span>
                  </p>
                  <div className="flex items-start justify-between gap-3">
                    <p className="font-display text-xl font-semibold leading-snug">{l.to}</p>
                    <span className={`shrink-0 rounded-md border border-ink/20 px-2 py-0.5 text-sm font-bold text-ink ${easeBadge(l.ease_score)}`}>
                      ease <span className="tabular-nums">{l.ease_score}</span> <span className="font-normal">· {easeWord(l.ease_score)}</span>
                    </span>
                  </div>
                  <p className="mt-1 text-sm tabular-nums text-ink">
                    {l.arrive_by_min !== null && <>Arrive by <b>{fmt(l.arrive_by_min)}</b> · </>}{l.eta_min} min trip · stay {l.stay_min} min
                  </p>
                  {l.late_by_min > 0 && <p className="mt-2 rounded-md border-l-4 border-oxide bg-oxide-2 px-2 py-1.5 text-sm font-bold text-oxide">Too tight: you&apos;d arrive {l.late_by_min} min late. Shorten the previous stop or move this one.</p>}
                  <p className="mt-2 text-sm text-ink-2">{l.summary}</p>
                  <p className="mt-1 text-sm text-ink-2"><span className="font-bold">Buffer {l.buffer_min} min:</span> {l.buffer_reasons.join("; ")}</p>
                </li>
              ))}
            </ol>
            <div className="mt-4 flex flex-wrap gap-2">
              <button onClick={downloadDay} className={`${btnBase} ${secondary}`}>Save whole day offline</button>
              <button onClick={simulate} className={`${btnBase} ${secondary}`}>Simulate day <span className="font-normal text-ink-2">(1 min/sec)</span></button>
            </div>
            {offlineSaved && <p className="mt-3 rounded-md bg-teal-2 px-3 py-2 text-sm text-teal"><b>Saved offline:</b> {offlineSaved}</p>}
          </section>
        )}

        {(clock !== null || log.length > 0) && (
          <section aria-label="Glasses nudges" className="border-t-2 border-ink pt-4">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="eyebrow">Glasses transcript</h2>
              <span className="text-sm text-ink-2">{clock !== null ? <>simulated <span className="numeral text-lg text-ink">{fmt(clock)}</span></> : "live"}</span>
            </div>
            {nextNudge && <p className="mt-1 text-sm text-ink-2">Next nudge at <span className="tabular-nums">{fmt(nextNudge.at_min)}</span></p>}
            <ul className="mt-3 divide-y divide-rule border-y border-rule text-sm" aria-live="assertive">
              {log.map((l, i) => <li key={i} className={`py-2 font-mono text-[0.85rem] leading-relaxed ${i === 0 ? "font-bold text-ink" : "text-ink-2"}`}>{l}</li>)}
            </ul>
          </section>
        )}
      </aside>
      <main className="relative min-h-[50vh] flex-1 overflow-hidden border-t border-rule lg:border-t-0">
        {city && <RouteMap center={city.center} best={line.length ? line : undefined} markers={markers} />}
      </main>
    </div>
  );
}
