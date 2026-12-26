import type { Metadata } from "next";
import WebVitalsReporter from "@/components/WebVitalsReporter";
import "./globals.css";

export const metadata: Metadata = {
  icons: { icon: "/branding/orbitguard-mark.svg" },
  title: "OrbitGuard | Soroban Smart Account Firewall for x402 & MPP AI Agents",
  description:
    "Cryptographic on-chain spend limits, merchant allowlists, and bounded discovery for autonomous AI agents paying x402 and MPP endpoints on Stellar.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="antialiased selection:bg-brand-accent selection:text-on-brand-accent">
        <WebVitalsReporter />
        {children}
      </body>
    </html>
  );
}
