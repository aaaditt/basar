"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { get, set } from "idb-keyval";
import { City, Insights as Data, ProfileId, getCities, getInsights } from "@/lib/api";
import { cacheCities, loadCachedCities } from "@/lib/venueStore";
import { RAMP, cellValue, domainOf, type Layer } from "./InsightsMap";

const InsightsMap = dynamic(() => import("./InsightsMap"), { ssr: false, loading: () => <div className="h-full w-full animate-pulse bg-slate-900" /> });

const PROFILES: [ProfileId, string][] = [["wheelchair", "Wheelchair"], ["blind", "Blind"], ["low_vision", "Low vision"]];
const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);

function Tile({ value, label, note }: { value: string; label: string; note?: string }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-3">
      <div className="text-2xl font-bold tabular-nums">{value}</div>
      <div className="text-xs text-slate-400">{label}</div>
      {note && <div className="mt-1 text-[11px] text-slate-400">{note}</div>}
    </div>
  );
}

export default function Insights() {
  const [cities, setCities] = useState<Record<string, City> | null>(null);
  const [cityId, setCityId] = useState("dubai-downtown");
  const [profile, setProfile] = useState<ProfileId>("wheelchair");
  const [layer, setLayer] = useState<Layer>("friction");
  const [data, setData] = useState<Data | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cached, setCached] = useState(false);

  const load = useCallback(async (city: string, prof: ProfileId) => {
    setCityId(city); setProfile(prof); setFocus(null); setError(null);
    const key = `insights:${city}:${prof}`;
    try {
      const d = await getInsights(city, prof);
      setData(d); setCached(false); set(key, d);
    } catch {
      const d = await get<Data>(key);
      setData(d ?? null); setCached(!!d);
      if (!d) setError("Routing service unreachable and this view isn't saved on the device yet.");
    }
  }, []);

  useEffect(() => {
    getCities().then((c) => { cacheCities(c); return c; }).catch(() => loadCachedCities())
      .then((c) => { if (c) { setCities(c); load("dubai-downtown", "wheelchair"); } else setError("Routing service unreachable on :8000."); });
  }, [load]);

  const city = cities?.[cityId];
  const s = data?.summary;
  const fixes = data?.fixes.slice(0, 10) ?? [];
  const [lo, hi] = useMemo(() => domainOf((data?.cells.features ?? []).map((f) => cellValue(f.properties, layer))), [data, layer]);
  const maxIssue = Math.max(1, ...(s?.top_issues.map((t) => t.count) ?? [1]));

  return (
    <div className="flex h-dvh flex-col bg-[#0b0f19] text-slate-100 lg:flex-row">
      <aside className="flex w-full flex-col gap-5 overflow-y-auto p-5 lg:w-[460px] lg:shrink-0" aria-label="City accessibility insights">
        <header className="flex items-baseline justify-between">
          <h1 className="text-2xl font-bold tracking-tight">Pathwise <span className="text-amber-400">Insights</span></h1>
          <nav className="flex gap-3 text-sm text-slate-400">
            <Link href="/" className="hover:underline">Routes</Link><Link href="/plan" className="hover:underline">Planner</Link><Link href="/indoor" className="hover:underline">Indoors</Link>
          </nav>
        </header>
        <p className="-mt-3 text-sm text-slate-400">
          Where the street network fights each kind of traveller, and the single fixes that would open up the most city.
          For councils, NGOs and OSM mappers.
        </p>

        <div className="flex gap-2">
          {cities && Object.entries(cities).map(([id, c]) => (
            <button key={id} aria-pressed={cityId === id} onClick={() => load(id, profile)}
              className={`flex-1 rounded-xl border px-3 py-2.5 font-bold ${cityId === id ? "border-amber-400 bg-amber-400/10" : "border-slate-700"}`}>{c.name}</button>
          ))}
        </div>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Profile">
          {PROFILES.map(([p, l]) => (
            <button key={p} aria-pressed={profile === p} onClick={() => load(cityId, p)}
              className={`rounded-lg border py-2 text-sm font-bold ${profile === p ? "border-amber-400 bg-amber-400 text-[#0b0f19]" : "border-slate-700"}`}>{l}</button>
          ))}
        </div>

        {error && <p role="alert" className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm">{error}</p>}
        {cached && <p className="text-xs font-bold text-emerald-300">● Offline: showing the copy saved on this device</p>}

        {s && (
          <>
            <section aria-label="Headline numbers" className="grid grid-cols-2 gap-2">
              <Tile value={`${s.reachable_pct}%`} label="of paths reachable" note={`of ${s.street_km} km mapped`} />
              <Tile value={s.median_ease === null ? "—" : String(s.median_ease)} label="median ease score (/100)" />
              <Tile value={String(s.blocking_elements)} label="barriers that block this profile" />
              <Tile value={s.coverage_pct === null ? "—" : `${s.coverage_pct}%`} label="data coverage" note="tags needed to judge this profile" />
            </section>

            {fixes.length > 0 ? (
              <section aria-label="Fix list">
                <h2 className="mb-1 text-sm font-bold uppercase tracking-wider text-slate-400">Top fixes</h2>
                <p className="mb-2 text-xs text-slate-400">
                  Fixing the top 10 would open <strong className="text-slate-100">{km(s.fix_gain_top10_m)}</strong> more paths to {PROFILES.find(([p]) => p === profile)?.[1].toLowerCase()} users.
                </p>
                <ol className="space-y-1.5">
                  {fixes.map((f, i) => (
                    <li key={i}>
                      <button onClick={() => setFocus(i)} aria-pressed={focus === i}
                        className={`flex w-full items-start gap-3 rounded-lg border p-2 text-left text-sm ${focus === i ? "border-amber-400 bg-amber-400/10" : "border-slate-800 hover:border-slate-600"}`}>
                        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-amber-400 text-xs font-bold text-[#0b0f19]">{i + 1}</span>
                        <span className="flex-1">
                          <span className="font-bold capitalize">{f.why.join(", ")}</span>{f.near && <span className="text-slate-300"> near {f.near}</span>}
                          {f.alternatives > 0 && <span className="block text-xs text-slate-400">or {f.alternatives === 1 ? "the 1 similar spot" : `any of ${f.alternatives} similar spots`} beside it: fixing either opens the same area</span>}
                          {f.reported && <span className="block text-xs text-slate-400">reported by visitors</span>}
                        </span>
                        <span className="shrink-0 text-right font-bold tabular-nums">+{km(f.gain_m)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            ) : (
              <p className="rounded-lg border border-slate-800 p-3 text-sm text-slate-300">
                Nothing fully blocks this profile here; the friction is in the details below (crossings, signals, surfaces).
              </p>
            )}

            <section aria-label="Most common issues">
              <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-slate-400">Most common issues</h2>
              <ul className="space-y-1.5">
                {s.top_issues.map((t) => (
                  <li key={t.label} className="text-sm">
                    <div className="flex justify-between"><span>{t.label}</span><span className="tabular-nums text-slate-300">{t.count.toLocaleString()}</span></div>
                    <div className="mt-0.5 h-1.5 rounded-full bg-slate-800"><div className="h-1.5 rounded-full bg-[#338ced]" style={{ width: `${(100 * t.count) / maxIssue}%` }} /></div>
                  </li>
                ))}
              </ul>
            </section>

            {data!.survey.length > 0 && (
              <section aria-label="Survey targets">
                <h2 className="mb-1 text-sm font-bold uppercase tracking-wider text-slate-400">Map these next</h2>
                <p className="mb-2 text-xs text-slate-400">Areas with the most paths but the least data for this profile. An hour of OSM mapping, or a few Pathwise walks, helps most here.</p>
                <ul className="space-y-1 text-sm">
                  {data!.survey.slice(0, 4).map((v, i) => (
                    <li key={i} className="flex justify-between rounded-lg border border-slate-800 px-2 py-1.5">
                      <a className="underline-offset-2 hover:underline" target="_blank" rel="noreferrer"
                        href={`https://www.openstreetmap.org/#map=18/${v.center[1]}/${v.center[0]}`}>{v.center[1].toFixed(4)}, {v.center[0].toFixed(4)} ↗</a>
                      <span className="text-slate-400">{Math.round(v.coverage * 100)}% data · {km(v.street_m)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </aside>

      <main className="relative min-h-[60vh] flex-1 overflow-hidden">
        {city && <InsightsMap center={city.center} data={data} layer={layer} fixes={fixes} focus={focus} onFix={setFocus} />}
        <div className="absolute left-3 top-3 z-10 rounded-xl bg-white/95 p-3 text-xs text-[#0b0f19] shadow-lg">
          <div className="mb-2 flex gap-1" role="tablist" aria-label="Heatmap layer">
            {([["friction", "Friction"], ["gaps", "Data gaps"]] as const).map(([k, l]) => (
              <button key={k} role="tab" aria-selected={layer === k} onClick={() => setLayer(k)}
                className={`rounded-md px-2 py-1 font-bold ${layer === k ? "bg-[#0b0f19] text-white" : "bg-slate-200"}`}>{l}</button>
            ))}
          </div>
          <div className="h-2.5 w-48 rounded-sm" style={{ background: `linear-gradient(90deg, ${RAMP.map(([v, c]) => `${c} ${v}%`).join(", ")})` }} />
          <div className="mt-1 flex w-48 justify-between text-[11px] text-slate-600">
            {layer === "friction"
              ? <><span>ease {100 - lo} · smoother</span><span>harder · {100 - hi}</span></>
              : <><span>{100 - lo}% tagged</span><span>{100 - hi}% tagged</span></>}
          </div>
          <div className="text-[10px] text-slate-500">scaled to this city (5th–95th percentile)</div>
          <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-slate-600"><span className="grid h-4 w-4 place-items-center rounded-full bg-amber-400 text-[9px] font-bold">1</span> top fix (see list)</div>
        </div>
      </main>
    </div>
  );
}
