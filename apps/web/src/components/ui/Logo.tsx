/**
 * Baseera mark: the eight-point khatam star of Gulf mashrabiya screens, with an eye at its
 * centre ("baseera" = insight, inner sight). Strokes only, so it reads at 16 px and in one colour.
 */
export function LogoMark({ size = 32, className = "", animate = false }: { size?: number; className?: string; animate?: boolean }) {
  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className={`${className} ${animate ? "logo-draw" : ""}`} aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth={6} strokeLinejoin="round" strokeLinecap="round">
      <path pathLength={100} d="M16 16 H84 V84 H16 Z" />
      <path pathLength={100} d="M50 2 L98 50 L50 98 L2 50 Z" />
      <path pathLength={100} d="M27 50 Q50 31 73 50 Q50 69 27 50 Z" strokeWidth={5} />
      <circle cx="50" cy="50" r="7.5" fill="currentColor" stroke="none" />
    </svg>
  );
}

export default function Logo({ tone = "light" }: { tone?: "light" | "dark" }) {
  const word = tone === "light" ? "text-limestone" : "text-ink";
  return (
    <span className="flex items-center gap-2.5">
      <LogoMark size={30} className="text-dune" />
      <span className={`font-display text-[1.45rem] font-semibold leading-none tracking-tight ${word}`}>Baseera</span>
      <span lang="ar" dir="rtl" className={`font-arabic text-lg leading-none ${tone === "light" ? "text-dune" : "text-ink-2"}`}>بصيرة</span>
    </span>
  );
}
