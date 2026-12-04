import React from "react";

export interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  helperText?: string;
  endAdornment?: React.ReactNode;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, helperText, endAdornment, id, className = "", ...props }, ref) => {
    const inputId = id || (label ? label.toLowerCase().replace(/\s+/g, "-") : undefined);

    return (
      <div className="w-full space-y-1.5">
        {label && (
          <label htmlFor={inputId} className="block text-xs font-medium text-secondary">
            {label}
          </label>
        )}
        <div className="relative">
          <input
            id={inputId}
            ref={ref}
            className={`glass-input w-full rounded-xl px-3.5 py-2.5 text-sm transition-all duration-150 focus:outline-none disabled:opacity-50 ${
              endAdornment ? "pe-11" : ""
            } ${
              error ? "border-[#9f1239]/80 focus:border-[#9f1239] focus:shadow-[0_0_0_3px_rgba(159,18,57,0.12)]" : ""
            } ${className}`}
            {...props}
          />
          {endAdornment ? (
            <div className="absolute inset-y-0 end-0 flex items-center pe-2.5">{endAdornment}</div>
          ) : null}
        </div>
        {error && <p className="text-xs text-[#9f1239]">{error}</p>}
        {helperText && !error && <p className="text-xs text-muted">{helperText}</p>}
      </div>
    );
  }
);

Input.displayName = "Input";
