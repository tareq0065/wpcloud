import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "WPCloud — Self-Hosted WordPress, Nginx & Mail Platform",
  description:
    "Self-hosted Ubuntu 24.04 platform for deploying and importing WordPress sites, automated Nginx and PHP-FPM configuration, Let's Encrypt SSL, and domain-locked email.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#FAFAFB] text-slate-900 antialiased selection:bg-indigo-100 selection:text-indigo-900">
        {children}
      </body>
    </html>
  );
}
