import { describe, expect, it, vi } from "vitest";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
import { laborReviewDraft, saveLaborDecision } from "@/lib/autopilot/labor-review";
import type { LaborDecision } from "@/lib/autopilot/labor-invoices";

const decision: LaborDecision = {
  reviewId: "00000000-0000-4000-8000-000000000001", supplier: "Hollandse Meesters", reference: "260097", amount: 540,
  outcome: "manual", reasons: ["Een regel heeft geen leesbare datum"], summary: "LUIS 36 u", sheet: "Luis 7-11 december.xlsx", at: "2026-12-13T10:00:00Z",
};

describe("urenfactuur klaarzetten voor Nick", () => {
  it("maakt een neutraal concept, geen onterechte afkeuring", () => {
    const draft = laborReviewDraft(decision);
    expect(draft.subject).toContain("260097");
    expect(draft.body).toContain("€ 540,00");
    expect(draft.body).toContain("bevestigen");
    expect(draft.body).not.toContain("Een regel heeft geen leesbare datum");
    expect(draft.body).not.toContain("klopt niet");
    expect(draft.body).not.toContain("afgekeurd");
  });

  it("slaat een interne taak op voor de eigenaar, met bronmail en eenmalige sleutel", async () => {
    const execute = vi.fn<(query: SQL) => Promise<never[]>>(async () => []);
    const transaction = vi.fn(async (fn) => fn({ execute }));
    await saveLaborDecision(decision, { execute, transaction } as never);
    const queries = execute.mock.calls.map(([q]) => new PgDialect().sqlToQuery(q));
    expect(transaction).toHaveBeenCalledOnce();
    expect(queries[0].sql).toContain("pg_advisory_xact_lock");
    const task = queries.find((q) => q.sql.includes("insert into activities"))!;
    expect(task.sql).toContain("not exists");
    expect(task.sql).toContain("r.status = 'pending'");
    expect(task.sql).toContain("lower(u.email)");
    const body = task.params.find((x) => typeof x === "string" && x.includes("[autopilot-review:")) as string;
    expect(body).toContain("260097");
    expect(body).toContain("Een regel heeft geen leesbare datum");
    expect(body).toContain("Controlepunten, nog niet bevestigd");
    expect(body).toContain("/autopilot");
    expect(task.sql).toContain("r.email_id");
  });

  it("maakt geen controletaak voor een goedgekeurde factuur", async () => {
    const execute = vi.fn<(query: SQL) => Promise<never[]>>(async () => []);
    await saveLaborDecision({ ...decision, outcome: "approved" }, { execute, transaction: async (fn: (tx: { execute: typeof execute }) => Promise<unknown>) => fn({ execute }) } as never);
    expect(execute.mock.calls.some(([q]) => new PgDialect().sqlToQuery(q).sql.includes("insert into activities"))).toBe(false);
  });
});
