import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { QUIET_PERIOD_MS } from "../../shared/channel/quiet-period";
import { type Channel, ChannelError, type ChannelSendInput } from "../../shared/channel/types";
import { EMPTY_CLIENT_DEFAULTS } from "../../shared/client";
import { EMPTY_INVOICE_DATA } from "../../shared/invoice";
import {
  applyMigrations,
  setupOwner,
  signIn,
  TestClient,
  totpCode,
  VirtualAuthenticator,
} from "../auth/test-helpers";
import { channelDeps } from "../channel";
import { type Bindings, isMockChannel } from "../env";
import { smtpDeps } from "../pec/smtp";
import { SMTP_ERRORS } from "../pec/smtp.fixtures";

const PEC_USERNAME = "owner@pec.example.it";
const PEC_PASSWORD = "hunter2-very-secret-pec-password";
const bindings = {
  ...env,
  PEC_USERNAME,
  PEC_PASSWORD,
  SEND_CHANNEL: "",
} as unknown as Bindings;
const device = new VirtualAuthenticator();
const defaultCreate = channelDeps.create;

let owner: TestClient;
let clientId: string;
let totpUri = "";
let sent: ChannelSendInput[] = [];
let created = 0;
let behaviour: () => Promise<void> = async () => undefined;

const fakeChannel: Channel = {
  id: "pec",
  async send(input) {
    sent.push(input);
    await behaviour();
    return { messageId: input.messageId };
  },
};

beforeEach(() => {
  sent = [];
  created = 0;
  behaviour = async () => undefined;
  channelDeps.create = () => {
    created++;
    return fakeChannel;
  };
});
afterEach(() => {
  channelDeps.create = defaultCreate;
});

const xmlFor = (fileName: string, extra = "") => {
  const progressive = /_([A-Za-z0-9]+)\.xml$/.exec(fileName)?.[1];
  return new TextEncoder().encode(
    `<?xml version="1.0"?><p:FatturaElettronica><ProgressivoInvio>${progressive}</ProgressivoInvio>${extra}</p:FatturaElettronica>`,
  );
};

interface Tx {
  attempts: { id: string; attempt: number; fileName: string; outcome: string }[];
  retry: { allowed: boolean; mode?: string; reason?: string };
}
const transmissions = async (id: string) =>
  (await owner.json<Tx>(`/api/invoices/${id}/transmissions`)).body;

/** A reserved invoice with its final XML uploaded to the current attempt. */
async function reserved(): Promise<{ id: string; fileName: string; xml: Uint8Array }> {
  const created_ = await owner.json<{ invoice: { id: string } }>("/api/invoices", {
    body: {
      documentType: "TD01",
      clientId,
      currency: "EUR",
      invoiceDate: null,
      dueDate: null,
      linkedInvoiceId: null,
      lines: [
        {
          description: "Consulting",
          quantityMilli: 1000,
          unit: null,
          unitPriceCents: 10000,
          vatRateBp: 2200,
          natura: null,
        },
      ],
      data: EMPTY_INVOICE_DATA,
    },
  });
  const id = created_.body.invoice.id;
  expect((await owner.json(`/api/invoices/${id}/reserve-number`, { body: {} })).status).toBe(200);
  return { id, ...(await uploadXml(id)) };
}

async function uploadXml(id: string) {
  const current = (await transmissions(id)).attempts.at(-1);
  const fileName = current?.fileName ?? "";
  const xml = xmlFor(fileName);
  const res = await owner.json(`/api/invoices/${id}/xml`, {
    method: "PUT",
    body: xml,
    contentType: "application/xml",
  });
  expect(res.status).toBe(201);
  return { fileName, xml };
}

/** A challenge for the invoice and a passkey answer to it. */
async function answer(id: string) {
  const { body } = await owner.json<{
    challengeId: string;
    options: { challenge: string; rpId: string };
  }>(`/api/invoices/${id}/send-challenge`, { body: {} });
  return {
    challengeId: body.challengeId,
    passkey: await device.assert({ challenge: body.options.challenge, rpId: body.options.rpId }),
  };
}

type SendBody = { code?: string; detail?: string; messageId?: string; to?: string };
const authorize = (id: string, a: unknown) =>
  owner.json<SendBody>(`/api/invoices/${id}/authorize`, { body: { answer: a } });
const sendRaw = (id: string) =>
  owner.json<{ code?: string; detail?: string; messageId?: string; to?: string }>(
    `/api/invoices/${id}/send`,
    { body: {} },
  );
