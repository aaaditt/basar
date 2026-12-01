import Link from "next/link";
import HeroVideo from "@/components/HeroVideo";
import { LogoMark } from "@/components/ui/Logo";

export const metadata = { title: "Baseera · see the way in" };

/** One khatam tile of the mashrabiya lattice; the hero repeats it with staggered fade-ins. */
function Lattice() {
  const cols = 9, rows = 7, s = 120;
  const tiles = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const delay = ((c * 0.11 + r * 0.07) % 1.4).toFixed(2);
      tiles.push(
        <g key={`${r}-${c}`} transform={`translate(${c * s} ${r * s})`} className="lattice-tile" style={{ animationDelay: `${delay}s` }}>
          <path d="M32 32 H88 V88 H32 Z" />
          <path d="M60 20 L100 60 L60 100 L20 60 Z" />
          <path d="M0 60 H20 M100 60 H120 M60 0 V20 M60 100 V120" />
        </g>,
      );
    }
  }
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 h-full w-[min(1080px,100%)] text-dune/[0.13] [mask-image:linear-gradient(to_left,black_35%,transparent)]"
      viewBox={`0 0 ${cols * s} ${rows * s}`} preserveAspectRatio="xMaxYMid slice" fill="none" stroke="currentColor" strokeWidth={1.5}>
      {tiles}
    </svg>
  );
}

const JOURNEY = [
  { place: "Before you leave", title: "A day that fits your energy", body: "Tell it your errands in plain words. It orders them around heat, rest stops and step-free transfers.", href: "/plan", cta: "Plan your day" },
  { place: "Street", title: "A route without the kerb", body: "Routes score every crossing, kerb and step for your profile. A wheelchair route never ends at a staircase.", href: "/routes", cta: "Plan a route" },
  { place: "Building", title: "Inside, where maps stop", body: "Visitors' walks and glasses video become a shared indoor map: entrances, lifts, room numbers and shops.", href: "/indoor", cta: "Open indoor maps" },
  { place: "Doorway", title: "Eyes when you need them", body: "The camera reads the room number above the door, spots the chair in your path and tells you where to turn.", href: "/glasses", cta: "Watch the glasses view" },
];

const PROFILES = [
  { who: "Wheelchair users", gets: "Step-free routes and lifts that are known to work, with the reason for every detour." },
  { who: "Blind users", gets: "Turn-by-turn speech through the glasses' open-ear speakers, obstacles by clock direction, room numbers read aloud." },
  { who: "Low-vision users", gets: "High-contrast screens, Braille Institute type, signs and small print read from the camera." },
];

