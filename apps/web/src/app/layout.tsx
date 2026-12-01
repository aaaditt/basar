import type { Metadata, Viewport } from "next";
import { Aref_Ruqaa, Atkinson_Hyperlegible, Fraunces } from "next/font/google";
import "./globals.css";
import ServiceWorker from "@/components/ServiceWorker";
import Intro from "@/components/Intro";
import SiteBar from "@/components/ui/SiteBar";

// Atkinson Hyperlegible was designed by the Braille Institute for low-vision readers.
const atkinson = Atkinson_Hyperlegible({ variable: "--font-atkinson", subsets: ["latin"], weight: ["400", "700"] });
// Fraunces: a warm display serif for headings and numerals only; body text stays Atkinson.
// Aref Ruqaa: Ruq'ah calligraphy for the بصيرة logotype drawn in the opening sequence.
const ruqaa = Aref_Ruqaa({ variable: "--font-ruqaa", subsets: ["arabic"], weight: ["700"] });
const fraunces = Fraunces({ variable: "--font-fraunces", subsets: ["latin"], weight: ["400", "600", "700"] });

export const metadata: Metadata = {
  title: "Baseera · see the way in",
  description: "Accessible navigation for blind, low-vision and wheelchair users in Dubai: step-free routes, a crowdsourced indoor map, and Meta glasses that read room numbers and warn of obstacles.",
  applicationName: "Baseera",
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
  appleWebApp: { capable: true, title: "Baseera", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { themeColor: "#0c2230", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${atkinson.variable} ${fraunces.variable} ${ruqaa.variable} h-full antialiased`} suppressHydrationWarning>
      {/* Returning in the same session: hide the splash before first paint (static script, no user data). */}
      <head><script dangerouslySetInnerHTML={{ __html: "try{if(sessionStorage.getItem('baseera:intro'))document.documentElement.classList.add('intro-seen')}catch(e){}" }} /></head>
      <body className="min-h-full"><Intro /><div className="intro-reveal"><SiteBar />{children}</div><ServiceWorker /></body>
    </html>
  );
}
