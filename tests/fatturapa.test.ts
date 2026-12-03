import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildFatturaXml, parseFatturaXml } from "../src/shared/fatturapa";
import { validateFatturaXml, type XsdAssets } from "../src/shared/fatturapa/validate";
import {
  FIXTURE_ISSUE_DATE,
  FIXTURE_ISSUER,
  FIXTURE_NUMBER,
  fixtureToFatturaInput,
} from "../src/shared/fixtures/fatturapa";
import { INVOICE_FIXTURES } from "../src/shared/fixtures/invoices";
import { dueDate, type PaymentTerms } from "../src/shared/payment-terms";
import { CAUSALE_PAGAMENTO_CODES, NATURA_CODES, NATURA_TEXTS } from "../src/shared/totals";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

const assets: XsdAssets = {
  schema: read("../assets/xsd/Schema_VFPR12_v1.2.3.xsd"),
  xmldsig: read("../assets/xsd/xmldsig-core-schema.xsd"),
};

const cents = (text: string | null | undefined) => Math.round(Number(text) * 100);
const fixture = (id: string) => {
  const found = INVOICE_FIXTURES.find((item) => item.id === id);
  if (!found) throw new Error(`no fixture ${id}`);
  return found;
};

describe("AC 6: fixtures (a)-(g) produce XML that passes the official XSD", () => {
  for (const item of INVOICE_FIXTURES) {
    it(`(${item.id}) ${item.title}`, async () => {
      const input = fixtureToFatturaInput(item, 7);
      const { xml, fileName, totals } = buildFatturaXml(input);

      const result = await validateFatturaXml(xml, assets);
      expect(result.errors).toEqual([]);
      expect(result.valid).toBe(true);
      expect(fileName).toBe("ITRSSMRA80A01H501U_00007.xml");

      // Totals equal the expected values to the cent, in the document currency; the USD
      // fixture is converted to euro, so its totals are checked against the rate below.
      if (item.currency === "EUR") {
        expect(totals).toMatchObject({
          contributionCents: item.expected.contributionCents,
          taxableCents: item.expected.taxableCents,
          vatCents: item.expected.vatCents,
          ritenutaCents: item.expected.ritenutaCents,
          stampCents: item.expected.stampCents,
          documentTotalCents: item.expected.documentTotalCents,
          amountDueCents: item.expected.amountDueCents,
        });
      }

      // The written XML says the same as the totals (read back through the parser).
      const parsed = parseFatturaXml(xml);
      const doc = parsed.documents[0];
      expect(doc?.total).not.toBeNull();
      expect(cents(doc?.total)).toBe(totals.documentTotalCents);
      expect(cents(doc?.payments[0]?.amount)).toBe(totals.amountDueCents);
      expect(parsed.transmission.progressive).toBe("00007");
      expect(doc?.documentType).toBe(item.documentType);
      expect(doc?.currency).toBe(item.currency);
    });
  }
});

