/** Screens that are never a place to go back to after signing in. */
const SKIPPED = /^\/(login|setup)?([/?#]|$)/;

/**
 * The in-app page to open after signing in, or undefined for the Home page. Only a path on this
 * site is accepted: the value comes from the URL.
 */
export function returnPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/")) return undefined;
  if (value.startsWith("//") || value.startsWith("/\\") || SKIPPED.test(value)) return undefined;
  return value;
}