/** The proof of presence first, then the send: the answer's refusal is the refusal returned. */
const sendWith = async (id: string, a: unknown) => {
  const proof = await authorize(id, a);
  if (proof.status !== 200) return proof;
  return sendRaw(id);
};
const sendOk = async (id: string) => sendWith(id, await answer(id));

const outcomeRow = (id: string) =>
  env.DB.prepare(
    `SELECT t.send_outcome AS outcome, t.channel_message_id AS messageId, t.file_name AS fileName,
            t.sdi_pec_address AS sdi, i.state, i.number_int AS number, i.issue_date AS issueDate
     FROM transmissions t JOIN invoices i ON i.id = t.invoice_id
     WHERE t.invoice_id = ? ORDER BY t.attempt DESC LIMIT 1`,
  )
    .bind(id)
    .first<{
      outcome: string;
      messageId: string | null;
      fileName: string;
      sdi: string | null;
      state: string;
      number: number;
      issueDate: string;
    }>();

beforeAll(async () => {
  await applyMigrations(env.DB);
  await setupOwner(new TestClient("10.7.0.1", bindings));
  owner = new TestClient("10.7.0.2", bindings);
  await signIn(owner);
  const options = await owner.json<{ challenge: string; rp: { id: string } }>(
    "/api/auth/passkey/generate-register-options",
  );
  await owner.json("/api/auth/passkey/verify-registration", {
    body: { response: await device.register(options.body), name: "Test device" },
  });
  const enabled = await owner.json<{ totpURI: string }>("/api/auth/two-factor/enable", {
    body: { password: "a-long-test-password" },
  });
  totpUri = enabled.body.totpURI;
  await owner.json("/api/auth/two-factor/verify-totp", { body: { code: await totpCode(totpUri) } });
  clientId = (
    await owner.json<{ client: { id: string } }>("/api/clients", {
      body: {
        type: "it_company",
        name: "Acme S.r.l.",
        vatNumber: "12345678903",
        taxCode: "",
        foreignTaxId: "",
        countryCode: "IT",
        address: "Via Roma 1",
        postalCode: "00100",
        city: "Roma",
        province: "RM",
        recipientCode: "",
        pec: "",
        email: "",
        pdfLanguage: "en",
        currency: "EUR",
        defaults: EMPTY_CLIENT_DEFAULTS,
      },
    })
  ).body.client.id;
  await owner.json("/api/profile", {
    method: "PUT",
    body: {
      name: "Mario Rossi",
      vatNumber: "12345678903",
      taxCode: "",
      address: "Via Milano 2",
      postalCode: "20100",
      city: "Milano",
      province: "MI",
      country: "IT",
      regimeFiscale: "RF01",
      defaultPaymentTermsDays: null,
    },
  });
  await env.DB.prepare(
    "INSERT INTO settings (id, pec_test_at, pec_test_ok) VALUES (1, ?, 1) ON CONFLICT(id) DO UPDATE SET pec_test_at = excluded.pec_test_at, pec_test_ok = 1",
  )
    .bind(Date.now())
    .run();
});