describe("fixture specifics", () => {
  const build = (id: string) => buildFatturaXml(fixtureToFatturaInput(fixture(id)));

  it("(h)(i) a partial ritenuta base keeps the rate and writes the reduced amount, XSD-valid", async () => {
    for (const [id, amount] of [
      ["h", "20.00"],
      ["i", "20.80"],
    ] as const) {
      const { xml } = build(id);
      expect(xml).toContain(`<ImportoRitenuta>${amount}</ImportoRitenuta>`);
      expect(xml).toContain("<AliquotaRitenuta>20.00</AliquotaRitenuta>");
      expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
    }
  });

  it("(b) bollo charged to the client is a generated N2.2 line plus DatiBollo", () => {
    const { xml } = build("b");
    expect(xml.match(/<DettaglioLinee>/g)).toHaveLength(3);
    expect(xml).toContain("<Descrizione>Imposta di bollo</Descrizione>");
    expect(xml).toContain("<NumeroLinea>3</NumeroLinea>");
    expect(xml).toContain("<ImponibileImporto>927.10</ImponibileImporto>");
    expect(xml).toContain("<ImportoTotaleDocumento>927.10</ImportoTotaleDocumento>");
  });

  it("(j) the stamp line enters the cassa and ritenuta bases, XSD-valid", async () => {
    const { xml } = build("j");
    expect(xml).toContain("<ImponibileCassa>1002.00</ImponibileCassa>");
    expect(xml).toContain("<ImportoContributoCassa>40.08</ImportoContributoCassa>");
    expect(xml).toContain("<ImportoRitenuta>200.40</ImportoRitenuta>");
    expect(xml).toContain("<ImportoTotaleDocumento>1042.08</ImportoTotaleDocumento>");
    const stampLine = xml.slice(xml.indexOf("<Descrizione>Imposta di bollo"));
    expect(stampLine.slice(0, stampLine.indexOf("</DettaglioLinee>"))).toContain(
      "<Ritenuta>SI</Ritenuta>",
    );
    expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
  });

  it("(k) bollo borne by the issuer: DatiBollo only, no line, total without the 2.00", () => {
    const { xml } = build("k");
    expect(xml).toContain("<BolloVirtuale>SI</BolloVirtuale>");
    expect(xml.match(/<DettaglioLinee>/g)).toHaveLength(2);
    expect(xml).not.toContain("Imposta di bollo");
    expect(xml).toContain("<ImportoTotaleDocumento>925.10</ImportoTotaleDocumento>");
  });

  it("(l) a stored invoice (legacy) keeps its total with the 2.00 and no line", () => {
    const { xml } = build("l");
    expect(xml).toContain("<BolloVirtuale>SI</BolloVirtuale>");
    expect(xml.match(/<DettaglioLinee>/g)).toHaveLength(2);
    expect(xml).toContain("<ImportoTotaleDocumento>927.10</ImportoTotaleDocumento>");
  });

  it("(a) rivalsa INPS is TC22 and the ritenuta is in DatiRitenuta", () => {
    const { xml } = build("a");
    expect(xml).toContain("<TipoCassa>TC22</TipoCassa>");
    expect(xml).toContain("<AlCassa>4.00</AlCassa>");
    expect(xml).toContain("<ImportoContributoCassa>67.59</ImportoContributoCassa>");
    expect(xml).toContain("<ImponibileCassa>1689.75</ImponibileCassa>");
    expect(xml).toContain("<Ritenuta>SI</Ritenuta>");
    expect(xml).toContain("<TipoRitenuta>RT01</TipoRitenuta>");
    expect(xml).toContain("<ImportoRitenuta>351.47</ImportoRitenuta>");
    expect(xml).toContain("<AliquotaRitenuta>20.00</AliquotaRitenuta>");
    expect(xml).toContain("<CausalePagamento>A</CausalePagamento>");
    expect(xml).toContain("<ImponibileImporto>1757.34</ImponibileImporto>");
    expect(xml).toContain("<Imposta>386.61</Imposta>");
  });

  it("(b) forfettario with bollo and the N2.2 legal text", () => {
    const { xml } = build("b");
    expect(xml).toContain("<RegimeFiscale>RF19</RegimeFiscale>");
    expect(xml).toContain("<BolloVirtuale>SI</BolloVirtuale>");
    expect(xml).toContain("<ImportoBollo>2.00</ImportoBollo>");
    expect(xml).toContain("<Natura>N2.2</Natura>");
    expect(xml).toContain(
      "<RiferimentoNormativo>Operazione effettuata ai sensi dell&apos;art. 1, commi 54-89, L. 190/2014</RiferimentoNormativo>",
    );
    // A private person is identified by the codice fiscale only.
    expect(xml).toContain("<CodiceFiscale>RSSMRA80A01H501U</CodiceFiscale>");
    const customer = xml.slice(xml.indexOf("<CessionarioCommittente>"));
    expect(customer).not.toContain("<IdFiscaleIVA>");
  });

  it("(c) EU client: foreign id without the country prefix, XXXXXXX and CAP 00000", () => {
    const { xml } = build("c");
    expect(xml).toContain("<IdPaese>DE</IdPaese>");
    expect(xml).toContain("<IdCodice>123456789</IdCodice>");
    expect(xml).toContain("<CodiceDestinatario>XXXXXXX</CodiceDestinatario>");
    expect(xml).toContain("<CAP>00000</CAP>");
    expect(xml).toContain("<Natura>N2.1</Natura>");
  });

  it("a foreign private person: country id, 99999999999 without a tax id, XXXXXXX, XSD-valid", async () => {
    const input = fixtureToFatturaInput(fixture("c"));
    const person = { ...input.client, type: "foreign_private" as const, name: "Jane Roe" };
    const customerOf = (xml: string) => xml.slice(xml.indexOf("<CessionarioCommittente>"));

    const noId = buildFatturaXml({
      ...input,
      client: { ...person, countryCode: "US", foreignTaxId: null },
    }).xml;
    expect((await validateFatturaXml(noId, assets)).errors).toEqual([]);
    expect(customerOf(noId)).toContain(
      "<IdFiscaleIVA>\n          <IdPaese>US</IdPaese>\n          <IdCodice>99999999999</IdCodice>",
    );
    expect(customerOf(noId)).toContain("<Denominazione>Jane Roe</Denominazione>");
    expect(customerOf(noId)).toContain("<Nazione>US</Nazione>");
    expect(customerOf(noId)).not.toContain("<CodiceFiscale>");
    expect(noId).toContain("<CodiceDestinatario>XXXXXXX</CodiceDestinatario>");
    expect(noId).toContain("<CAP>00000</CAP>");

    const withId = buildFatturaXml({
      ...input,
      client: { ...person, countryCode: "FR", foreignTaxId: "FR 12345678" },
    }).xml;
    expect((await validateFatturaXml(withId, assets)).errors).toEqual([]);
    expect(customerOf(withId)).toContain("<IdCodice>FR12345678</IdCodice>");
  });

  it("(d) a USD invoice is written in USD with the fixture's own totals", () => {
    const { xml, totals } = build("d");
    expect(totals).toMatchObject({
      currency: "USD",
      taxableCents: fixture("d").expected.taxableCents,
      documentTotalCents: fixture("d").expected.documentTotalCents,
      stampCents: 0,
    });
    expect(xml).toContain("<Divisa>USD</Divisa>");
    expect(xml).toContain("<PrezzoTotale>2500.00</PrezzoTotale>");
    expect(xml).toContain("<PrezzoTotale>1439.97</PrezzoTotale>");
    expect(xml).not.toContain("AltriDatiGestionali");
    expect(xml).not.toContain("<Causale>");
  });

  it("(e) cassa TC04 is subject to VAT but not to the ritenuta", () => {
    const { xml } = build("e");
    expect(xml).toContain("<TipoCassa>TC04</TipoCassa>");
    expect(xml).toContain("<ImportoContributoCassa>180.76</ImportoContributoCassa>");
    expect(xml).toContain("<AliquotaIVA>22.00</AliquotaIVA>");
    const cassa = xml.slice(
      xml.indexOf("<DatiCassaPrevidenziale>"),
      xml.indexOf("</DatiCassaPrevidenziale>"),
    );
    expect(cassa).not.toContain("<Ritenuta>");
    expect(xml).toContain("<ImportoRitenuta>903.81</ImportoRitenuta>");
  });

  it("(f) the included rivalsa is split per line: base on the line, contribution in the cassa block", () => {
    const f1 = build("f1").xml;
    expect(f1).toContain("<PrezzoTotale>1000.00</PrezzoTotale>");
    expect(f1).toContain("<ImportoContributoCassa>40.00</ImportoContributoCassa>");
    expect(f1).toContain("<ImponibileImporto>1040.00</ImponibileImporto>");
    const f2 = build("f2").xml;
    expect(f2).toContain("<PrezzoTotale>961.53</PrezzoTotale>");
    expect(f2).toContain("<ImportoContributoCassa>38.46</ImportoContributoCassa>");
    expect(f2).toContain("<ImponibileImporto>999.99</ImponibileImporto>");
  });

  it("(g) the credit note references fixture (a) in DatiFattureCollegate", () => {
    const { xml } = build("g");
    expect(xml).toContain("<TipoDocumento>TD04</TipoDocumento>");
    expect(xml).toContain(
      "<DatiFattureCollegate>\n        <IdDocumento>1</IdDocumento>\n        <Data>2026-03-15</Data>",
    );
    expect(FIXTURE_NUMBER).not.toBe("1");
    expect(FIXTURE_ISSUE_DATE).toBe("2026-04-20");
    expect(FIXTURE_ISSUER.vatNumber).toBe("12345678903");
  });
});

