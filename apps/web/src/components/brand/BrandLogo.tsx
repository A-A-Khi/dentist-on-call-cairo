import React from "react";
import Image from "next/image";

type BrandLogoProps = {
  /** login = larger square; nav = compact square */
  variant?: "nav" | "login";
  className?: string;
  priority?: boolean;
};

/**
 * Official Dentist On Call mark.
 * Simple square frame + logo centered with object-contain.
 */
export function BrandLogo({ variant = "nav", className = "", priority = false }: BrandLogoProps) {
  const isLogin = variant === "login";

  return (
    <span
      className={
        isLogin
          ? `relative mx-auto block size-40 overflow-hidden rounded-2xl border border-[#caa95a]/30 bg-black shadow-lg shadow-black/25 sm:size-48 ${className}`
          : `relative inline-flex size-10 shrink-0 overflow-hidden rounded-xl border border-[#caa95a]/30 bg-black shadow-md shadow-black/20 sm:size-11 ${className}`
      }
    >
      <Image
        src={isLogin ? "/brand/logo.png" : "/brand/mark.png"}
        alt="Dentist On Call"
        fill
        priority={priority}
        className="object-contain p-1.5"
        sizes={isLogin ? "192px" : "44px"}
      />
    </span>
  );
}
