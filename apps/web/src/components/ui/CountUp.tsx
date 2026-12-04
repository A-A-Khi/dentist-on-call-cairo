"use client";

import React, { useEffect, useRef, useState } from "react";

export interface CountUpProps {
  value: number;
  locale?: string;
  durationMs?: number;
  prefix?: string;
  suffix?: React.ReactNode;
  className?: string;
  /** Format with grouping separators. Default true. */
  format?: boolean;
}

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

function formatNumber(value: number, locale: string) {
  return new Intl.NumberFormat(locale === "ar" ? "ar-EG" : "en-EG", {
    maximumFractionDigits: 0,
  }).format(Math.round(value));
}

export function CountUp({
  value,
  locale = "en",
  durationMs = 1100,
  prefix = "",
  suffix,
  className = "",
  format = true,
}: CountUpProps) {
  const target = Number.isFinite(value) ? value : 0;
  const [display, setDisplay] = useState(0);
  const [started, setStarted] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const reducedMotion = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    reducedMotion.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }, []);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;

    if (reducedMotion.current) {
      setDisplay(target);
      setStarted(true);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setStarted(true);
          observer.disconnect();
        }
      },
      { threshold: 0.35 }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [target]);

  useEffect(() => {
    if (!started) return;
    if (reducedMotion.current) {
      setDisplay(target);
      return;
    }

    let frame = 0;
    const from = 0;
    const start = performance.now();

    const tick = (now: number) => {
      const elapsed = now - start;
      const progress = Math.min(1, elapsed / durationMs);
      const eased = easeOutCubic(progress);
      setDisplay(from + (target - from) * eased);
      if (progress < 1) {
        frame = requestAnimationFrame(tick);
      }
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [started, target, durationMs]);

  const shown = format ? formatNumber(display, locale) : String(Math.round(display));

  return (
    <span ref={ref} className={className}>
      {prefix}
      {shown}
      {suffix}
    </span>
  );
}
