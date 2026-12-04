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

function serve(sdi: { sdiAddress: string; sdiAddressAssigned: boolean }) {
  mocks.api.mockImplementation(async (path: string) => {
    if (path === "/api/settings") {
      return { email: {}, pec: { servers, preset: servers, test: null, ...sdi } };
    }
    if (path === "/api/features") return { pec: { username: true, password: true } };
    return {};
  });
}

async function renderPage() {
  const i18n = await createI18n("en");
  const router = createAppRouter(createMemoryHistory({ initialEntries: ["/settings/pec"] }));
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

describe("PEC settings: SdI address", () => {
  it("shows the address assigned by the SdI, read-only", async () => {
    serve({ sdiAddress: "sdi57@pec.fatturapa.it", sdiAddressAssigned: true });
    await renderPage();
    expect((await screen.findByTestId("sdi-address")).textContent).toBe("sdi57@pec.fatturapa.it");
    expect(screen.getByText("assigned by the SdI")).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: /SdI address/i })).toBeNull();
  });

  it("says the first address is in use until the SdI names another", async () => {
    serve({ sdiAddress: "sdi01@pec.fatturapa.it", sdiAddressAssigned: false });
    await renderPage();
    expect((await screen.findByTestId("sdi-address")).textContent).toBe("sdi01@pec.fatturapa.it");
    expect(screen.getByText(/first address, used until the SdI names another/)).toBeTruthy();
  });
});