describe("natura legal texts", () => {
  it("fit the XSD for every natura code, with the full text kept in Causale when shortened", async () => {
    for (const natura of NATURA_CODES) {
      const input = fixtureToFatturaInput(fixture("c"));
      const text = NATURA_TEXTS[natura].text;
      const lines = input.invoice.lines.map((line) => ({ ...line, natura }));
      const { xml } = buildFatturaXml({
        ...input,
        invoice: {
          ...input.invoice,
          lines,
          data: { ...input.invoice.data, naturaTexts: { [natura]: text } },
        },
      });
      const result = await validateFatturaXml(xml, assets);
      expect(result.errors, natura).toEqual([]);
      const reference = (
        /<RiferimentoNormativo>(.*)<\/RiferimentoNormativo>/.exec(xml)?.[1] ?? ""
      ).replaceAll("&apos;", "'");
      expect(reference.length, natura).toBeLessThanOrEqual(100);
      if (text.length > 100) {
        const causali = [...xml.matchAll(/<Causale>(.*)<\/Causale>/g)].map((m) => m[1]).join(" ");
        expect(causali.replaceAll("&apos;", "'"), natura).toBe(text);
      }
    }
  });
});

describe("text that the XSD would refuse", () => {
  it("is made Latin-1 safe by the builder", async () => {
    const input = fixtureToFatturaInput(fixture("a"));
    const lines = input.invoice.lines.map((line, index) =>
      index === 0 ? { ...line, description: "Consulting – “phase 1” €100\nsecond line ł" } : line,
    );
    const { xml } = buildFatturaXml({ ...input, invoice: { ...input.invoice, lines } });
    expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
    expect(xml).toContain("Consulting - &quot;phase 1&quot; EUR100 // second line l");
  });

  it("reports a schema violation instead of passing it", async () => {
    const { xml } = buildFatturaXml(fixtureToFatturaInput(fixture("a")));
    const broken = xml.replace("<CAP>00100</CAP>", "<CAP>1</CAP>");
    const result = await validateFatturaXml(broken, assets);
    expect(result.valid).toBe(false);
    expect(result.errors[0]?.message).toContain("CAP");
  });
});

