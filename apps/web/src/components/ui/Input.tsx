import { useId, type InputHTMLAttributes } from 'react';
import { AlertCircle } from 'lucide-react';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
}

export function Input({
  label,
  error,
  hint,
  id,
  className = '',
  disabled,
  readOnly,
  ...props
}: InputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = `${inputId}-error`;
  const hintId = `${inputId}-hint`;

  const isLocked = Boolean(disabled || readOnly);

  return (
    <div className="flex flex-col gap-1.5">
      {label ? (
        <label htmlFor={inputId} className="text-[13px] font-medium text-ink">
          {label}
        </label>
      ) : null}

      <input
        id={inputId}
        disabled={disabled}
        readOnly={readOnly}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : hint ? hintId : undefined}
        className={[
          'h-[38px] w-full rounded-[6px] px-3 text-[14px] text-ink placeholder:text-ink-muted transition-colors duration-[140ms]',
          isLocked ? 'bg-stone text-ink-muted cursor-not-allowed' : 'bg-paper',
          error
            ? 'border border-status-error-fg focus:border-status-error-fg'
            : 'border border-border-subtle hover:border-ink-secondary focus:border-cherry focus:shadow-[0_0_0_3px_rgba(137,1,73,0.12)]',
          'focus:outline-none',
          className,
        ].join(' ')}
        {...props}
      />

      {error ? (
        <p
          id={errorId}
          role="alert"
          className="inline-flex items-center gap-1.5 text-[12px] font-medium text-status-error-fg"
        >
          <AlertCircle className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <span>{error}</span>
        </p>
      ) : hint ? (
        <p id={hintId} className="text-[12px] text-ink-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
