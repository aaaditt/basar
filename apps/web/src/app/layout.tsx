import type { Metadata, Viewport } from "next";
import { Atkinson_Hyperlegible } from "next/font/google";
import "./globals.css";
import ServiceWorker from "@/components/ServiceWorker";

// Atkinson Hyperlegible was designed by the Braille Institute for low-vision readers.
const atkinson = Atkinson_Hyperlegible({ variable: "--font-atkinson", subsets: ["latin"], weight: ["400", "700"] });

export const metadata: Metadata = {
  title: "Pathwise — least-resistance navigation",
  description: "Accessible routing, crowdsourced indoor memory and offline day planning for blind, low-vision and wheelchair users.",
  applicationName: "Pathwise",
  icons: { icon: "/icon.svg", apple: "/icon-192.png" },
  appleWebApp: { capable: true, title: "Pathwise", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { themeColor: "#0b0f19", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${atkinson.variable} h-full antialiased`}>
      <body className="min-h-full">{children}<ServiceWorker /></body>
    </html>
  );
}
