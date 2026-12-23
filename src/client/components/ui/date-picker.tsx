import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import { CalendarDays } from "lucide-react";
import {
  type ChangeEvent,
  type InputHTMLAttributes,
  type Ref,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { romeDateTime } from "../../../shared/cron";
import { formatDate, type UiLocale } from "../../../shared/format";
import { useNativeControls } from "../../lib/use-native-controls";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { DateCalendar } from "./date-calendar";
import {
  EMPTY_SECTIONS,
  expandYear,
  parseTyped,
  SECTIONS,
  type SectionName,
  type Sections,
  sectionsValue,
  step,
  toDate,
  toIso,
  toSections,
  typeDigit,
} from "./date-field";

export interface DatePickerProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "onChange"> {
  ref?: Ref<HTMLInputElement>;
  /** `YYYY-MM-DD` on the Europe/Rome calendar, or empty. */
  value: string;
  /** Called with an event-like `{ target: { value } }`, as `Input` does; the value is `YYYY-MM-DD` or empty. */
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
}

const box =
  "min-h-11 w-full min-w-0 rounded-control border border-border bg-surface px-3 py-2 tabular-nums text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger";

/**
 * Date field that behaves like MUI's date picker. The field is typed one section at a time
 * (day/month/year, numeric keyboard on phones); the calendar button opens a popover with a mouse
 * and a dialog with Cancel / OK on a touch screen. The value is always a `YYYY-MM-DD` string.
 */
export function DatePicker({
  className,
  ref,
  value,
  onChange,
  onBlur,
  onFocus,
  onKeyDown,
  onClick,
  disabled,
  readOnly,
  name,
  ...props
}: DatePickerProps) {
  const { t, i18n } = useTranslation();
  const locale: UiLocale = i18n.language.startsWith("it") ? "it" : "en";
  const touch = useNativeControls();
  const [open, setOpen] = useState(false);
  // In the touch dialog the day is only taken on OK.
  const [pending, setPending] = useState("");
  const [sections, setSections] = useState<Sections>(() => toSections(value));
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const buffer = useRef("");
  const pointer = useRef(false);
  const emitted = useRef(value);
  const latest = useRef(sections);
  latest.current = sections;
  useImperativeHandle(ref, () => input.current as HTMLInputElement);

  // Changed from outside (form reset, another record): show the new date.
  useLayoutEffect(() => {
    if (value === emitted.current) return;
    emitted.current = value;
    buffer.current = "";
    setSections(toSections(value));
    setInvalid(false);
  }, [value]);

  const emit = (next: string) => {
    if (next === emitted.current) return;
    emitted.current = next;
    const target = { value: next, name: name ?? "" };
    onChange?.({ target, currentTarget: target } as unknown as ChangeEvent<HTMLInputElement>);
  };
  const apply = (next: Sections) => {
    latest.current = next;
    setSections(next);
    setInvalid(false);
    emit(sectionsValue(next));
  };
  const take = (iso: string) => {
    buffer.current = "";
    apply(toSections(iso));
  };
  const move = (to: number) => {
    buffer.current = "";
    setActive(Math.max(0, Math.min(SECTIONS.length - 1, to)));
  };
  const section = () => SECTIONS[active] as SectionName;

  /** Digits, separators, deletion and whole dates, as the keyboard or a paste sends them. */
  const insert = (text: string) => {
    if (/^\d$/.test(text)) {
      const typed = typeDigit(section(), buffer.current, text);
      apply({ ...latest.current, [section()]: typed.text });
      if (typed.done) move(active + 1);
      buffer.current = typed.buffer;
    } else if (/^[/.\- ]$/.test(text)) {
      if (latest.current[section()] !== "") move(active + 1);
    } else {
      const parsed = parseTyped(text);
      if (parsed !== null) take(parsed);
    }
  };
  const erase = () => {
    // The whole field selected: empty it.
    const all = input.current?.selectionStart === 0 && input.current.selectionEnd === shown.length;
    buffer.current = "";
    if (all) {
      apply(EMPTY_SECTIONS);
      return move(0);
    }
    if (latest.current[section()] === "") return move(active - 1);
    apply({ ...latest.current, [section()]: "" });
  };

  // The browser's own editing is replaced by the section rules. A native listener: React's
  // `onBeforeInput` carries no `inputType`.
  const handler = useRef<(event: InputEvent) => void>(() => {});
  handler.current = (event) => {
    if (disabled || readOnly) return;
    event.preventDefault();
    if (event.inputType.startsWith("delete")) erase();
    else insert(event.data ?? event.dataTransfer?.getData("text") ?? "");
  };
  useEffect(() => {
    const node = input.current;
    const listen = (event: Event) => handler.current(event as InputEvent);
    node?.addEventListener("beforeinput", listen);
    return () => node?.removeEventListener("beforeinput", listen);
  }, []);

  const marks = t("common.datePlaceholder").split("/");
  const parts = SECTIONS.map((key, i) => sections[key] || (marks[i] as string));
  const empty = SECTIONS.every((key) => sections[key] === "");
  const shown = empty && !focused ? "" : parts.join("/");

  // Keeps the current section highlighted while the field has the focus.
  useLayoutEffect(() => {
    const node = input.current;
    if (!node || !focused || pointer.current || readOnly) return;
    const start = parts.slice(0, active).reduce((n, part) => n + part.length + 1, 0);
    node.setSelectionRange(start, start + (parts[active] as string).length);
  });

  const today = toDate(romeDateTime(new Date()).date) ?? new Date();
  const picked = sectionsValue(sections);
  const calendarProps = {
    disabled: disabled || readOnly,
    "aria-label": t("common.openCalendar"),
    className:
      "absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-control text-muted-foreground hover:text-foreground disabled:cursor-default disabled:opacity-50",
  };
  const onOpenChange = (next: boolean) => {
    // Also closed when disabled by a <fieldset> (a read-only form), which the prop does not see.
    if (next && trigger.current?.matches(":disabled")) return;
    if (next) setPending(picked);
    setOpen(next);
  };

  const field = (
    <input
      {...props}
      ref={input}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      placeholder={marks.join("/")}
      disabled={disabled}
      readOnly={readOnly}
      aria-invalid={invalid || props["aria-invalid"]}
      value={shown}
      // Only reached when the value is set without `beforeinput` (autofill).
      onChange={(event) => {
        const parsed = parseTyped(event.target.value);
        if (parsed !== null) take(parsed);
      }}
      onPointerDown={() => {
        pointer.current = true;
      }}
      onClick={(event) => {
        pointer.current = false;
        const caret = event.currentTarget.selectionStart ?? 0;
        let end = -1;
        const at = parts.findIndex((part) => {
          end += part.length + 1;
          return caret <= end;
        });
        setFocused(true);
        move(Math.max(at, 0));
        onClick?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        if (!pointer.current) move(0);
        onFocus?.(event);
      }}
      onBlur={(event) => {
        pointer.current = false;
        buffer.current = "";
        setFocused(false);
        const next = expandYear(latest.current);
        apply(next);
        setInvalid(SECTIONS.some((key) => next[key] !== "") && sectionsValue(next) === "");
        onBlur?.(event);
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (disabled || readOnly) return;
        if (event.key === "ArrowLeft") move(active - 1);
        else if (event.key === "ArrowRight") move(active + 1);
        else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          buffer.current = "";
          const by = event.key === "ArrowUp" ? 1 : -1;
          apply({
            ...latest.current,
            [section()]: step(section(), latest.current[section()], by, today),
          });
        } else {
          // Submitting with Enter first accepts a two-digit year.
          if (event.key === "Enter") apply(expandYear(latest.current));
          return;
        }
        event.preventDefault();
      }}
      className={cn(box, "pr-11", className)}
    />
  );
  const hidden = name !== undefined ? <input type="hidden" name={name} value={value} /> : null;
  const icon = <CalendarDays aria-hidden className="size-4" />;

  if (!touch) {
    return (
      <Popover.Root open={open && !disabled && !readOnly} onOpenChange={onOpenChange}>
        <Popover.Anchor className="relative w-full min-w-0">
          {field}
          <Popover.Trigger ref={trigger} type="button" {...calendarProps}>
            {icon}
          </Popover.Trigger>
        </Popover.Anchor>
        {hidden}
        <Popover.Portal>
          <Popover.Content
            align="end"
            sideOffset={4}
            collisionPadding={8}
            className="z-[60] rounded-card border border-border bg-surface p-3 text-foreground shadow-lg"
          >
            <DateCalendar
              selected={toDate(picked)}
              today={today}
              onSelect={(date) => {
                take(toIso(date));
                setOpen(false);
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    );
  }
  return (
    <Dialog.Root open={open && !disabled && !readOnly} onOpenChange={onOpenChange}>
      <div className="relative w-full min-w-0">
        {field}
        <Dialog.Trigger ref={trigger} type="button" {...calendarProps}>
          {icon}
        </Dialog.Trigger>
      </div>
      {hidden}
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/40" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-[60] flex max-h-[calc(100dvh-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-3 overflow-y-auto rounded-card border border-border bg-surface p-4 text-foreground shadow-lg"
        >
          <Dialog.Title className="text-xs font-medium uppercase text-muted-foreground">
            {t("common.selectDate")}
          </Dialog.Title>
          <p className="text-2xl font-medium">{pending ? formatDate(pending, locale) : "–"}</p>
          <DateCalendar
            selected={toDate(pending)}
            today={today}
            onSelect={(date) => setPending(toIso(date))}
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={pending === ""}
              onClick={() => {
                take(pending);
                setOpen(false);
              }}
            >
              {t("common.ok")}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
