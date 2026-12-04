import React from "react";

export interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  variant?: "default" | "elevated" | "gold-bordered";
}

export function Card({
  children,
  variant = "default",
  className = "",
  ...props
}: CardProps) {
  const variantStyles = {
    default: "bg-white border border-[var(--glass-border)] shadow-[var(--glass-shadow)]",
    elevated: "bg-white border border-[var(--glass-border-strong)] shadow-[var(--glass-shadow-lg)]",
    "gold-bordered": "bg-white border border-[var(--border-gold)] shadow-[0_4px_20px_rgba(168,132,45,0.08)]",
  };

  return (
    <div
      className={`rounded-2xl p-6 transition-all duration-200 ${variantStyles[variant]} ${className}`}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardHeader({
  children,
  className = "",
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`mb-4 flex items-center justify-between ${className}`} {...props}>
      {children}
    </div>
  );
}

export function CardTitle({
  children,
  className = "",
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) {
  return (
    <h3 className={`text-lg font-semibold text-primary ${className}`} {...props}>
      {children}
    </h3>
  );
}
