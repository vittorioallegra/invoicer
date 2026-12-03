import { env } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, setupOwner, signIn, TestClient } from "../auth/test-helpers";
import { pollEnv, resetPolling, useMailbox } from "../pec/test-support";

const bindings = pollEnv;
let owner: TestClient;

beforeAll(async () => {
  await applyMigrations(env.DB);
  await setupOwner(new TestClient("10.9.0.1", bindings));
  owner = new TestClient("10.9.0.2", bindings);
  await signIn(owner);
});
beforeEach(async () => {
  await resetPolling(env.DB);
});

const pollRuns = async () =>
  (
    await env.DB.prepare("SELECT COUNT(*) AS n FROM job_runs WHERE job = 'poll'").first<{
      n: number;
    }>()
  )?.n ?? 0;

describe("POST /api/jobs/poll", () => {
  it("needs a session", async () => {
    const res = await new TestClient("10.9.0.3", bindings).json("/api/jobs/poll", { body: {} });
    expect(res.status).toBe(401);
  });

  it("polls the mailbox now, and skips a second call right after the first", async () => {
    useMailbox([]);
    const before = await pollRuns();
    const first = await owner.json<{ ran: boolean }>("/api/jobs/poll", { body: {} });
    expect(first.status).toBe(200);
    expect(first.body.ran).toBe(true);
    expect(await pollRuns()).toBe(before + 1);
    const again = await owner.json<{ ran: boolean }>("/api/jobs/poll", { body: {} });
    expect(again.body.ran).toBe(false);
    expect(await pollRuns()).toBe(before + 1);
  });
});
