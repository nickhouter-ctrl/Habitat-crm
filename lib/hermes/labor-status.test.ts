import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/autopilot/briefing", () => ({}));
vi.mock("@/lib/autopilot/quotes", () => ({ listProposals: async () => [] }));
vi.mock("@/lib/autopilot/accounts", () => ({ recentAccountDecisions: async () => [] }));
vi.mock("@/lib/autopilot/labor-invoices", () => ({
  LABOR_REVIEW_POLICY: { automaticReturnMail: false, automaticRejection: false, manualReviewLink: "/inkooporders/te-verwerken" },
  recentLaborDecisions: async () => [{ reviewId: "review-test", reference: "260097", supplier: "Test", amount: 540, outcome: "manual", reasons: ["Wil je dit zelf controleren?"], sheet: "Luis.xlsx", summary: null, at: "2026-12-13T10:00:00Z" }],
}));
import { executeAgentRequest } from "@/lib/hermes/service";

describe("autopilot status toont veilige urenfactuurmodus en interne melding", () => {
  it("geeft expliciet door dat automatisch terugmailen en afkeuren uit staan", async () => {
    const result = await executeAgentRequest({ action: "autopilot_status" }, "owner-test");
    expect(result).toHaveProperty("laborPolicy", { automaticReturnMail: false, automaticRejection: false, manualReviewLink: "/inkooporders/te-verwerken" });
    expect(result).toHaveProperty("labor", [expect.objectContaining({ reviewId: "review-test", outcome: "manual", reasons: ["Wil je dit zelf controleren?"], link: "/inkooporders/te-verwerken" })]);
  });
});
