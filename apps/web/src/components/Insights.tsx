"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import { get, set } from "idb-keyval";
import { City, Insights as Data, ProfileId, getCities, getInsights } from "@/lib/api";
import { cacheCities, loadCachedCities } from "@/lib/venueStore";
import AppHeader from "@/components/ui/AppHeader";
import { RAMP, cellValue, domainOf, type Layer } from "./InsightsMap";

const InsightsMap = dynamic(() => import("./InsightsMap"), { ssr: false, loading: () => <div className="h-full w-full animate-pulse bg-paper-2" /> });

const PROFILES: [ProfileId, string][] = [["wheelchair", "Wheelchair"], ["blind", "Blind"], ["low_vision", "Low vision"]];
const km = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`);

/** Secondary KPI: serif numeral over a label and an optional note, no box. */
function Figure({ value, label, note }: { value: string; label: string; note?: string }) {
  return (
    <div className="px-3 first:pl-0 last:pr-0">
      <div className="numeral text-3xl leading-none text-ink">{value}</div>
      <div className="mt-1.5 text-sm font-bold leading-snug text-ink">{label}</div>
      {note && <div className="mt-0.5 text-xs leading-snug text-ink-2">{note}</div>}
    </div>
  );
}

function SectionHead({ eyebrow, title, id }: { eyebrow: string; title: string; id: string }) {
  return (
    <div className="mb-3 border-t-2 border-ink pt-2">
      <p className="eyebrow">{eyebrow}</p>
      <h2 id={id} className="mt-0.5 font-display text-xl font-semibold leading-tight text-ink">{title}</h2>
    </div>
  );
}

/** Segmented control button: selected = ink fill, paper text. */
const seg = (on: boolean) =>
  `border border-ink px-3 py-2 text-sm font-bold transition-colors ${on ? "bg-ink text-paper" : "bg-paper text-ink hover:bg-paper-2"}`;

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
  const profileLabel = PROFILES.find(([p]) => p === profile)?.[1].toLowerCase();

  return (
    <div className="flex h-app flex-col bg-paper text-ink lg:flex-row">
      <aside className="flex w-full flex-col gap-7 overflow-y-auto border-rule px-5 pb-10 pt-5 lg:w-[480px] lg:shrink-0 lg:border-r" aria-label="City accessibility insights">
        <AppHeader title="City insights">
          <span className="eyebrow hidden sm:inline">Civic data report</span>
        </AppHeader>

        <p className="-mt-3 max-w-prose text-[0.95rem] leading-relaxed text-ink-2">
          Where the street network fights each kind of traveller, and the single fixes that would open up the most city.
          For councils, NGOs and OSM mappers.
        </p>

        <div className="space-y-3">
          <div>
            <p className="eyebrow mb-1.5" id="city-label">City</p>
            <div className="flex" role="group" aria-labelledby="city-label">
              {cities && Object.entries(cities).map(([id, c], i) => (
                <button key={id} aria-pressed={cityId === id} onClick={() => load(id, profile)}
                  className={`flex-1 ${seg(cityId === id)} ${i > 0 ? "-ml-px" : ""}`}>{c.name}</button>
              ))}
            </div>
          </div>
          <div>
            <p className="eyebrow mb-1.5">Mobility profile</p>
            <div className="grid grid-cols-3" role="group" aria-label="Profile">
              {PROFILES.map(([p, l], i) => (
                <button key={p} aria-pressed={profile === p} onClick={() => load(cityId, p)}
                  className={`${seg(profile === p)} ${i > 0 ? "-ml-px" : ""}`}>{l}</button>
              ))}
            </div>
          </div>
        </div>

        {error && <p role="alert" className="border-l-4 border-oxide bg-oxide-2 px-3 py-2.5 text-sm text-ink"><strong className="text-oxide">Error: </strong>{error}</p>}
        {cached && <p className="border-l-4 border-teal bg-teal-2 px-3 py-2 text-sm font-bold text-teal">Offline: showing the copy saved on this device</p>}

        {s && (
          <>
            <section aria-label="Headline numbers">
              <div className="border-y border-rule py-4">
                <p className="eyebrow">Reachable from the main network</p>
                <div className="mt-1 flex items-end gap-4">
                  <span className="numeral text-[4.5rem] leading-[0.9] text-ink">{s.reachable_pct}%</span>
                  <span className="pb-1.5 text-sm leading-snug text-ink-2">
                    <strong className="block text-base text-ink">of paths reachable</strong>
                    of {s.street_km} km mapped, for {profileLabel} users
                  </span>
                </div>
                <div className="mt-3 h-2 bg-paper-3" aria-hidden="true">
                  <div className="h-2 bg-ink" style={{ width: `${Math.max(0, Math.min(100, s.reachable_pct))}%` }} />
                </div>
              </div>
              <div className="grid grid-cols-3 divide-x divide-rule border-b border-rule py-4">
                <Figure value={s.median_ease === null ? "—" : String(s.median_ease)} label="median ease" note="score out of 100" />
                <Figure value={String(s.blocking_elements)} label="barriers" note="that block this profile" />
                <Figure value={s.coverage_pct === null ? "—" : `${s.coverage_pct}%`} label="data coverage" note="tags needed to judge" />
              </div>
              <p className="mt-3 text-sm leading-relaxed text-ink-2">
                <span className="font-bold text-ink">Method. </span>
                Barriers are ranked by how many metres of path become reachable from the main network if that one spot is fixed.
              </p>
            </section>

            {fixes.length > 0 ? (
              <section aria-labelledby="fix-h">
                <SectionHead eyebrow="Fix list" title="Where one repair opens the most street" id="fix-h" />
                <p className="mb-3 text-sm leading-relaxed text-ink-2">
                  Fixing the top 10 would open <strong className="text-ink">{km(s.fix_gain_top10_m)}</strong> more paths to {profileLabel} users.
                  Select a row to find it on the map.
                </p>
                <div className="flex border-b border-ink pb-1 text-[0.7rem] font-bold uppercase tracking-[0.12em] text-ink-2" aria-hidden="true">
                  <span className="w-10 pl-3">No.</span><span className="flex-1 pl-1">Barrier</span><span>Opens up</span>
                </div>
                <ol>
                  {fixes.map((f, i) => (
                    <li key={i} className="border-b border-rule">
                      <button onClick={() => setFocus(i)} aria-pressed={focus === i}
                        className={`flex w-full items-baseline gap-3 border-l-4 py-2.5 pl-2 pr-1 text-left text-sm transition-colors ${focus === i ? "border-ink bg-saffron-2" : "border-transparent hover:bg-paper-2"}`}>
                        <span className="numeral w-7 shrink-0 text-right text-2xl leading-none text-ink">{i + 1}</span>
                        <span className="flex-1 leading-snug">
                          <span className="font-bold capitalize text-ink">{f.why.join(", ")}</span>
                          {f.near && <span className="text-ink-2"> near <span className="text-ink">{f.near}</span></span>}
                          {f.alternatives > 0 && <span className="mt-0.5 block text-xs text-ink-2">or {f.alternatives === 1 ? "the 1 similar spot" : `any of ${f.alternatives} similar spots`} beside it: fixing either opens the same area</span>}
                          {f.reported && <span className="mt-0.5 block text-xs font-bold text-teal">Reported by visitors</span>}
                        </span>
                        <span className="numeral shrink-0 text-right text-base tabular-nums text-ink">+{km(f.gain_m)}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            ) : (
              <p className="border-y border-rule py-3 text-sm leading-relaxed text-ink-2">
                Nothing fully blocks this profile here; the friction is in the details below (crossings, signals, surfaces).
              </p>
            )}

            <section aria-labelledby="issues-h">
              <SectionHead eyebrow="Top issues" title="What gets in the way most often" id="issues-h" />
              <ul className="space-y-2.5">
                {s.top_issues.map((t) => (
                  <li key={t.label} className="text-sm">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="text-ink">{t.label}</span>
                      <span className="tabular-nums font-bold text-ink">{t.count.toLocaleString()}</span>
                    </div>
                    <div className="mt-1 h-1.5 bg-paper-3" aria-hidden="true">
                      <div className="h-1.5 bg-ink-2" style={{ width: `${(100 * t.count) / maxIssue}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            </section>

            {data!.survey.length > 0 && (
              <section aria-labelledby="survey-h">
                <SectionHead eyebrow="Survey targets" title="Map these next" id="survey-h" />
                <p className="mb-3 text-sm leading-relaxed text-ink-2">Areas with the most paths but the least data for this profile. An hour of OSM mapping, or a few Baseera walks, helps most here.</p>
                <ul className="border-t border-rule text-sm">
                  {data!.survey.slice(0, 4).map((v, i) => (
                    <li key={i} className="flex items-baseline justify-between gap-3 border-b border-rule py-2">
                      <a className="font-bold text-ink underline decoration-rule decoration-2 underline-offset-4 hover:decoration-ink" target="_blank" rel="noreferrer"
                        href={`https://www.openstreetmap.org/#map=18/${v.center[1]}/${v.center[0]}`}>
                        <span className="tabular-nums">{v.center[1].toFixed(4)}, {v.center[0].toFixed(4)}</span>
                        <span aria-hidden="true"> ↗</span><span className="sr-only"> (opens OpenStreetMap in a new tab)</span>
                      </a>
                      <span className="shrink-0 text-right tabular-nums text-ink-2">{Math.round(v.coverage * 100)}% data · {km(v.street_m)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </aside>

      <main className="relative min-h-[60vh] flex-1 overflow-hidden bg-paper-2">
        {city && <InsightsMap center={city.center} data={data} layer={layer} fixes={fixes} focus={focus} onFix={setFocus} />}
        <div className="absolute left-3 top-3 z-10 w-60 border border-ink bg-paper p-3 text-xs text-ink shadow-[3px_3px_0_0_rgba(22,24,29,0.18)]">
          <p className="eyebrow mb-2">Heatmap layer</p>
          <div className="mb-3 flex" role="tablist" aria-label="Heatmap layer">
            {([["friction", "Friction"], ["gaps", "Data gaps"]] as const).map(([k, l], i) => (
              <button key={k} role="tab" aria-selected={layer === k} onClick={() => setLayer(k)}
                className={`flex-1 border border-ink px-2 py-1 font-bold ${i > 0 ? "-ml-px" : ""} ${layer === k ? "bg-ink text-paper" : "bg-paper text-ink hover:bg-paper-2"}`}>{l}</button>
            ))}
          </div>
          <div className="h-3 w-full border border-ink/30" style={{ background: `linear-gradient(90deg, ${RAMP.map(([v, c]) => `${c} ${v}%`).join(", ")})` }} />
          <div className="mt-1 flex w-full justify-between gap-2 text-[11px] leading-tight text-ink-2">
            {layer === "friction"
              ? <><span><b className="text-ink">Smoother</b><br />ease {100 - lo}</span><span className="text-right"><b className="text-ink">Harder</b><br />ease {100 - hi}</span></>
              : <><span><b className="text-ink">Well tagged</b><br />{100 - lo}% tagged</span><span className="text-right"><b className="text-ink">Data gap</b><br />{100 - hi}% tagged</span></>}
          </div>
          <p className="mt-1.5 text-[11px] italic leading-snug text-ink-2">Scaled to this city (5th–95th percentile)</p>
          <div className="mt-2.5 space-y-1 border-t border-rule pt-2 text-[11px] text-ink-2">
            <div className="flex items-center gap-2">
              <span className="grid h-5 w-5 place-items-center rounded-full border-2 border-paper bg-ink text-[10px] font-bold text-paper outline outline-1 outline-ink" aria-hidden="true">1</span>
              Ranked fix (see list)
            </div>
            <div className="flex items-center gap-2">
              <span className="grid h-5 w-5 place-items-center rounded-full border-2 border-ink bg-saffron text-[10px] font-bold text-ink" aria-hidden="true">1</span>
              Selected fix
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
