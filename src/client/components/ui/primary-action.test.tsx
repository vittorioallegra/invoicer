import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PrimaryActionButton, PrimaryActionLink } from "./primary-action";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, className }: { children: unknown; to: string; className?: string }) => (
    <a href={to} className={className}>
      {children as never}
    </a>
  ),
}));

afterEach(cleanup);

describe("PrimaryAction", () => {
  it("is a floating icon button on phones whose label stays for screen readers", () => {
    const onClick = vi.fn();
    render(<PrimaryActionButton icon={<svg aria-hidden />} label="Finalize" onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Finalize" });
    expect(button.className).toContain("max-md:fixed");
    expect(button.className).toContain("max-md:rounded-full");
    expect(screen.getByText("Finalize").className).toContain("max-md:sr-only");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not fire while disabled, and the link keeps its destination", () => {
    const onClick = vi.fn();
    render(
      <>
        <PrimaryActionButton icon={null} label="Go" onClick={onClick} disabled />
        <PrimaryActionLink icon={null} label="New invoice" to="/invoices/new" />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    expect(onClick).not.toHaveBeenCalled();
    expect(screen.getByRole("link", { name: "New invoice" }).getAttribute("href")).toBe(
      "/invoices/new",
    );
  });
});