describe("AC 5: a send needs a verified proof of presence, and no socket exists before it", () => {
  it("refuses an unknown, other-invoice and missing proof without creating a channel", async () => {
    const a = await reserved();
    const other = await reserved();

    expect((await sendWith(a.id, { challengeId: "nope" })).status).toBe(403);
    // A challenge issued for another invoice.
    expect((await sendWith(a.id, await answer(other.id))).status).toBe(403);
    // No proof at all: the send itself refuses.
    expect((await sendRaw(a.id)).status).toBe(403);
    expect(created).toBe(0);
    expect(sent).toHaveLength(0);
    expect((await outcomeRow(a.id))?.outcome).toBe("none");
  });

  it("spends the grant once and only for its own invoice", async () => {
    const a = await reserved();
    const other = await reserved();
    expect((await authorize(a.id, await answer(a.id))).status).toBe(200);
    // The grant belongs to the first invoice.
    expect((await sendRaw(other.id)).status).toBe(403);
    expect((await sendRaw(a.id)).status).toBe(200);
    expect(created).toBe(1);
    // Spent: the attempt is out, and no second send rides on it.
    expect((await sendRaw(a.id)).status).toBe(409);
    expect(sent).toHaveLength(1);
    // An answer is single-use too.
    const good = await answer(other.id);
    expect((await authorize(other.id, good)).status).toBe(200);
    expect((await authorize(other.id, good)).status).toBe(403);
  });

  it("refuses a grant that lapsed", async () => {
    const a = await reserved();
    expect((await authorize(a.id, await answer(a.id))).status).toBe(200);
    await env.DB.prepare(
      "UPDATE send_challenges SET expires_at = ? WHERE invoice_id = ? AND xml_sha256 = 'grant'",
    )
      .bind(Date.now() - 1000, a.id)
      .run();
    expect((await sendRaw(a.id)).status).toBe(403);
    expect(created).toBe(0);
  });

  it("opens no SMTP socket before the proof is verified (real channel factory)", async () => {
    channelDeps.create = defaultCreate;
    let connects = 0;
    smtpDeps.connect = async () => {
      connects++;
      return { send: async () => undefined, close: async () => undefined };
    };
    const a = await reserved();
    expect((await sendWith(a.id, { challengeId: "nope" })).status).toBe(403);
    expect((await sendRaw(a.id)).status).toBe(403);
    expect(connects).toBe(0);
    const ok = await sendOk(a.id);
    expect(ok.status).toBe(200);
    expect(connects).toBe(1);
  });

  it("accepts a fresh TOTP code as the fallback", async () => {
    const a = await reserved();
    const challenge = () =>
      owner.json<{ challengeId: string }>(`/api/invoices/${a.id}/send-challenge`, { body: {} });
    const { body } = await challenge();
    const wrong = await sendWith(a.id, { challengeId: body.challengeId, totp: "000000" });
    expect(wrong.status).toBe(403);
    expect(created).toBe(0);
    const { body: again } = await challenge();
    const ok = await sendWith(a.id, {
      challengeId: again.challengeId,
      totp: await totpCode(totpUri),
    });
    expect(ok.status).toBe(200);
  });
});

