import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  update: vi.fn(),
  sendEmail: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: { update: m.update } }));
vi.mock("@/lib/ai-invoice-extract", () => ({}));
vi.mock("@/lib/excel-to-pdf", () => ({}));
vi.mock("@/lib/fx", () => ({}));
vi.mock("@/lib/email", () => ({ sendEmail: m.sendEmail }));
vi.mock("@/lib/sent-email", () => ({}));
vi.mock("@/lib/storage", () => ({}));

import { rejectInvoiceReview } from "@/lib/purchase-invoice-intake";

beforeEach(() => {
  vi.clearAllMocks();
  m.update.mockReturnValue({ set: () => ({ where: () => ({ returning: async () => [] }) }) });
});

describe("afkeurmail vereist menselijke beslissing", () => {
  it("blokkeert een agent vóór statuswijzigingen of een leveranciersmail", async () => {
    const result = await rejectInvoiceReview({
      reviewId: "review-test", reason: "Een regel heeft geen leesbare datum",
      userId: null, via: "agent",
      mail: { to: "supplier@example.test", subject: "Afgekeurd", html: "Controle", text: "Controle" },
    });
    expect(result).toEqual({ ok: false, mailSent: false, mailReason: "manual-approval-required" });
    expect(m.update).not.toHaveBeenCalled();
    expect(m.sendEmail).not.toHaveBeenCalled();
  });

  it("blokkeert automatische interne afkeuring ook zonder mail", async () => {
    expect(await rejectInvoiceReview({ reviewId: "review-test", reason: "Bedrag wijkt af", userId: null, via: "agent" }))
      .toEqual({ ok: false, mailSent: false, mailReason: "manual-approval-required" });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("laat de bestaande handmatige app-route beschikbaar", async () => {
    expect(await rejectInvoiceReview({ reviewId: "review-test", reason: "Door Nick gecontroleerd", userId: "owner-test", via: "app" }))
      .toEqual({ ok: false }); // No record claimed in this isolated test.
    expect(m.update).toHaveBeenCalledOnce();
    expect(m.sendEmail).not.toHaveBeenCalled();
  });
});
