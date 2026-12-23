import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DayPicker } from "react-day-picker";
import { enIE } from "react-day-picker/locale/en-IE";
import { it } from "react-day-picker/locale/it";
import { useTranslation } from "react-i18next";
import type { UiLocale } from "../../../shared/format";
import { cn } from "../../lib/utils";

/** Oldest year the year grid offers (older dates can still be typed). */
const FIRST_YEAR = 2000;

const calendarClasses = {
  root: "text-foreground",
  month_caption: "sr-only",
  month_grid: "mx-auto border-collapse",
  weekday: "size-10 text-center text-xs font-normal capitalize text-muted-foreground",
  day: "p-0 text-center text-sm",
  day_button:
    "flex size-10 items-center justify-center rounded-full hover:bg-muted [&:disabled]:pointer-events-none",
  selected: "[&>button]:bg-primary [&>button]:text-primary-foreground [&>button:hover]:bg-primary",
  today: "[&>button]:border [&>button]:border-primary",
  outside: "opacity-50",
  disabled: "opacity-40",
};

const arrow =
  "flex size-10 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground";
const cell = "h-10 rounded-full text-sm capitalize hover:bg-muted";
const chosen = "bg-primary text-primary-foreground hover:bg-primary";

export interface DateCalendarProps {
  selected: Date | undefined;
  today: Date;
  onSelect: (date: Date) => void;
}

/**
 * The calendar of the date picker: a "month year" button switches to the year grid, then the month
 * grid, then back to the days; the arrows step one month.
 */
export function DateCalendar({ selected, today, onSelect }: DateCalendarProps) {
  const { t, i18n } = useTranslation();
  const locale: UiLocale = i18n.language.startsWith("it") ? "it" : "en";
  const [view, setView] = useState<"day" | "month" | "year">("day");
  const [month, setMonth] = useState(() => selected ?? today);
  const year = month.getFullYear();
  const format = (date: Date, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === "it" ? "it-IT" : "en-IE", options).format(date);
  const first = Math.min(FIRST_YEAR, selected?.getFullYear() ?? FIRST_YEAR);
  const last = Math.max(today.getFullYear() + 10, selected?.getFullYear() ?? 0);
  const chosenYear = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (view === "year") chosenYear.current?.scrollIntoView?.({ block: "center" });
  }, [view]);
  return (
    <div className="flex w-[17.5rem] flex-col gap-1">
      <div className="flex items-center justify-between">
        <button
          type="button"
          className="flex h-10 items-center gap-1 rounded-control px-2 text-sm font-medium capitalize hover:bg-muted"
          aria-label={`${format(month, { month: "long", year: "numeric" })}, ${t("common.chooseMonthYear")}`}
          aria-expanded={view !== "day"}
          onClick={() => setView(view === "day" ? "year" : "day")}
        >
          <span aria-live="polite">{format(month, { month: "long", year: "numeric" })}</span>
          <ChevronDown aria-hidden className={cn("size-4", view !== "day" && "rotate-180")} />
        </button>
        {view === "day" ? (
          <div className="flex">
            <button
              type="button"
              className={arrow}
              aria-label={t("common.previousMonth")}
              onClick={() => setMonth(new Date(year, month.getMonth() - 1, 1, 12))}
            >
              <ChevronLeft aria-hidden className="size-4" />
            </button>
            <button
              type="button"
              className={arrow}
              aria-label={t("common.nextMonth")}
              onClick={() => setMonth(new Date(year, month.getMonth() + 1, 1, 12))}
            >
              <ChevronRight aria-hidden className="size-4" />
            </button>
          </div>
        ) : null}
      </div>
      {/* The height of six weeks, so switching views never resizes the popover. */}
      <div className="h-[17.5rem] overflow-y-auto">
        {view === "year" ? (
          <div className="grid grid-cols-4 gap-1">
            {Array.from({ length: last - first + 1 }, (_, i) => first + i).map((y) => (
              <button
                key={y}
                ref={y === year ? chosenYear : undefined}
                type="button"
                aria-pressed={y === year}
                className={cn(cell, y === year && chosen)}
                onClick={() => {
                  setMonth(new Date(y, month.getMonth(), 1, 12));
                  setView("month");
                }}
              >
                {y}
              </button>
            ))}
          </div>
        ) : view === "month" ? (
          <div className="grid grid-cols-3 gap-2 pt-2">
            {Array.from({ length: 12 }, (_, m) => (
              <button
                // biome-ignore lint/suspicious/noArrayIndexKey: the twelve months never move
                key={m}
                type="button"
                aria-pressed={m === month.getMonth()}
                className={cn(cell, m === month.getMonth() && chosen)}
                onClick={() => {
                  setMonth(new Date(year, m, 1, 12));
                  setView("day");
                }}
              >
                {format(new Date(year, m, 1, 12), { month: "short" })}
              </button>
            ))}
          </div>
        ) : (
          <DayPicker
            mode="single"
            hideNavigation
            {...(selected ? { selected } : {})}
            month={month}
            onMonthChange={setMonth}
            today={today}
            locale={locale === "it" ? it : enIE}
            weekStartsOn={1}
            classNames={calendarClasses}
            onSelect={(date: Date | undefined) => {
              if (date) onSelect(date);
            }}
          />
        )}
      </div>
    </div>
  );
}
