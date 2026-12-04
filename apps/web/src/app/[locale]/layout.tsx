import React from "react";
import type { Metadata } from "next";
import { Cairo, DM_Sans } from "next/font/google";
import { getDirection, locales } from "../../i18n/config";
import { LocaleDirSync } from "../../components/layout/LocaleDirSync";
import "../globals.css";

const dmSans = DM_Sans({
  subsets: ["latin"],
  variable: "--font-dm-sans",
  display: "swap",
});

const cairo = Cairo({
  subsets: ["arabic", "latin"],
  variable: "--font-cairo",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Dentist on Call — Clinical Operations Platform",
  description: "Secure bilingual internal management PWA for dental care operations in Cairo.",
};

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const dir = getDirection(locale);
  const fontStack =
    locale === "ar"
      ? `${cairo.variable} ${dmSans.variable}`
      : `${dmSans.variable} ${cairo.variable}`;

  return (
    <html lang={locale} dir={dir} className={fontStack}>
      <body
        className="min-h-screen antialiased text-primary selection:bg-[#caa95a] selection:text-[#0a0a0a]"
        style={
          {
            "--font-sans":
              locale === "ar"
                ? "var(--font-cairo), var(--font-dm-sans), sans-serif"
                : "var(--font-dm-sans), var(--font-cairo), sans-serif",
          } as React.CSSProperties
        }
      >
        <LocaleDirSync locale={locale} dir={dir} />
        {children}
      </body>
    </html>
  );
}