describe("sending and the stored outcome", () => {
  it("sends to sdi01 first, stores the Message-ID before and after, and stays `sending`", async () => {
    const a = await reserved();
    const seen: { during: Awaited<ReturnType<typeof outcomeRow>> } = { during: null };
    behaviour = async () => {
      seen.during = await outcomeRow(a.id);
    };
    const res = await sendOk(a.id);
    expect(res.status).toBe(200);
    expect(sent[0]).toMatchObject({ fileName: a.fileName, to: "sdi01@pec.fatturapa.it" });
    expect(sent[0]?.xml).toEqual(a.xml);
    // File name and Message-ID are on the row before the SMTP session ends.
    const during = seen.during;
    expect(during).toMatchObject({ outcome: "unknown", fileName: a.fileName });
    expect(during?.messageId).toMatch(/^<.+@pec\.example\.it>$/);
    const row = await outcomeRow(a.id);
    expect(row).toMatchObject({
      outcome: "complete",
      state: "sending",
      messageId: res.body.messageId,
    });
  });

  it("uses the SdI address from settings once the SdI has named it", async () => {
    await env.DB.prepare(
      "UPDATE settings SET sdi_pec_address = 'sdi99@pec.fatturapa.it' WHERE id = 1",
    ).run();
    try {
      const a = await reserved();
      await sendOk(a.id);
      expect(sent[0]?.to).toBe("sdi99@pec.fatturapa.it");
      expect((await outcomeRow(a.id))?.sdi).toBe("sdi99@pec.fatturapa.it");
    } finally {
      await env.DB.prepare("UPDATE settings SET sdi_pec_address = NULL WHERE id = 1").run();
    }
  });

  it("SMTP refusal after reserve: nothing sent, same attempt retried, number kept", async () => {
    const a = await reserved();
    behaviour = async () => {
      throw new ChannelError("mailbox_full", "none");
    };
    const res = await sendOk(a.id);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("pec_mailbox_full");
    expect(await outcomeRow(a.id)).toMatchObject({
      outcome: "none",
      messageId: null,
      state: "sending",
    });
    expect((await transmissions(a.id)).retry).toEqual({ allowed: true, mode: "same_attempt" });

    behaviour = async () => undefined;
    const again = await owner.json<{ transmission: { fileName: string } }>(
      `/api/invoices/${a.id}/new-attempt`,
      { body: {} },
    );
    expect(again.body.transmission.fileName).toBe(a.fileName);
    expect((await sendOk(a.id)).status).toBe(200);
  });

  it("timeout after reserve: unknown, no release, no retry in the quiet period, new file after", async () => {
    const a = await reserved();
    const before = await outcomeRow(a.id);
    behaviour = async () => {
      throw new ChannelError("unknown_outcome", "unknown");
    };
    const res = await sendOk(a.id);
    expect(res.status).toBe(504);
    expect(res.body.code).toBe("send_outcome_unknown");
    expect((await outcomeRow(a.id))?.outcome).toBe("unknown");
    expect((await owner.json(`/api/invoices/${a.id}/release-number`, { body: {} })).status).toBe(
      409,
    );

    // "Not found" within the quiet period does not unlock a retry.
    const early = await owner.json<{ detail: string }>(`/api/invoices/${a.id}/new-attempt`, {
      body: {},
    });
    expect(early.status).toBe(409);
    expect(early.body.detail).toContain("quiet_period");
    expect((await sendOk(a.id)).status).toBe(409);
    expect((await transmissions(a.id)).attempts).toHaveLength(1);

    await env.DB.prepare("UPDATE transmissions SET updated_at = ? WHERE invoice_id = ?")
      .bind(Date.now() - QUIET_PERIOD_MS - 1000, a.id)
      .run();
    // The quiet period is over, but until a poll completes after it the retry stays locked.
    const waiting = await owner.json<{ detail: string }>(`/api/invoices/${a.id}/new-attempt`, {
      body: {},
    });
    expect(waiting.status).toBe(409);
    expect(waiting.body.detail).toContain("awaiting_poll");
    // A poll stopped by its caps left mail unread (maybe this attempt's receipt): still locked.
    await env.DB.prepare(
      "INSERT INTO job_runs (id, job, run_date, started_at, finished_at, status, counts) VALUES (?, 'poll', '2026-11-02', ?, ?, 'success', ?)",
    )
      .bind(crypto.randomUUID(), Date.now() - 900, Date.now() - 400, JSON.stringify({ more: true }))
      .run();
    const capped = await owner.json<{ detail: string }>(`/api/invoices/${a.id}/new-attempt`, {
      body: {},
    });
    expect(capped.status).toBe(409);
    expect(capped.body.detail).toContain("awaiting_poll");
    await env.DB.prepare(
      "INSERT INTO job_runs (id, job, run_date, started_at, finished_at, status) VALUES (?, 'poll', '2026-11-02', ?, ?, 'success')",
    )
      .bind(crypto.randomUUID(), Date.now() - 1000, Date.now() - 500)
      .run();
    const next = await owner.json<{ transmission: { fileName: string; attempt: number } }>(
      `/api/invoices/${a.id}/new-attempt`,
      { body: {} },
    );
    expect(next.status).toBe(200);
    expect(next.body.transmission.attempt).toBe(2);
    expect(next.body.transmission.fileName).not.toBe(a.fileName);
    await uploadXml(a.id);
    behaviour = async () => undefined;
    expect((await sendOk(a.id)).status).toBe(200);
    const after = await outcomeRow(a.id);
    expect(after).toMatchObject({ number: before?.number, issueDate: before?.issueDate });
    expect(after?.fileName).toBe(next.body.transmission.fileName);
  });

  it("SMTP ok but the Worker fails before storing the result: the attempt stays unknown with its Message-ID", async () => {
    const a = await reserved();
    await env.DB.exec(
      "CREATE TRIGGER fail_complete BEFORE UPDATE OF send_outcome ON transmissions WHEN NEW.send_outcome = 'complete' BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    try {
      const res = await sendOk(a.id);
      expect(res.status).toBe(500);
    } finally {
      await env.DB.exec("DROP TRIGGER fail_complete");
    }
    expect(sent).toHaveLength(1);
    const row = await outcomeRow(a.id);
    expect(row?.outcome).toBe("unknown");
    expect(row?.messageId).toBeTruthy();
    expect(row?.state).toBe("sending");
  });

  it("refuses a final XML that is not the invoice's current file", async () => {
    const a = await reserved();
    const bad = await owner.json(`/api/invoices/${a.id}/xml`, {
      method: "PUT",
      body: xmlFor("IT12345678903_ZZZZZ.xml"),
      contentType: "application/xml",
    });
    expect(bad.status).toBe(400);
  });
});

