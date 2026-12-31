import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";

import { cn } from "../lib/utils";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";

const buttonStyles: Record<ButtonVariant, string> = {
  primary: "btn-primary shadow-sm",
  secondary: "btn-neutral",
  ghost: "btn-ghost text-base-content/75 hover:bg-base-200 hover:text-base-content",
  danger: "btn-error btn-soft border border-error/25",
  outline: "btn-outline border-base-content/20 bg-base-100 text-base-content hover:border-primary hover:bg-base-200 hover:text-primary",
};

export function Button({
  variant = "primary",
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  return (
    <button
      className={cn(
        "btn min-h-[42px] rounded-xl px-4 text-sm font-medium normal-case transition active:scale-[0.98] sm:min-h-0",
        buttonStyles[variant],
        className,
      )}
      {...props}
    />
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "input h-11 w-full rounded-xl border-base-content/15 bg-base-100 px-3.5 text-base text-base-content placeholder:text-base-content/40 focus:border-primary focus:outline-none sm:text-sm",
        className,
      )}
      {...props}
    />
  );
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        "select h-11 w-full rounded-xl border-base-content/15 bg-base-100 px-3.5 text-base text-base-content focus:border-primary focus:outline-none sm:text-sm",
        className,
      )}
      {...props}
    >
      {children}
    </select>
  );
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "textarea min-h-24 w-full rounded-xl border-base-content/15 bg-base-100 px-3.5 py-3 text-base text-base-content placeholder:text-base-content/40 focus:border-primary focus:outline-none sm:text-sm",
        className,
      )}
      {...props}
    />
  );
}

export function Label({ className, ...props }: HTMLAttributes<HTMLLabelElement>) {
  return (
    <label
      className={cn("mb-1.5 block text-xs font-semibold tracking-wide text-base-content/60", className)}
      {...props}
    />
  );
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div>
      <Label>{label}</Label>
      {children}
      {hint ? <p className="mt-1.5 text-xs text-base-content/50">{hint}</p> : null}
    </div>
  );
}

export function Card({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "card min-w-0 overflow-hidden rounded-2xl border border-base-content/10 bg-base-100/95 shadow-card backdrop-blur",
        className,
      )}
      {...props}
    />
  );
}

export function CardHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-base-content/10 px-4 py-3.5 sm:px-5 sm:py-4">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-base-content">{title}</h2>
        {description ? <p className="mt-0.5 text-xs text-base-content/55">{description}</p> : null}
      </div>
      {action}
    </div>
  );
}

type BadgeTone = "green" | "red" | "amber" | "slate" | "blue";

const badgeStyles: Record<BadgeTone, string> = {
  green: "badge-success badge-soft border-success/25",
  red: "badge-error badge-soft border-error/25",
  amber: "badge-warning badge-soft border-warning/25",
  slate: "badge-ghost border-base-content/15 text-base-content/70",
  blue: "badge-info badge-soft border-info/25",
};

export function Badge({
  tone = "slate",
  children,
  className,
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "badge h-auto rounded-full border px-2.5 py-0.5 text-xs font-medium",
        badgeStyles[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:mb-6 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
      <div>
        {eyebrow ? (
          <p className="mb-1 hidden text-xs font-semibold uppercase tracking-[0.2em] text-primary sm:block">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="text-xl font-semibold tracking-tight text-base-content sm:text-2xl">
          {title}
        </h1>
        {description ? (
          <p className="mt-1 text-xs text-base-content/60 sm:text-sm">{description}</p>
        ) : null}
      </div>
      {action ? <div className="flex flex-wrap items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function EmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 h-10 w-10 rounded-2xl bg-primary/15" />
      <p className="text-sm font-medium text-base-content">{title}</p>
      {description ? (
        <p className="mt-1 max-w-sm text-xs text-base-content/55">{description}</p>
      ) : null}
    </div>
  );
}

export function Spinner({ label = "加载中…" }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-14 text-sm text-base-content/60">
      <span className="loading loading-spinner loading-sm text-primary" />
      {label}
    </div>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div role="alert" className="alert alert-error alert-soft rounded-xl text-sm">
      <span>{message}</span>
    </div>
  );
}

export function SuccessBanner({ message }: { message: string }) {
  return (
    <div role="alert" className="alert alert-success alert-soft rounded-xl text-sm">
      <span>{message}</span>
    </div>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-neutral/50 p-0 backdrop-blur-sm sm:items-center sm:p-6"
      onClick={onClose}
    >
      <div
        className="pb-safe max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-base-content/10 bg-base-100 px-5 pt-3 pb-5 shadow-2xl sm:rounded-3xl sm:p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-base-content/20 sm:hidden" />
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-base font-semibold text-base-content">{title}</h2>
          <Button variant="ghost" className="btn-sm h-9 px-3" onClick={onClose}>
            关闭
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}
