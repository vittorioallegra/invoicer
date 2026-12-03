import { Hono } from "hono";
import type { SessionVariables } from "../auth/session";
import type { Bindings } from "../env";
import { DAILY_JOB, lastFinishedRun, POLL_JOB } from "../jobs/job-runs";
import { handlers } from "../jobs/scheduled";

export const jobs = new Hono<{ Bindings: Bindings; Variables: SessionVariables }>();

/** The last mailbox poll and the last daily run, from `job_runs` (shown in Settings). */
jobs.get("/", async (c) => {
  const [poll, daily] = await Promise.all([
    lastFinishedRun(c.env.DB, POLL_JOB),
    lastFinishedRun(c.env.DB, DAILY_JOB),
  ]);
  return c.json({ poll, daily });
});

/** A poll that started this recently makes another one pointless (the mailbox is rate sensitive). */
const POLL_NOW_MIN_GAP_MS = 10_000;
/** A poll still running after this long is considered dead and no longer blocks a new one. */
const POLL_STALE_MS = 2 * 60 * 1000;

/**
 * Polls the mailbox now, outside the ten-minute cron: the app calls it right after a send, when
 * the provider's receipts are about to arrive. Skipped (`ran: false`) while another poll is fresh
 * or still running, so repeated calls never open more than one mailbox session at a time.
 */
jobs.post("/poll", async (c) => {
  const last = await c.env.DB.prepare(
    "SELECT started_at, status FROM job_runs WHERE job = ? ORDER BY started_at DESC LIMIT 1",
  )
    .bind(POLL_JOB)
    .first<{ started_at: number; status: string }>();
  const age = last ? Date.now() - last.started_at : Number.POSITIVE_INFINITY;
  if (age < POLL_NOW_MIN_GAP_MS || (last?.status === "running" && age < POLL_STALE_MS)) {
    return c.json({ ran: false });
  }
  for (const handler of handlers.poll) await handler(c.env);
  return c.json({ ran: true });
});