describe("VAT summary", () => {
  it("leaves out EsigibilitaIVA: immediate is the default, as Fatture in Cloud writes it", async () => {
    const { xml } = buildFatturaXml(fixtureToFatturaInput(fixture("a")));
    expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
    expect(xml).not.toContain("EsigibilitaIVA");
  });
});

describe("transmitter id", () => {
  const build = (taxCode: string | null) => {
    const input = fixtureToFatturaInput(fixture("a"));
    return buildFatturaXml({ ...input, issuer: { ...input.issuer, taxCode } });
  };

  it("is the codice fiscale, in IdTrasmittente and in the file name (the AdE refuses the partita IVA)", () => {
    const { xml, fileName } = build("RSSMRA80A01H501U");
    expect(fileName).toBe("ITRSSMRA80A01H501U_00001.xml");
    expect(xml).toMatch(
      /<IdTrasmittente>\s*<IdPaese>IT<\/IdPaese>\s*<IdCodice>RSSMRA80A01H501U<\/IdCodice>/,
    );
    // The seller's own VAT id is still the partita IVA.
    expect(xml).toMatch(/<IdFiscaleIVA>\s*<IdPaese>IT<\/IdPaese>\s*<IdCodice>12345678903</);
  });

  it("falls back to the partita IVA when no codice fiscale is set", () => {
    expect(build(null).fileName).toBe("IT12345678903_00001.xml");
  });
});

