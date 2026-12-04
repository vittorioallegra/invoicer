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

function serve() {
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "/api/settings") {
      return {
        email: {},
        pec: { servers, preset: servers, test: null, sdiAddress: "sdi01@pec.fatturapa.it" },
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
  it("puts the conservazione note under the title and the done button under the steps", async () => {
    serve();
    await renderPage();
    const mark = await screen.findByRole("button", { name: /mark/i });
    const note = screen.getByText("Invoicer does not do conservazione: the AdE service does.");
    const steps = screen.getByText("Register your PEC address").closest("ol") as HTMLElement;
    expect(note.compareDocumentPosition(steps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(steps.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The SdI address lives on the Exchange System page.
    expect(screen.queryByTestId("sdi-address")).toBeNull();
  });
});
