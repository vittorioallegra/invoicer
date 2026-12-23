import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "../../i18n";
import { resetPointer, setPointer } from "../../lib/pointer-test-support";
import { parseTyped, step, typeDigit } from "./date-field";
import { DatePicker } from "./date-picker";
import { Field } from "./field";

afterEach(() => {
  cleanup();
  resetPointer();
});

function Controlled(props: {
  initial: string;
  readOnly: boolean;
  onChange: (value: string) => string;
}) {
  const [value, setValue] = useState(props.initial);
  return (
    <Field label="Date">
      {(c) => (
        <DatePicker
          {...c}
          value={value}
          readOnly={props.readOnly}
          onChange={(event) => setValue(props.onChange(event.target.value))}
        />
      )}
    </Field>
  );
}

async function mount(initial: string, readOnly = false) {
  const onChange = vi.fn((value: string) => value);
  render(
    <I18nextProvider i18n={await createI18n("it")}>
      <Controlled initial={initial} readOnly={readOnly} onChange={onChange} />
    </I18nextProvider>,
  );
  return { onChange, input: screen.getByLabelText("Date") as HTMLInputElement };
}

const press = (input: HTMLInputElement, text: string) => {
  for (const data of text) {
    fireEvent(
      input,
      new InputEvent("beforeinput", { inputType: "insertText", data, cancelable: true }),
    );
  }
};
const backspace = (input: HTMLInputElement) =>
  fireEvent(
    input,
    new InputEvent("beforeinput", { inputType: "deleteContentBackward", cancelable: true }),
  );
const selection = (input: HTMLInputElement) =>
  input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
const openCalendar = () => fireEvent.click(screen.getByRole("button", { name: "Apri calendario" }));

describe("date field rules", () => {
  it("fills a section as digits arrive and says when it is full", () => {
    expect(typeDigit("day", "", "4")).toEqual({ text: "04", buffer: "", done: true });
    expect(typeDigit("day", "", "3")).toEqual({ text: "03", buffer: "3", done: false });
    expect(typeDigit("day", "3", "1")).toEqual({ text: "31", buffer: "", done: true });
    expect(typeDigit("day", "3", "5")).toEqual({ text: "05", buffer: "", done: true });
    expect(typeDigit("month", "1", "2")).toEqual({ text: "12", buffer: "", done: true });
    expect(typeDigit("year", "202", "6")).toEqual({ text: "2026", buffer: "", done: true });
  });

  it("steps with the arrows, wrapping day and month", () => {
    const today = new Date(2026, 11, 23, 12);
    expect(step("month", "12", 1, today)).toBe("01");
    expect(step("day", "01", -1, today)).toBe("31");
    expect(step("year", "", 1, today)).toBe("2026");
  });

  it("parses a whole pasted date", () => {
    for (const text of ["05/03/2026", "5.3.26", "5-3-2026", "05032026", "2026-03-05"]) {
      expect(parseTyped(text)).toBe("2026-03-05");
    }
    expect(parseTyped("29/02/2025")).toBeNull();
    expect(parseTyped("")).toBe("");
  });
});

describe.each([
  ["mouse", false],
  ["touch", true],
])("DatePicker field (%s)", (_, coarse) => {
  it("is a numeric text field typed one section after the other", async () => {
    setPointer(coarse);
    const { onChange, input } = await mount("2026-03-05");
    expect(input.type).toBe("text");
    expect(input.inputMode).toBe("numeric");
    expect(input.value).toBe("05/03/2026");
    fireEvent.focus(input);
    expect(selection(input)).toBe("05");
    press(input, "07");
    expect(selection(input)).toBe("03");
    press(input, "4");
    expect(selection(input)).toBe("2026");
    press(input, "2025");
    expect(input.value).toBe("07/04/2025");
    expect(onChange).toHaveLastReturnedWith("2025-04-07");
  });

  it("empties a section with backspace and reads a two-digit year on leaving", async () => {
    setPointer(coarse);
    const { onChange, input } = await mount("2026-03-05");
    fireEvent.focus(input);
    fireEvent.keyDown(input, { key: "ArrowRight" });
    fireEvent.keyDown(input, { key: "ArrowRight" });
    backspace(input);
    expect(input.value).toBe("05/03/aaaa");
    expect(onChange).toHaveLastReturnedWith("");
    press(input, "24");
    fireEvent.blur(input);
    expect(input.value).toBe("05/03/2024");
    expect(onChange).toHaveLastReturnedWith("2024-03-05");
  });

  it("marks a date that does not exist", async () => {
    setPointer(coarse);
    const { onChange, input } = await mount("");
    expect(input.value).toBe("");
    fireEvent.focus(input);
    expect(input.value).toBe("gg/mm/aaaa");
    press(input, "31022025");
    fireEvent.blur(input);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not open or change when read only", async () => {
    setPointer(coarse);
    const { onChange, input } = await mount("2026-03-05", true);
    fireEvent.focus(input);
    press(input, "1");
    openCalendar();
    expect(screen.queryByRole("grid")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("DatePicker calendar", () => {
  it("picks year, month and day with a mouse and closes", async () => {
    setPointer(false);
    const { onChange } = await mount("2026-03-05");
    openCalendar();
    fireEvent.click(screen.getByRole("button", { name: /^marzo 2026, scegli/ }));
    fireEvent.click(screen.getByRole("button", { name: "2021" }));
    fireEvent.click(screen.getByRole("button", { name: "set" }));
    const grid = screen.getByRole("grid");
    expect(grid.querySelector("th")?.textContent?.toLowerCase()).toMatch(/^lun/);
    fireEvent.click(screen.getByRole("button", { name: /15 settembre 2021/ }));
    expect(onChange).toHaveLastReturnedWith("2021-09-15");
    expect(screen.queryByRole("grid")).toBeNull();
    expect(document.querySelectorAll("style").length).toBe(0);
  });

  it("takes the day on OK in the touch dialog, not on Cancel", async () => {
    setPointer(true);
    const { onChange, input } = await mount("2026-03-05");
    openCalendar();
    fireEvent.click(screen.getByRole("button", { name: /12 marzo 2026/ }));
    fireEvent.click(screen.getByRole("button", { name: "Annulla" }));
    expect(onChange).not.toHaveBeenCalled();
    openCalendar();
    fireEvent.click(screen.getByRole("button", { name: /12 marzo 2026/ }));
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(onChange).toHaveLastReturnedWith("2026-03-12");
    expect(input.value).toBe("12/03/2026");
  });

  it("does not open inside a disabled fieldset (a read-only form)", async () => {
    setPointer(false);
    render(
      <I18nextProvider i18n={await createI18n("it")}>
        <fieldset disabled>
          <DatePicker aria-label="Date" value="2026-03-05" onChange={vi.fn()} />
        </fieldset>
      </I18nextProvider>,
    );
    openCalendar();
    expect(screen.queryByRole("grid")).toBeNull();
  });
});
