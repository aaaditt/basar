"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import Logo from "./Logo";

export const NAV = [
  ["/routes", "Routes"], ["/plan", "Day planner"], ["/indoor", "Indoors"], ["/eyes", "Eyes"], ["/glasses", "Glasses view"], ["/insights", "City insights"],
] as const;

/** Global brand bar: the mark, and primary navigation with a visible + programmatic current page. */
export default function SiteBar() {
  const path = usePathname();
  return (
    <header className="sitebar sticky top-0 z-40 bg-gulf text-limestone">
      <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-6 px-4 sm:px-5">
        <Link href="/" aria-label="Baseera home" className="shrink-0 rounded-md no-underline">
          <Logo />
        </Link>
        <nav aria-label="Primary" className="no-scrollbar -mr-4 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto pr-4 text-sm sm:justify-end">
          {NAV.map(([href, label]) => {
            const on = path?.startsWith(href);
            return (
              <Link key={href} href={href} aria-current={on ? "page" : undefined}
                className={`whitespace-nowrap rounded-full px-3 py-1.5 transition-colors ${on ? "bg-dune font-bold text-gulf" : "text-limestone/80 hover:bg-white/10 hover:text-limestone"}`}>
                {label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
