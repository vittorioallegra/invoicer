import { expect, test } from "@playwright/test";

test("the API answers, a first-run visitor is sent to setup and the login screen shows", async ({
  page,
  request,
}) => {
  const health = await request.get("/api/health");
  expect(health.ok()).toBe(true);
  expect(health.headers()["content-type"]).toContain("application/json");
  expect((await request.get("/api/features")).status()).toBe(401);

  // The database is empty on a first run: there is no owner to sign in as yet.
  await page.goto("/");
  await expect(page).toHaveURL(/\/setup$/);
  await page.goto("/login");
  await expect(page.getByRole("heading", { level: 1, name: "Sign in" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in with passkey" })).toBeVisible();
});

test("the setup screen asks for the setup token on a fresh install", async ({ page }) => {
  await page.goto("/setup");
  await expect(page.getByLabel("Setup token")).toBeVisible();
  await expect(page.getByRole("button", { name: "Create owner account" })).toBeVisible();
});

test("a page opens through the service worker when its cached shell is gone", async ({ page }) => {
  await page.goto("/login");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  // The browser may drop the cache, and an update deletes the old one while the old worker still
  // answers: the worker then asks the network, and must not get a redirect (Safari and Chrome
  // refuse to open a page with one).
  await page.evaluate(async () => {
    for (const key of await caches.keys()) await caches.delete(key);
  });
  const response = await page.goto("/received");
  expect(response?.fromServiceWorker()).toBe(true);
  expect(response?.status()).toBe(200);
});
