"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

const subscribe = (cb: () => void) => {
  window.addEventListener("online", cb); window.addEventListener("offline", cb);
  return () => { window.removeEventListener("online", cb); window.removeEventListener("offline", cb); };
};

/**
 * Registers /sw.js (production builds only, so dev hot-reload is unaffected) and shows a
 * live connectivity pill: offline is a normal state for this app, not an error.
 */
export default function ServiceWorker() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then((reg) => {
        // Assets this page loaded before the worker controlled it.
        const urls = performance.getEntriesByType("resource").map((r) => r.name).concat(location.pathname);
        reg.active?.postMessage({ type: "precache", urls });
        setReady(true);
        setTimeout(() => setReady(false), 5000); // announce once, then get out of the way
      }).catch(() => {});
    }
  }, []);

  if (online && !ready) return null;
  return (
    <div role="status" className={`pointer-events-none fixed bottom-3 left-3 z-50 rounded-full px-3 py-1 text-xs font-bold shadow-lg ${online ? "bg-slate-800/90 text-slate-300" : "bg-emerald-400 text-[#0b0f19]"}`}>
      {online ? "✓ Ready to work offline" : "● Offline: routing, planner and indoor guidance run on this device"}
    </div>
  );
}
