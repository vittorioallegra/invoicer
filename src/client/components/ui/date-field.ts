/** The typing rules of the date field: three sections (day, month, year) edited one at a time. */

export interface Sections {
  day: string;
  month: string;
  year: string;
}

export type SectionName = keyof Sections;

export const SECTIONS: readonly SectionName[] = ["day", "month", "year"];

export const EMPTY_SECTIONS: Sections = { day: "", month: "", year: "" };

const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const TYPED = /^(\d{1,2})[/.\- ](\d{1,2})[/.\- ](\d{2}|\d{4})$/;
const DIGITS = /^(\d{2})(\d{2})(\d{4})$/;
const LIMIT: Record<SectionName, number> = { day: 31, month: 12, year: 9999 };

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** Calendar date at local noon, so the day never shifts with the time zone or DST. */
export function toDate(value: string): Date | undefined {
  const m = ISO.exec(value);
  if (!m) return undefined;
  const date = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function toIso(date: Date): string {
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** `value` when it is an existing date from the year 1000 on, else "". */
function existing(value: string): string {
  const date = toDate(value);
  return date && date.getFullYear() >= 1000 && toIso(date) === value ? value : "";
}

export function toSections(value: string): Sections {
  const m = ISO.exec(value);
  return m ? { year: m[1] ?? "", month: m[2] ?? "", day: m[3] ?? "" } : EMPTY_SECTIONS;
}

/** The `YYYY-MM-DD` the sections spell, or "" while they are not a whole existing date. */
export function sectionsValue({ day, month, year }: Sections): string {
  return existing(`${year}-${month}-${day}`);
}

/**
 * `YYYY-MM-DD` from a whole pasted date (day/month/year, the separators `/ . -` or a space,
 * `ddmmyyyy`, or ISO), "" for empty text, null when it is not an existing date.
 */
export function parseTyped(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === "") return "";
  const iso = ISO.exec(trimmed);
  const typed = iso ? null : (TYPED.exec(trimmed) ?? DIGITS.exec(trimmed));
  const [y, m, d] = iso ? [iso[1], iso[2], iso[3]] : [typed?.[3], typed?.[2], typed?.[1]];
  if (!y || !m || !d) return null;
  const year = y.length === 2 ? `20${y}` : y;
  return existing(`${year}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`) || null;
}

/**
 * One digit typed into a section. `buffer` is what was already typed there; the result tells the
 * section's new text and buffer, and whether it is full (the cursor moves on).
 */
export function typeDigit(
  name: SectionName,
  buffer: string,
  digit: string,
): { text: string; buffer: string; done: boolean } {
  let typed = buffer + digit;
  if (name !== "year" && Number(typed) > LIMIT[name]) typed = digit;
  const width = name === "year" ? 4 : 2;
  // "00" is neither a day nor a month.
  if (name !== "year" && typed === "00")
    return { text: "00".slice(0, 1), buffer: "0", done: false };
  const done = typed.length === width || (name !== "year" && Number(typed) * 10 > LIMIT[name]);
  return {
    text: typed === "0" ? "" : typed.padStart(width, "0"),
    buffer: done ? "" : typed,
    done,
  };
}

/** Arrow up/down on a section: day and month wrap around; an empty section starts from today. */
export function step(name: SectionName, text: string, by: 1 | -1, today: Date): string {
  if (name === "year") {
    return text === "" ? String(today.getFullYear()) : pad(Math.max(1, Number(text) + by), 4);
  }
  if (text === "") return pad(name === "day" ? today.getDate() : today.getMonth() + 1);
  return pad(((Number(text) - 1 + by + LIMIT[name]) % LIMIT[name]) + 1);
}

/** A year left at one or two digits means 20xx. */
export function expandYear(sections: Sections): Sections {
  const year = Number(sections.year);
  return sections.year !== "" && year > 0 && year < 100
    ? { ...sections, year: String(2000 + year) }
    : sections;
}
