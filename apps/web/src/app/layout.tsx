import type { Metadata, Viewport } from "next";
import { Atkinson_Hyperlegible, Fraunces } from "next/font/google";
import "./globals.css";
import ServiceWorker from "@/components/ServiceWorker";

// Atkinson Hyperlegible was designed by the Braille Institute for low-vision readers.
const atkinson = Atkinson_Hyperlegible({ variable: "--font-atkinson", subsets: ["latin"], weight: ["400", "700"] });
// Fraunces: a warm display serif for headings and numerals only; body text stays Atkinson.
const fraunces = Fraunces({ variable: "--font-fraunces", subsets: ["latin"], weight: ["400", "600", "700"] });

export const metadata: Metadata = {
  title: "Baseera · least-resistance navigation",
  description: "Accessible routing, crowdsourced indoor memory and offline day planning for blind, low-vision and wheelchair users.",
  applicationName: "Baseera",
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
  appleWebApp: { capable: true, title: "Baseera", statusBarStyle: "default" },
};

export const viewport: Viewport = { themeColor: "#f3eee4", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${atkinson.variable} ${fraunces.variable} h-full antialiased`}>
      <body className="min-h-full">{children}<ServiceWorker /></body>
    </html>
  );
}
