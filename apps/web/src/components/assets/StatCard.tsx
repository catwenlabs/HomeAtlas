import type { LucideIcon } from "lucide-react";

import { cn } from "../../lib/utils";

interface StatCardProps {
  label: string;
  value: string;
  hint?: string;
  hintTone?: string;
  icon: LucideIcon;
  tone?: string;
}

export function StatCard({ label, value, hint, hintTone, icon: Icon, tone }: StatCardProps) {
  return (
    <div className="card rounded-2xl border border-base-content/10 bg-base-100 p-4 shadow-sm">
      <div className="flex items-center justify-between">
        <p className="text-xs font-medium text-base-content/60">{label}</p>
        {Icon ? (
          <span className={cn("flex h-8 w-8 items-center justify-center rounded-lg", tone)}>
            <Icon className="h-4 w-4" />
          </span>
        ) : null}
      </div>
      <p
        className="mt-2 truncate text-xl font-semibold tracking-tight text-base-content"
        title={value}
      >
        {value}
      </p>
      {hint ? <p className={cn("mt-1 text-xs", hintTone ?? "text-base-content/55")}>{hint}</p> : null}
    </div>
  );
}