describe("issuer name", () => {
  const build = (issuer: object) => {
    const input = fixtureToFatturaInput(fixture("a"));
    return buildFatturaXml({ ...input, issuer: { ...input.issuer, ...issuer } }).xml;
  };

  it("is written as Nome and Cognome for a natural person, and stays XSD-valid", async () => {
    const xml = build({ firstName: "Vittorio", lastName: "Allegra" });
    expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
    const cedente = xml.slice(
      xml.indexOf("<CedentePrestatore>"),
      xml.indexOf("</CedentePrestatore>"),
    );
    expect(cedente).toContain(
      "<Nome>Vittorio</Nome><Cognome>Allegra</Cognome>".replace("><", ">\n          <"),
    );
    expect(cedente).not.toContain("<Denominazione>");
  });

  it("is the Denominazione without a first and last name", () => {
    const xml = build({ firstName: null, lastName: null });
    expect(xml).toContain("<Denominazione>");
    expect(xml).not.toContain("<Nome>");
  });
});

describe("issuer contacts", () => {
  const withContacts = (contacts: { email?: string | null; phone?: string | null }) => {
    const input = fixtureToFatturaInput(fixture("a"));
    return buildFatturaXml({ ...input, issuer: { ...input.issuer, ...contacts } }).xml;
  };

  it("writes Telefono then Email in CedentePrestatore/Contatti, XSD-valid and parsed back", async () => {
    const xml = withContacts({ email: "info@studio.it", phone: "+39 366 593 1825" });
    expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
    expect(xml).toMatch(
      /<\/Sede>\s*<Contatti>\s*<Telefono>393665931825<\/Telefono>\s*<Email>info@studio.it<\/Email>\s*<\/Contatti>\s*<\/CedentePrestatore>/,
    );
    expect(parseFatturaXml(xml).supplier).toMatchObject({
      email: "info@studio.it",
      phone: "393665931825",
    });
  });

  it("writes only the one that is set, and no Contatti without either", async () => {
    const phoneOnly = withContacts({ phone: "06 12345" });
    expect((await validateFatturaXml(phoneOnly, assets)).errors).toEqual([]);
    expect(phoneOnly).toContain("<Telefono>0612345</Telefono>");
    expect(phoneOnly).not.toContain("<Email>");
    const emailOnly = withContacts({ email: "info@studio.it" });
    expect((await validateFatturaXml(emailOnly, assets)).errors).toEqual([]);
    expect(emailOnly).not.toContain("<Telefono>");
    const none = withContacts({ email: null, phone: null });
    expect((await validateFatturaXml(none, assets)).errors).toEqual([]);
    expect(none).not.toContain("<Contatti>");
    expect(parseFatturaXml(none).supplier).toMatchObject({ email: null, phone: null });
  });
});

describe("line notes", () => {
  it("are appended to Descrizione after a slash separator and stay XSD-valid", async () => {
    const input = fixtureToFatturaInput(fixture("a"));
    const lines = input.invoice.lines.map((line, index) =>
      index === 0
        ? { ...line, description: "Consulting", note: "Phase 1\nDelivered 2026-03-10" }
        : line,
    );
    const { xml } = buildFatturaXml({ ...input, invoice: { ...input.invoice, lines } });
    expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
    expect(xml).toContain(
      "<Descrizione>Consulting // Phase 1 // Delivered 2026-03-10</Descrizione>",
    );
    const parsed = parseFatturaXml(xml);
    expect(parsed).toBeDefined();
  });

  it("keep Descrizione within 1000 characters", async () => {
    const input = fixtureToFatturaInput(fixture("a"));
    const lines = input.invoice.lines.map((line, index) =>
      index === 0 ? { ...line, description: "D".repeat(500), note: "N".repeat(495) } : line,
    );
    const { xml } = buildFatturaXml({ ...input, invoice: { ...input.invoice, lines } });
    expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
    expect(xml).toContain(`${"D".repeat(500)} // ${"N".repeat(495)}</Descrizione>`);
  });
});

