/** Page title block (brand and navigation live in the global SiteBar). */
export default function AppHeader({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <header className="border-b border-rule pb-4">
      <div className="flex items-start justify-between gap-3">
        <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-ink">{title}</h1>
        {children}
      </div>
    </header>
  );
}
