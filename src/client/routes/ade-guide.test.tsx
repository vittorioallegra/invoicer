import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "../i18n";
import { createAppRouter } from "../router";

const mocks = vi.hoisted(() => ({ api: vi.fn() }));

vi.mock("../lib/auth-client", () => ({
  authClient: {
    useSession: () => ({
      data: { user: { id: "1", twoFactorEnabled: true } },
      isPending: false,
      error: null,
      refetch: vi.fn(),
    }),
  },
}));
vi.mock("../lib/api", () => ({ api: mocks.api }));

const servers = {
  imapHost: "imaps.example.it",
  imapPort: 993,
  smtpHost: "smtps.example.it",
  smtpPort: 465,
};

function serve(sdiAddress: string) {
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "/api/settings") {
      return {
        email: {},
        pec: { servers, preset: servers, test: null, sdiAddress },
        adeGuideDone: false,
      };
    }
    return {};
  });
}

async function renderPage() {
  const i18n = await createI18n("en");
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/settings/ade-guide"] }));
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <RouterProvider router={router} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
}

beforeEach(() => mocks.api.mockReset());
afterEach(cleanup);

describe("AdE guide", () => {
  it("puts the conservazione note under the title, the done button under the steps and the SdI address last", async () => {
    serve("sdi57@pec.fatturapa.it");
    await renderPage();
    const address = await screen.findByTestId("sdi-address");
    expect(address.textContent).toBe("sdi57@pec.fatturapa.it");
    const note = screen.getByText("Invoicer does not do conservazione: the AdE service does.");
    const steps = screen.getByText("Register your PEC address").closest("ol") as HTMLElement;
    const mark = screen.getByRole("button", { name: /mark/i });
    // Document order: title, note, steps, the done button that confirms them, SdI address.
    expect(note.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steps.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mark.compareDocumentPosition(address) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/read-only|assigned by/i)).toBeNull();
  });

  it("shows the first address until the SdI names another", async () => {
    serve("sdi01@pec.fatturapa.it");
    await renderPage();
    expect((await screen.findByTestId("sdi-address")).textContent).toBe("sdi01@pec.fatturapa.it");
  });
});
