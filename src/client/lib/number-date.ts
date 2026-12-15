import type { TFunction } from "i18next";

/**
 * The "No. X dated DD/MM/YYYY" line under an invoice's name. `number` is already the
 * localised "No. X" text; with no number the date stands alone, with no date the number does.
 */
export function numberDateLine(
  t: TFunction,
  number: string | null | undefined,
  date: string | null | undefined,
): string | null {
  if (number && date) return `${number} ${t("invoice.numberDated", { date })}`;
  return number || date || null;
}