describe("invoice note", () => {
  const LONG_NATURA = `Operazione non soggetta ${"con riferimento normativo molto lungo ".repeat(3)}art. 1, comma 54, L. 190/2014`;
  const withNote = (note: string) => {
    const input = fixtureToFatturaInput(fixture("b"));
    const data = { ...input.invoice.data, note, naturaTexts: { "N2.2": LONG_NATURA } as const };
    return buildFatturaXml({ ...input, invoice: { ...input.invoice, data } }).xml;
  };
  const causali = (xml: string) =>
    [...xml.matchAll(/<Causale>(.*)<\/Causale>/g)].map((m) => m[1] ?? "");

  it("is split on word boundaries into Causale elements of at most 200 characters, before the natura text", async () => {
    const words = Array.from({ length: 70 }, (_, i) => `word${i}`).join(" ");
    const xml = withNote(`First paragraph.\n${words}`);
    expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
    const found = causali(xml);
    expect(found[0]).toBe("First paragraph.");
    const noteParts = found.slice(1, -1);
    expect(noteParts.length).toBeGreaterThan(1);
    expect(noteParts.every((part) => part.length <= 200)).toBe(true);
    expect(noteParts.join(" ")).toBe(words);
    // The complete natura text follows the note.
    expect(found.at(-1)).toContain("art. 1, comma 54");
  });

  it("writes no Causale of its own for an empty note", () => {
    expect(causali(withNote(""))).toHaveLength(1);
    expect(causali(withNote("A note"))).toEqual(["A note", ...causali(withNote(""))]);
  });
});

describe("payment terms", () => {
  const withTerms = (terms: PaymentTerms | null) => {
    const input = fixtureToFatturaInput(fixture("a"));
    return {
      ...input,
      issueDate: "2026-11-10",
      invoice: {
        ...input.invoice,
        dueDate: terms ? dueDate("2026-11-10", terms) : "2026-12-05",
        data: {
          ...input.invoice.data,
          payment: { ...input.invoice.data.payment, terms },
        },
      },
    };
  };

  it("writes the days, the reference date and the due date, and validates", async () => {
    const df = buildFatturaXml(withTerms({ kind: "custom", days: 30 })).xml;
    expect((await validateFatturaXml(df, assets)).errors).toEqual([]);
    expect(df).toContain(
      "<DataRiferimentoTerminiPagamento>2026-11-10</DataRiferimentoTerminiPagamento>",
    );
    expect(df).toContain("<GiorniTerminiPagamento>30</GiorniTerminiPagamento>");
    expect(df).toContain("<DataScadenzaPagamento>2026-12-10</DataScadenzaPagamento>");

    const zero = buildFatturaXml(withTerms({ kind: "custom", days: 0 })).xml;
    expect((await validateFatturaXml(zero, assets)).errors).toEqual([]);
    expect(zero).toContain("<GiorniTerminiPagamento>0</GiorniTerminiPagamento>");

    const dueOnly = {
      invoice_date: "2026-11-10",
      eom_15: "2026-12-15",
      eom_30: "2026-12-31",
      eom_60: "2027-01-31",
    } as const;
    for (const [kind, due] of Object.entries(dueOnly)) {
      const xml = buildFatturaXml(withTerms({ kind: kind as keyof typeof dueOnly })).xml;
      expect((await validateFatturaXml(xml, assets)).errors).toEqual([]);
      expect(xml).not.toContain("DataRiferimentoTerminiPagamento");
      expect(xml).not.toContain("GiorniTerminiPagamento");
      expect(xml).toContain(`<DataScadenzaPagamento>${due}</DataScadenzaPagamento>`);
    }
  });

  it("writes only the stored due date when there are no terms", () => {
    const xml = buildFatturaXml(withTerms(null)).xml;
    expect(xml).not.toContain("GiorniTerminiPagamento");
    expect(xml).not.toContain("DataRiferimentoTerminiPagamento");
    expect(xml).toContain("<DataScadenzaPagamento>");
  });
});

describe("ritenuta payment causes", () => {
  it("are the CausalePagamentoType values of the XSD, without the retired Z", () => {
    const block = /<xs:simpleType name="CausalePagamentoType">([\s\S]*?)<\/xs:simpleType>/.exec(
      assets.schema,
    )?.[1];
    const codes = [...(block ?? "").matchAll(/<xs:enumeration value="([^"]+)"/g)].map((m) => m[1]);
    expect([...CAUSALE_PAGAMENTO_CODES].sort()).toEqual(codes.filter((c) => c !== "Z").sort());
  });
});
