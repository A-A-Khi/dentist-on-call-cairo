import React from "react";

export function GlassBackground() {
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
      <div className="absolute inset-0 bg-[var(--bg-main)]" />
      <div className="glass-orb glass-orb-gold absolute -top-40 start-1/2 h-[26rem] w-[26rem] -translate-x-1/2" />
      <div className="glass-orb glass-orb-gold-soft absolute -bottom-40 -start-20 h-80 w-80" />
    </div>
  );
}
