import React from "react";
import Link from "next/link";

export type ButtonVariant = "primary" | "secondary" | "outline" | "danger" | "danger-soft" | "ghost" | "accent";
export type ButtonSize = "xs" | "sm" | "md" | "lg";

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  isLoading?: boolean;
}

const baseStyles =
  "relative inline-flex items-center justify-center font-medium rounded-xl transition-all duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-main)] disabled:opacity-50 disabled:cursor-not-allowed active:scale-[0.98]";

const sizeStyles: Record<ButtonSize, string> = {
  xs: "h-8 text-xs px-2.5 gap-1 rounded-lg leading-none",
  sm: "h-9 text-sm px-3.5 gap-1.5 leading-none",
  md: "h-10 text-sm px-4 gap-2 leading-none",
  lg: "h-12 text-base px-6 gap-2.5 leading-none",
};

const variantStyles: Record<ButtonVariant, string> = {
  primary:
    "bg-[#0a0a0a] text-white font-semibold hover:bg-[#1a1a1a] focus-visible:ring-[#caa95a]",
  secondary:
    "bg-white border border-[var(--glass-border-strong)] text-primary hover:bg-[#fafafa] focus-visible:ring-[#caa95a]",
  outline:
    "bg-white border border-[var(--border-gold)] text-[var(--gold-light)] hover:bg-[#caa95a]/10 focus-visible:ring-[#caa95a]",
  accent:
    "border border-[#caa95a]/40 bg-[#caa95a]/12 text-[var(--gold-light)] font-semibold hover:bg-[#caa95a]/18 focus-visible:ring-[#caa95a]",
  danger: "bg-[#9f1239] hover:bg-[#881337] text-white focus-visible:ring-[#9f1239]",
  "danger-soft":
    "border border-[#9f1239]/25 bg-[#9f1239]/08 text-[#9f1239] font-semibold hover:bg-[#9f1239]/12 focus-visible:ring-[#9f1239]",
  ghost: "bg-transparent hover:bg-black/[0.04] text-secondary hover:text-primary focus-visible:ring-neutral-300",
};

/** Shared class builder for Button and ButtonLink. */
export function buttonClassName({
  variant = "primary",
  size = "md",
  className = "",
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
}): string {
  return `${baseStyles} ${sizeStyles[size]} ${variantStyles[variant]} ${className}`.trim();
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      children,
      variant = "primary",
      size = "md",
      isLoading = false,
      disabled,
      className = "",
      ...props
    },
    ref
  ) => {
    return (
      <button
        ref={ref}
        disabled={disabled || isLoading}
        className={buttonClassName({ variant, size, className })}
        {...props}
      >
        {isLoading && (
          <svg
            className="animate-spin -ms-0.5 h-3.5 w-3.5 text-current shrink-0"
            xmlns="http://www.w3.org/2000/svg"
            fill="none"
            viewBox="0 0 24 24"
            aria-hidden
          >
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
            />
          </svg>
        )}
        {children}
      </button>
    );
  }
);

Button.displayName = "Button";

export interface ButtonLinkProps extends Omit<React.ComponentProps<typeof Link>, "className"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
}

/** Next.js Link styled as a Button — same variants/sizes. */
export function ButtonLink({
  children,
  variant = "primary",
  size = "md",
  className = "",
  ...props
}: ButtonLinkProps) {
  return (
    <Link className={buttonClassName({ variant, size, className })} {...props}>
      {children}
    </Link>
  );
}
