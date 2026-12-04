import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./ui/button";

/**
 * A file chooser with our own wording instead of the browser's: a button, and to its right what is
 * chosen: nothing yet, the file name for one file, the number of files for several. The native
 * input stays in the page (hidden, driven by the button) so the system picker and `accept` work.
 */
export function FilePicker({
  label,
  accept,
  multiple = false,
  files,
  onChange,
  disabled = false,
}: {
  label: string;
  accept: string;
  multiple?: boolean;
  files: File[];
  onChange: (files: File[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [first] = files;
  const summary =
    files.length === 0
      ? t("import.noneChosen")
      : files.length === 1 && first
        ? first.name
        : t("import.selected", { count: files.length });
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 p-0 text-sm font-medium">{label}</legend>
      <div className="flex items-center gap-4">
        <input
          ref={input}
          type="file"
          multiple={multiple}
          accept={accept}
          disabled={disabled}
          tabIndex={-1}
          aria-hidden="true"
          aria-label={label}
          className="hidden"
          onChange={(event) => onChange([...(event.target.files ?? [])])}
        />
        <Button
          type="button"
          variant="secondary"
          disabled={disabled}
          onClick={() => {
            // Choosing the same file again must still fire a change.
            if (input.current) input.current.value = "";
            input.current?.click();
          }}
        >
          {t("import.choose", { count: multiple ? 2 : 1 })}
        </Button>
        <span aria-live="polite" className="min-w-0 break-words text-sm text-muted-foreground">
          {summary}
        </span>
      </div>
    </fieldset>
  );
}