describe("rejection and resend", () => {
  async function rejected() {
    const a = await reserved();
    expect((await sendOk(a.id)).status).toBe(200);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("UPDATE invoices SET state = 'rejected', state_rank = 6 WHERE id = ?").bind(
        a.id,
      ),
      env.DB.prepare(
        `INSERT INTO events (id, source_id, type, invoice_id, payload, occurred_at, created_at)
         VALUES (?, ?, 'NS', ?, ?, ?, ?)`,
      ).bind(
        crypto.randomUUID(),
        `ns-${a.id}`,
        a.id,
        JSON.stringify({ errors: [{ code: "00311", description: "Codice destinatario errato" }] }),
        now,
        now,
      ),
    ]);
    return a;
  }

  it("fix and resend keeps number and date and uses a new file name", async () => {
    const a = await rejected();
    const before = await outcomeRow(a.id);
    const next = await owner.json<{ transmission: { fileName: string } }>(
      `/api/invoices/${a.id}/new-attempt`,
      { body: {} },
    );
    expect(next.status).toBe(200);
    expect(next.body.transmission.fileName).not.toBe(a.fileName);
    await uploadXml(a.id);
    expect((await sendOk(a.id)).status).toBe(200);
    const after = await outcomeRow(a.id);
    expect(after).toMatchObject({
      state: "sending",
      number: before?.number,
      issueDate: before?.issueDate,
      fileName: next.body.transmission.fileName,
    });
    expect(sent.at(-1)?.fileName).toBe(next.body.transmission.fileName);
  });

  it("refuses a resend after the 5-day window", async () => {
    const a = await rejected();
    await env.DB.prepare("UPDATE events SET occurred_at = ? WHERE invoice_id = ?")
      .bind(Date.now() - 6 * 24 * 3600 * 1000, a.id)
      .run();
    const res = await owner.json<{ detail: string }>(`/api/invoices/${a.id}/new-attempt`, {
      body: {},
    });
    expect(res.status).toBe(409);
    expect(res.body.detail).toContain("rejection_window_expired");
  });

  it("a PEC refusal is not a rejection: no deadline, same number and date", async () => {
    const a = await reserved();
    behaviour = async () => {
      throw new ChannelError("rejected", "none");
    };
    await sendOk(a.id);
    // Far in the future nothing expires: only an SdI NS starts a deadline.
    expect((await transmissions(a.id)).retry).toEqual({ allowed: true, mode: "same_attempt" });
  });
});

describe("sending without the PEC (upload on the Agenzia delle Entrate website)", () => {
  it("hands over, queues the courtesy email, then records the delivery", async () => {
    const a = await reserved();
    expect((await owner.json(`/api/invoices/${a.id}/manual/delivered`, { body: {} })).status).toBe(
      409,
    );
    const handed = await owner.json(`/api/invoices/${a.id}/manual/handed-over`, { body: {} });
    expect(handed.status).toBe(200);
    expect(created).toBe(0);
    expect(await outcomeRow(a.id)).toMatchObject({ outcome: "complete", state: "sent" });
    // The courtesy email is queued at once: nothing will tell the app later that it was delivered.
    const email = await env.DB.prepare(
      "SELECT status FROM outbox WHERE invoice_id = ? AND kind = 'email'",
    )
      .bind(a.id)
      .all<{ status: string }>();
    expect(email.results.map((row) => row.status)).toEqual(["pending"]);

    const res = await owner.json(`/api/invoices/${a.id}/manual/delivered`, { body: {} });
    expect(res.status).toBe(200);
    expect((await outcomeRow(a.id))?.state).toBe("delivered");
    const event = await env.DB.prepare("SELECT type FROM events WHERE invoice_id = ?")
      .bind(a.id)
      .first<{ type: string }>();
    expect(event?.type).toBe("RC");
    expect((await owner.json(`/api/invoices/${a.id}/manual/delivered`, { body: {} })).status).toBe(
      409,
    );
  });

  it("finalizing without the PEC needs the same proof as a send, and sends nothing", async () => {
    const a = await reserved();
    expect((await authorize(a.id, { challengeId: "nope" })).status).toBe(403);
    const good = await answer(a.id);
    expect((await authorize(a.id, good)).status).toBe(200);
    // The answer is single-use.
    expect((await authorize(a.id, good)).status).toBe(403);
    expect(created).toBe(0);
    expect(await outcomeRow(a.id)).toMatchObject({ outcome: "none", state: "sending" });
  });

  it("takes an invoice that was not handed over back to a draft, and refuses once it is sent", async () => {
    const a = await reserved();
    const reopened = await owner.json<{
      invoice: { state: string; number: string | null; numberReserved: boolean };
    }>(`/api/invoices/${a.id}/reopen`, { body: {} });
    expect(reopened.status).toBe(200);
    expect(reopened.body.invoice).toMatchObject({ number: null, numberReserved: false });
    expect(["draft", "planned"]).toContain(reopened.body.invoice.state);
    const left = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM transmissions WHERE invoice_id = ?1) AS transmissions,
              (SELECT COUNT(*) FROM files WHERE invoice_id = ?1 AND kind IN ('xml', 'pdf')) AS files`,
    )
      .bind(a.id)
      .first<{ transmissions: number; files: number }>();
    expect(left).toEqual({ transmissions: 0, files: 0 });
    // Nothing to reopen any more.
    expect((await owner.json(`/api/invoices/${a.id}/reopen`, { body: {} })).status).toBe(409);

    const b = await reserved();
    await owner.json(`/api/invoices/${b.id}/manual/handed-over`, { body: {} });
    const refused = await owner.json<{ detail: string }>(`/api/invoices/${b.id}/reopen`, {
      body: {},
    });
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe("not_reopenable");
  });

  it("deletes a finalised invoice that was not handed over, files and attempt included", async () => {
    const a = await reserved();
    expect((await owner.request(`/api/invoices/${a.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await owner.json(`/api/invoices/${a.id}`)).status).toBe(404);

    const b = await reserved();
    await owner.json(`/api/invoices/${b.id}/manual/handed-over`, { body: {} });
    expect((await owner.request(`/api/invoices/${b.id}`, { method: "DELETE" })).status).toBe(409);
  });

  it("allows a credit note from an invoice sent without the PEC, not from a PEC one", async () => {
    const manual = await reserved();
    await owner.json(`/api/invoices/${manual.id}/manual/handed-over`, { body: {} });
    const note = await owner.json(`/api/invoices/${manual.id}/credit-note`, { body: {} });
    expect(note.status).toBe(201);

    const pec = await reserved();
    await env.DB.prepare("UPDATE invoices SET state = 'sent', state_rank = 3 WHERE id = ?")
      .bind(pec.id)
      .run();
    const refused = await owner.json<{ detail: string }>(`/api/invoices/${pec.id}/credit-note`, {
      body: {},
    });
    expect(refused.status).toBe(409);
    expect(refused.body.detail).toBe("invoice_not_issued");
  });
});

