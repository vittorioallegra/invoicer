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

function serve(sdiAddress: string, messages: unknown[] = []) {
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "/api/settings") {
      return {
        email: {},
        pec: { servers, preset: servers, test: null, sdiAddress },
        adeGuideDone: false,
      };
    }
    if (path === "/api/mailbox/unmatched") return { messages };
    return {};
  });
}

async function renderPage() {
  const i18n = await createI18n("en");
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/settings/sdi"] }));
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

describe("Exchange System page", () => {
  it("shows the address the SdI named first and the messages without an invoice below it", async () => {
    serve("sdi57@pec.fatturapa.it", [
      { id: "m1", type: "NS", fileName: "IT01234567890_00001_NS_001.xml", receivedAt: 1 },
    ]);
    await renderPage();
    const address = await screen.findByTestId("sdi-address");
    expect(address.textContent).toBe("sdi57@pec.fatturapa.it");
    const messages = await screen.findByText("SdI messages without an invoice");
    expect(
      address.compareDocumentPosition(messages) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText(/IT01234567890_00001_NS_001\.xml/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: "Exchange System (SdI)" })).toBeTruthy();
    expect(screen.queryByText(/read-only|assigned by/i)).toBeNull();
  });

  it("shows the first address until the SdI names another", async () => {
    serve("sdi01@pec.fatturapa.it");
    await renderPage();
    expect((await screen.findByTestId("sdi-address")).textContent).toBe("sdi01@pec.fatturapa.it");
    expect(await screen.findByText("No unmatched messages.")).toBeTruthy();
  });
});
