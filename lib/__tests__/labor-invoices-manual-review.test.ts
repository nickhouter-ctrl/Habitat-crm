import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as XLSX from "xlsx";
import { PgDialect } from "drizzle-orm/pg-core";

const m = vi.hoisted(() => ({
  select: vi.fn(), execute: vi.fn(), update: vi.fn(), reject: vi.fn(), approve: vi.fn(), download: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: { select: m.select, execute: m.execute, update: m.update, transaction: async (fn: (tx: { execute: typeof m.execute }) => Promise<unknown>) => fn({ execute: m.execute }) } }));
vi.mock("@/lib/storage", () => ({ downloadMailAttachmentBuffer: m.download }));
vi.mock("@/lib/purchase-invoice-intake", () => ({ rejectInvoiceReview: m.reject, approveInvoiceReview: m.approve }));
vi.mock("@/lib/autopilot/labor-holded", () => ({}));
vi.mock("@/lib/project-aliases", () => ({
  alleAliassen: async () => [], zoekProject: () => null,
  normaliseerLabel: (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, ""),
}));
import { MANUAL_LABOR_REVIEW_MESSAGE, runLaborInvoiceAutopilot } from "@/lib/autopilot/labor-invoices";

function query<T>(rows: T[]) {
  const q = { from: () => q, innerJoin: () => q, leftJoin: () => q, where: () => q, limit: async () => rows,
    then: (resolve: (value: T[]) => unknown) => Promise.resolve(rows).then(resolve) };
  return q;
}

beforeEach(() => {
  vi.clearAllMocks();
  const receivedAt = new Date("2026-12-13T10:00:00Z");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ["Hollandsemeesters Luis"],
    ["WERKZAAMHEDEN", "DATUM", "Silvestre", "UREN", "PRIJS", "TOTAAL"],
    ["Werk", "2026-12-07", 8, 8, 15, 120],
    ["Werk", "datum niet uitgelezen", 8, 8, 15, 120],
    ["Totaal", "", 16, 16, "", 240],
  ]), "Staat");
  m.download.mockResolvedValue(new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" })));
  m.select.mockReturnValueOnce(query([{
    id: "review-test", supplier: "Hollandse Meesters", reference: "260097", subtotal: "240.00",
    createdAt: new Date("2026-12-01T10:00:00Z"), aiFields: {}, mailAttachmentId: "invoice-test",
    fromEmail: "supplier@example.test", receivedAt, filename: "factuur260097.xlsx",
  }])).mockReturnValueOnce(query([{
    id: "luis-test", name: "LUIS", active: true, defaultPaymentMethod: "invoice", hourlyCostEur: "15", hourlyCostCashEur: null,
  }])).mockReturnValueOnce(query([{
    id: "sheet-test", filename: "Urenverantwoording 7-11 dec Luis.xlsx", storagePath: "test-sheet", sizeBytes: 100, receivedAt,
  }]));
  m.execute.mockResolvedValueOnce([{ id: "silvestre-test", name: "Silvestre" }]).mockResolvedValue([]);
});
afterEach(() => vi.unstubAllEnvs());

describe("autopilot meldt twijfel intern, verstuurt geen afkeurmail", () => {
  it.each(["on", "off", ""])('houdt een onleesbare datum pending bij oude mailinstelling "%s"', async (setting) => {
    vi.stubEnv("AUTOPILOT_LABOR_RETURN_MAIL", setting);
    const results = await runLaborInvoiceAutopilot();
    expect(results).toHaveLength(1);
    expect(results[0].outcome).toBe("manual");
    expect(results[0].reasons).toContain(MANUAL_LABOR_REVIEW_MESSAGE);
    expect(results[0].reasons.some((r) => /datum/i.test(r))).toBe(true);
    expect(results[0].draft?.body).toContain("geen afkeuring");
    expect(m.reject).not.toHaveBeenCalled();
    expect(m.approve).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
    const statements = m.execute.mock.calls.map(([q]) => new PgDialect().sqlToQuery(q));
    const writes = statements.filter((q) => q.sql.startsWith("insert into kv_cache"));
    expect(writes).toHaveLength(1);
    expect(JSON.parse(String(writes[0].params[1]))).toEqual(expect.objectContaining({
      reviewId: "review-test", outcome: "manual", reasons: expect.arrayContaining([MANUAL_LABOR_REVIEW_MESSAGE]),
    }));
  });

  it("probeert de interne taak opnieuw als dezelfde beslissing al gecachet is", async () => {
    const previous = {
      outcome: "manual",
      reasons: ["Een regel heeft geen leesbare datum", MANUAL_LABOR_REVIEW_MESSAGE],
      draft: { body: "bestaand concept" },
    };
    m.execute.mockReset().mockImplementation(async (q) => {
      const statement = new PgDialect().sqlToQuery(q);
      if (statement.sql.startsWith("select id, name from projects")) return [{ id: "silvestre-test", name: "Silvestre" }];
      if (statement.sql.startsWith("select value from kv_cache")) return [{ value: previous }];
      return [];
    });
    // Use the exact same draft as the new decision, so only task recovery can trigger a write.
    const { laborReviewDraft } = await import("@/lib/autopilot/labor-review");
    previous.draft = laborReviewDraft({ reference: "260097", amount: 240 });
    await runLaborInvoiceAutopilot();
    const tasks = m.execute.mock.calls.map(([q]) => new PgDialect().sqlToQuery(q)).filter((q) => q.sql.includes("insert into activities"));
    expect(tasks).toHaveLength(1);
    expect(m.reject).not.toHaveBeenCalled();
  });

  it("dry-run toont handmatige controle, nooit automatisch terugsturen", async () => {
    const results = await runLaborInvoiceAutopilot({ dryRun: true });
    expect(results[0].outcome).toBe("manual");
    expect(results[0].reasons).toContain(MANUAL_LABOR_REVIEW_MESSAGE);
    expect(m.reject).not.toHaveBeenCalled();
    expect(m.approve).not.toHaveBeenCalled();
    // Only three read queries: projects, occupied sheet dates, occupied planned dates.
    expect(m.execute).toHaveBeenCalledTimes(3);
  });
});