export default function Home() {
  return (
    <main className="bg-paper text-ink">
      {/* Hero */}
      <section className="relative overflow-hidden bg-gulf text-limestone">
        <Lattice />
        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-5 pb-20 pt-14 md:grid-cols-[1.15fr_0.85fr] md:pt-20 lg:gap-20">
          <div>
            <LogoMark size={64} animate className="hero-line text-dune" />
            <h1 className="hero-line mt-8 font-display text-[clamp(2.8rem,6.5vw,5.2rem)] font-semibold leading-[0.98] tracking-[-0.02em]" style={{ animationDelay: ".15s" }}>
              See the way in.
            </h1>
            <p className="hero-line mt-6 max-w-[34rem] text-lg leading-relaxed text-limestone/85 md:text-xl" style={{ animationDelay: ".3s" }}>
              Baseera guides blind, low-vision and wheelchair users across Dubai, from the street to the right seat in the right room.
              Routes that avoid kerbs and steps, a map of indoors built by the people who walk it, and glasses that read the door for you.
            </p>
            <div className="hero-line mt-9 flex flex-wrap gap-3" style={{ animationDelay: ".45s" }}>
              <Link href="/routes" className="rounded-full bg-dune px-6 py-3 font-bold text-gulf transition-transform hover:-translate-y-0.5">Plan a route</Link>
              <Link href="/glasses" className="rounded-full border border-limestone/35 px-6 py-3 font-bold text-limestone transition-colors hover:bg-white/10">Watch the glasses view</Link>
            </div>
            <p className="hero-line mt-12 flex items-baseline gap-3" style={{ animationDelay: ".6s" }}>
              <span lang="ar" dir="rtl" className="font-arabic text-3xl text-dune">بصيرة</span>
              <span className="text-base text-limestone/65">insight, the sight that does not need eyes</span>
            </p>
          </div>
          <HeroVideo />
        </div>
      </section>

      {/* Journey: street to seat, drawn along the route line */}
      <section className="mx-auto max-w-6xl px-5 py-20" aria-labelledby="journey">
        <h2 id="journey" className="max-w-2xl font-display text-4xl font-semibold leading-tight tracking-tight">One companion, from the kerb to the classroom.</h2>
        <ol className="relative mt-14 grid gap-12 md:grid-cols-4 md:gap-8">
          <span aria-hidden="true" className="absolute left-[11px] top-3 h-[calc(100%-1.5rem)] w-1 rounded-full bg-dune md:left-0 md:top-[11px] md:h-1 md:w-full" />
          {JOURNEY.map((j) => (
            <li key={j.place} className="relative pl-12 md:pl-0 md:pt-12">
              <span aria-hidden="true" className="absolute left-0 top-0 grid h-[26px] w-[26px] place-items-center rounded-full border-4 border-dune bg-paper" />
              <p className="text-sm font-bold text-teal">{j.place}</p>
              <h3 className="mt-1 font-display text-2xl font-semibold leading-snug">{j.title}</h3>
              <p className="mt-3 leading-relaxed text-ink-2">{j.body}</p>
              <Link href={j.href} className="mt-4 inline-block font-bold text-ink underline decoration-dune decoration-[3px] underline-offset-[6px] hover:decoration-ink">{j.cta}</Link>
            </li>
          ))}
        </ol>
      </section>

      {/* The data gap */}
      <section className="border-y border-rule bg-paper-2">
        <div className="mx-auto grid max-w-6xl gap-10 px-5 py-20 md:grid-cols-[auto_1fr] md:items-center md:gap-16">
          <p className="font-display text-[clamp(5rem,13vw,9rem)] font-semibold leading-none tracking-[-0.04em] text-ink">
            3<span className="text-ink-2/50">/589</span>
          </p>
          <div className="max-w-xl">
            <h2 className="font-display text-3xl font-semibold leading-tight tracking-tight">Downtown Dubai crossings with kerb data on the open map.</h2>
            <p className="mt-4 text-lg leading-relaxed text-ink-2">
              Navigation apps cannot avoid what nobody has recorded. Every walk with Baseera adds what it saw: a kerb, a working lift, a room number.
              Reports are confirmed by the next visitor and expire when they go stale, so the map gets better the more it is used.
            </p>
          </div>
        </div>
      </section>

      {/* Who it is for */}
      <section className="mx-auto max-w-6xl px-5 py-20" aria-labelledby="who">
        <h2 id="who" className="font-display text-4xl font-semibold tracking-tight">Tuned to the person, not the average.</h2>
        <dl className="mt-10 divide-y divide-rule border-y border-rule">
          {PROFILES.map((p) => (
            <div key={p.who} className="grid gap-2 py-6 md:grid-cols-[280px_1fr] md:gap-10">
              <dt className="font-display text-2xl font-semibold">{p.who}</dt>
              <dd className="text-lg leading-relaxed text-ink-2">{p.gets}</dd>
            </div>
          ))}
        </dl>
      </section>

      <footer className="bg-gulf text-limestone">
        <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-12 md:flex-row md:items-end md:justify-between">
          <div>
            <LogoMark size={40} className="text-dune" />
            <p className="mt-4 font-display text-2xl">Least resistance, not least distance.</p>
            <p className="mt-2 text-sm text-limestone/70">Built by Aadit and Abhishekh. Open data from OpenStreetMap contributors.</p>
          </div>
          <Link href="/routes" className="self-start rounded-full bg-dune px-6 py-3 font-bold text-gulf md:self-auto">Start with a route</Link>
        </div>
      </footer>
    </main>
  );
}
