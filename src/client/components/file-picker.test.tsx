import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it } from "vitest";
import { createI18n } from "../i18n";
import { FilePicker } from "./file-picker";

afterEach(cleanup);

function Harness({ multiple }: { multiple: boolean }) {
  const [files, setFiles] = useState<File[]>([]);
  return (
    <FilePicker label="Files" accept=".xml" multiple={multiple} files={files} onChange={setFiles} />
  );
}

async function renderPicker(multiple: boolean) {
  const i18n = await createI18n("en");
  const view = render(
    <I18nextProvider i18n={i18n}>
      <Harness multiple={multiple} />
    </I18nextProvider>,
  );
  return view.container.querySelector("input[type=file]") as HTMLInputElement;
}

const choose = (input: HTMLInputElement, names: string[]) =>
  fireEvent.change(input, {
    target: { files: names.map((name) => new File(["x"], name, { type: "text/xml" })) },
  });

describe("file picker", () => {
  it("says no file is chosen, shows the name of a single file and the count of several", async () => {
    const input = await renderPicker(true);
    expect(screen.getByRole("button", { name: "Choose files" })).toBeTruthy();
    expect(screen.getByText("No file selected")).toBeTruthy();
    choose(input, ["a.xml"]);
    expect(screen.getByText("a.xml")).toBeTruthy();
    expect(screen.queryByText(/files selected/)).toBeNull();
    choose(input, ["a.xml", "b.xml", "c.xml"]);
    expect(screen.getByText("3 files selected")).toBeTruthy();
    expect(screen.queryByText("a.xml")).toBeNull();
  });

  it("names the button for one file when only one can be chosen", async () => {
    await renderPicker(false);
    expect(screen.getByRole("button", { name: "Choose file" })).toBeTruthy();
  });
});