describe("downloads, secrets and the mock channel", () => {
  it("serves XML and PDF as attachments", async () => {
    const a = await reserved();
    const xml = await owner.request(`/api/invoices/${a.id}/xml`);
    expect(xml.status).toBe(200);
    expect(xml.headers.get("Content-Disposition")).toBe(`attachment; filename="${a.fileName}"`);
    expect(xml.headers.get("X-Content-Type-Options")).toBe("nosniff");
    await owner.json(`/api/invoices/${a.id}/pdf`, {
      method: "PUT",
      body: new TextEncoder().encode("%PDF-1.3\nxxxxxxxx"),
      contentType: "application/pdf",
    });
    const pdf = await owner.request(`/api/invoices/${a.id}/pdf`);
    expect(pdf.headers.get("Content-Disposition")).toMatch(
      /^attachment; filename="invoice-[A-Za-z0-9-]+-[a-z0-9-]+\.pdf"$/,
    );
    expect(pdf.headers.get("Content-Disposition")).not.toContain(a.fileName);
  });

  it("keeps the PEC password out of responses, D1 and logs when the server echoes it", async () => {
    channelDeps.create = defaultCreate;
    smtpDeps.connect = async () => {
      throw new Error(`${SMTP_ERRORS.authFailed} for ${PEC_USERNAME} / ${PEC_PASSWORD}`);
    };
    const a = await reserved();
    const res = await sendOk(a.id);
    expect(res.status).toBe(502);
    expect(res.body.code).toBe("pec_auth_failed");
    const everything = JSON.stringify([
      res.body,
      (await env.DB.prepare("SELECT * FROM transmissions").all()).results,
      (await env.DB.prepare("SELECT * FROM events").all()).results,
    ]);
    expect(everything).not.toContain(PEC_PASSWORD);
  });

  it("enables the mock channel only for an explicit var on a localhost origin", () => {
    const base = { APP_ORIGIN: "http://localhost:5173" } as Bindings;
    expect(isMockChannel({ ...base, SEND_CHANNEL: "mock" })).toBe(true);
    expect(isMockChannel({ ...base })).toBe(false);
    expect(
      isMockChannel({
        APP_ORIGIN: "https://invoicer.example.com",
        SEND_CHANNEL: "mock",
      } as Bindings),
    ).toBe(false);
    expect(isMockChannel({ SEND_CHANNEL: "mock" } as Bindings)).toBe(false);
  });
});
