import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MonthlyPoint } from "../../shared/invoice-filters";
import { createI18n } from "../i18n";
import { CumulativeChart, MonthlyChart } from "./dashboard-charts";

// The chart is 600 units wide and its plot starts at 44: twelve months of 46 units each, so the
// middle of month m is at 44 + 46 * (m - 0.5).
const centerOf = (month: number) => 44 + 46 * (month - 0.5);

beforeEach(() => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    right: 600,
    bottom: 200,
    width: 600,
    height: 200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// 2026 so far: each of the first three months has 1,000.00; the previous year 2,000.00 every month.
const monthly: MonthlyPoint[] = Array.from({ length: 12 }, (_, index) => ({
  month: index + 1,
  currentCents: index < 3 ? 100_000 : 0,
  previousCents: 200_000,
}));

async function renderChart(kind: "monthly" | "cumulative") {
  const i18n = await createI18n("en");
  const Chart = kind === "monthly" ? MonthlyChart : CumulativeChart;
  render(
    <I18nextProvider i18n={i18n}>
      <Chart monthly={monthly} year="2026" currentMonth={3} locale="en" label="Chart" />
    </I18nextProvider>,
  );
  return screen.getByRole("slider", { name: "Chart" });
}

const readout = () => screen.getByTestId("month-readout").textContent ?? "";
const money = (amount: string) => new RegExp(`€\\s?${amount.replace(".", "\\.")}`);
const tap = (chart: HTMLElement, month: number, pointerType = "touch") =>
  fireEvent.pointerDown(chart, { clientX: centerOf(month), pointerType, buttons: 1 });
const HINT = "Select a month to see its values";

describe("interactive charts", () => {
  it("shows the values of the tapped month, and clears them on a second tap", async () => {
    const chart = await renderChart("monthly");
    expect(readout()).toBe(HINT);
    tap(chart, 3);
    expect(readout()).toContain("March");
    expect(readout()).toMatch(money("1,000.00"));
    expect(readout()).toMatch(money("2,000.00"));
    expect(chart.getAttribute("aria-valuenow")).toBe("3");
    tap(chart, 3);
    expect(readout()).toBe(HINT);
    expect(chart.getAttribute("aria-valuenow")).toBe("0");
  });

  it("puts each year on its own line, the month after the first, with the amounts right-aligned, and an arrow for the trend", async () => {
    const chart = await renderChart("monthly");
    tap(chart, 3);
    const lines = screen.getByTestId("month-readout").querySelectorAll("dt, dd");
    expect([...lines].map((node) => node.textContent?.replace(/\s/g, " "))).toEqual([
      "2026",
      "March",
      expect.stringMatching(/^€\s?1,000\.00$/),
      "2025",
      expect.stringMatching(/^€\s?2,000\.00$/),
    ]);
    for (const dd of screen.getByTestId("month-readout").querySelectorAll("dd"))
      expect(dd.className).toContain("text-right");
    // This year is below last year's: the arrow says so for screen readers too.
    expect(screen.getByText("Below 2025")).toBeTruthy();
    expect(screen.queryByText("Above 2025")).toBeNull();
    // A month with no value yet, or an equal one, shows no arrow.
    tap(chart, 6);
    expect(screen.queryByText(/Above|Below/)).toBeNull();
  });

  it("shows the upward arrow when this year is above the other", async () => {
    const i18n = await createI18n("en");
    const above: MonthlyPoint[] = monthly.map((point) => ({ ...point, currentCents: 300_000 }));
    render(
      <I18nextProvider i18n={i18n}>
        <MonthlyChart monthly={above} year="2026" currentMonth={3} locale="en" label="Chart" />
      </I18nextProvider>,
    );
    tap(screen.getByRole("slider", { name: "Chart" }), 2);
    expect(screen.getByText("Above 2025")).toBeTruthy();
  });

  it("shows a dash for a month of this year that has no value yet", async () => {
    const chart = await renderChart("monthly");
    tap(chart, 6);
    expect(readout()).toContain("June");
    expect(readout()).toContain("—");
    expect(readout()).toMatch(money("2,000.00"));
  });

  it("follows a finger dragged along the chart, without clearing the month it started on", async () => {
    const chart = await renderChart("monthly");
    tap(chart, 2);
    fireEvent.pointerMove(chart, { clientX: centerOf(2), buttons: 1, pointerType: "touch" });
    expect(readout()).toContain("February");
    fireEvent.pointerMove(chart, { clientX: centerOf(4), buttons: 1, pointerType: "touch" });
    expect(readout()).toContain("April");
  });

  it("previews the month under a mouse, then returns to the selected one", async () => {
    const chart = await renderChart("monthly");
    tap(chart, 1, "mouse");
    fireEvent.pointerMove(chart, { clientX: centerOf(2), buttons: 0, pointerType: "mouse" });
    expect(readout()).toContain("February");
    fireEvent.pointerLeave(chart);
    expect(readout()).toContain("January");
    // A finger that is not pressed does not preview.
    fireEvent.pointerMove(chart, { clientX: centerOf(4), buttons: 0, pointerType: "touch" });
    expect(readout()).toContain("January");
  });

  it("steps through the months with the arrow keys and clears with Escape", async () => {
    const chart = await renderChart("monthly");
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(readout()).toContain("January");
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(readout()).toContain("March");
    fireEvent.keyDown(chart, { key: "ArrowLeft" });
    expect(readout()).toContain("February");
    fireEvent.keyDown(chart, { key: "End" });
    expect(readout()).toContain("December");
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(readout()).toContain("December");
    fireEvent.keyDown(chart, { key: "Escape" });
    expect(readout()).toBe(HINT);
  });

  it("gives the running totals of a month in the cumulative chart", async () => {
    const chart = await renderChart("cumulative");
    tap(chart, 3);
    expect(readout()).toMatch(money("3,000.00"));
    expect(readout()).toMatch(money("6,000.00"));
    tap(chart, 12);
    expect(readout()).toContain("—");
    expect(readout()).toMatch(money("24,000.00"));
  });

  it("tells assistive technology the values of the selected month", async () => {
    const chart = await renderChart("monthly");
    expect(chart.getAttribute("aria-valuetext")).toBeNull();
    tap(chart, 3);
    expect(chart.getAttribute("aria-valuetext")).toMatch(
      /^2026 €\s?1,000\.00, 2025 €\s?2,000\.00$/,
    );
    expect(screen.getAllByRole("slider")).toHaveLength(1);
  });
});
