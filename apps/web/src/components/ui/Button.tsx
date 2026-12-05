import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  children: ReactNode;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-cherry text-white hover:bg-cherry-hover active:bg-cherry-active border border-transparent',
  secondary: 'bg-paper text-ink border border-ink hover:bg-stone active:bg-stone/80',
  ghost:
    'bg-transparent text-ink-secondary border border-transparent hover:bg-stone hover:text-ink',
  destructive:
    'bg-status-error-fg text-white border border-transparent hover:opacity-90 active:opacity-80',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-[13px] rounded-[6px]',
  md: 'h-9 px-3.5 text-[14px] rounded-[6px]',
  lg: 'h-10 px-4 text-[14px] rounded-[6px]',
};

export function Button({
  variant = 'primary',
  size = 'md',
  className = '',
  disabled = false,
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled}
      className={[
        'inline-flex items-center justify-center gap-2 font-medium transition-colors duration-[140ms] select-none cursor-pointer',
        'disabled:opacity-45 disabled:cursor-not-allowed disabled:pointer-events-none',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      ].join(' ')}
      {...props}
    >
      {children}
    </button>
  );
}
