"use client";

import React, { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LanguageSwitcher } from "./LanguageSwitcher";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { BrandLogo } from "../brand/BrandLogo";
import { logoutUser } from "../../lib/auth";

export interface AppNavbarProps {
  locale: string;
  userName?: string;
  userRole?: "ADMIN" | "DOCTOR";
  brandName: string;
  brandTag: string;
  logoutText: string;
  adminLabel: string;
  doctorLabel: string;
}

export function AppNavbar({
  locale,
  userName = "Clinical Staff",
  userRole = "ADMIN",
  brandName,
  brandTag,
  logoutText,
  adminLabel,
  doctorLabel,
}: AppNavbarProps) {
  const router = useRouter();
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const roleLabel = userRole === "ADMIN" ? adminLabel : doctorLabel;

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      await logoutUser();
    } catch {
      // Continue redirect
    } finally {
      router.push(`/${locale}/login`);
    }
  };

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    router.push(`/${locale}/patients?q=${encodeURIComponent(searchQuery.trim())}`);
  };

  return (
    <header className="glass-nav sticky top-0 z-30 flex h-14 w-full items-center justify-between border-b px-3 sm:px-6 md:h-16">
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <Link
          href={`/${locale}/dashboard/${userRole === "ADMIN" ? "admin" : "doctor"}`}
          className="flex items-center gap-2 sm:gap-2.5 transition-opacity hover:opacity-90 min-w-0"
        >
          <BrandLogo variant="nav" priority />
          <div className="min-w-0 truncate">
            <span className="font-bold tracking-tight text-primary text-sm sm:text-base truncate block">
              {brandName}
            </span>
            <span className="hidden lg:inline-block text-[11px] text-secondary font-normal">
              {brandTag}
            </span>
          </div>
        </Link>
      </div>

      <div className="hidden md:flex flex-1 max-w-sm mx-6">
        <form onSubmit={handleSearch} className="w-full relative">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              locale === "ar" ? "بحث سريع عن مريض..." : "Quick patient search..."
            }
            className="glass-input w-full rounded-xl py-2 ps-9 pe-3 text-sm text-primary placeholder:text-muted"
          />
          <div className="pointer-events-none absolute inset-y-0 start-0 flex items-center ps-2.5 text-muted">
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
              />
            </svg>
          </div>
        </form>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
        <LanguageSwitcher currentLocale={locale} />

        <div className="hidden sm:flex items-center gap-2.5">
          <div className="text-end">
            <p className="text-xs font-semibold text-primary">{userName}</p>
            <div className="mt-0.5">
              <Badge variant={userRole === "ADMIN" ? "gold" : "neutral"} size="sm">
                {roleLabel}
              </Badge>
            </div>
          </div>
        </div>

        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={handleLogout}
          disabled={isLoggingOut}
          title={logoutText}
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden>
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2"
              d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1"
            />
          </svg>
          <span className="hidden sm:inline">{logoutText}</span>
        </Button>
      </div>
    </header>
  );
}
