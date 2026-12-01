"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV = [["/", "Routes"], ["/plan", "Day planner"], ["/indoor", "Indoors"], ["/eyes", "Eyes"], ["/glasses", "Glasses view"], ["/insights", "City insights"]] as const;

/**
 * Shared masthead: the Baseera wordmark (with بصيرة, "insight"), the page title, and
 * primary navigation with a visible + programmatic current-page state.
 */
export default function AppHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  const path = usePathname();
  return (
    <header className="border-b border-rule pb-4">
      <div className="flex items-baseline justify-between gap-3">
        <Link href="/" className="group flex items-baseline gap-2 no-underline" aria-label="Baseera home">
          <span className="font-display text-[1.65rem] font-semibold leading-none tracking-tight text-ink">Baseera</span>
          <span lang="ar" dir="rtl" className="text-sm text-ink-2">بصيرة</span>
        </Link>
        {children}
      </div>
      <nav aria-label="Primary" className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {NAV.map(([href, label]) => {
          const on = href === "/" ? path === "/" : path?.startsWith(href);
          return (
            <Link key={href} href={href} aria-current={on ? "page" : undefined}
              className={`border-b-2 pb-0.5 ${on ? "border-saffron font-bold text-ink" : "border-transparent text-ink-2 hover:border-rule hover:text-ink"}`}>
              {label}
            </Link>
          );
        })}
      </nav>
      <h1 className="mt-4 font-display text-3xl font-semibold leading-tight tracking-tight text-ink">{title}</h1>
    </header>
  );
}
