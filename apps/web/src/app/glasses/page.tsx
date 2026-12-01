import AppHeader from "@/components/ui/AppHeader";
import GlassesHud from "@/components/GlassesHud";
import { GLASSES_DEMO } from "@/lib/glassesHud";

export const metadata = { title: "Glasses view · Baseera" };

export default function GlassesPage() {
  return (
    <div className="min-h-app bg-paper px-5 py-6">
      <div className="mx-auto max-w-5xl"><AppHeader title="Glasses view" /></div>
      <main className="mx-auto grid max-w-5xl gap-8 py-6 lg:grid-cols-[1fr_300px] lg:items-start">
        <GlassesHud timeline={GLASSES_DEMO} />
        <aside className="space-y-3 text-sm text-ink-2">
          <p className="eyebrow">What the wearer gets</p>
          <ul className="space-y-2">
            <li><b className="text-ink">Room numbers as holograms.</b> The plaque above the door is read and pinned in view, then spoken.</li>
            <li><b className="text-ink">Obstacles before the cane finds them.</b> Clock direction and distance; amber is caution, red is stop.</li>
            <li><b className="text-ink">The next move.</b> Turn-by-turn from the crowdsourced indoor map, spoken through the glasses&apos; open-ear speakers.</li>
          </ul>
          <p>Every room a visitor passes is added to the shared indoor map, so the next person can be guided to it.</p>
        </aside>
      </main>
    </div>
  );
}
