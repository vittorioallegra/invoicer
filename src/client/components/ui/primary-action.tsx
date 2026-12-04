import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Button, buttonVariants } from "./button";

/**
 * Phones: a round floating button, icon only, bottom right above the tab bar; the label is kept
 * for screen readers. From `md` it is a regular button with icon and label (see `Page`'s
 * `primary`). One element, so a page never has two buttons with the same name.
 */
const floating =
  "max-md:fixed max-md:right-4 max-md:bottom-[calc(4.5rem+env(safe-area-inset-bottom))] max-md:z-20 max-md:size-14 max-md:rounded-full max-md:p-0 max-md:shadow-lg max-md:[&_svg]:size-6";

interface Props {
  icon: ReactNode;
  /** The accessible name; shown as text from `md` only. */
  label: string;
  className?: string;
}

export function PrimaryActionLink({ icon, label, to, className }: Props & { to: string }) {
  return (
    <Link to={to} className={cn(buttonVariants(), floating, className)}>
      {icon}
      <span className="max-md:sr-only">{label}</span>
    </Link>
  );
}

export function PrimaryActionButton({
  icon,
  label,
  className,
  ...props
}: Props & { onClick: () => void; disabled?: boolean; title?: string }) {
  return (
    <Button className={cn(floating, className)} {...props}>
      {icon}
      <span className="max-md:sr-only">{label}</span>
    </Button>
  );
}
