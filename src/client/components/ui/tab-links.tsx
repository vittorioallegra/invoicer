import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

/** Classes of one tab link; `current` marks the shown one. */
export const tabLinkClass = (current: boolean) =>
  cn(
    "-mb-px flex min-h-11 flex-1 items-center justify-center border-b-2 px-6 text-sm font-medium transition-colors sm:flex-none",
    current
      ? "border-primary text-foreground"
      : "border-transparent text-muted-foreground hover:text-foreground",
  );

/** A row of tabs that are links, so the URL follows the shown section. */
export function TabLinks({ label, children }: { label: string; children: ReactNode }) {
  return (
    <nav aria-label={label} className="flex border-b border-border">
      {children}
    </nav>
  );
}
