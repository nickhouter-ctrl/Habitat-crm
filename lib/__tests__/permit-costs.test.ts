import { describe, expect, it } from "vitest";
import { projectCostStreams } from "../project-cost-streams";
import { deriveProjectMargins } from "../project-financials";
import { clientWorkRows } from "../client-funding-work";

describe("architect en vergunning apart, tegen kostprijs", () => {
  const purchases = [{ supplier: "leonor Torres Segarra", reference: "A11/2026", subtotal: "4400", total: "4400", tax: "0", items: [{ name: "Proyecto Básico", units: 1, unitPrice: 4400 }], date: "2026-05-25" }];
  const costs = [
    { description: "Architect — Estudios Previos (factuur A03/2026)", category: "subcontractor", amountEur: "3300", date: "2026-03-03" },
    { description: "ECUV-keuring vergunning (EQA)", category: "subcontractor", amountEur: "1413.05", date: "2026-04-14" },
    { description: "Container huur", category: "equipment", amountEur: "100", date: "2026-04-01" },
    { description: "Tegellijm", category: "material", amountEur: "200", date: "2026-04-02" },
  ];
  it("telt ze als overige kosten, maar zonder opslag", () => {
    const s = projectCostStreams(purchases as never, costs as never);
    expect(s.permits).toBe(9113.05);
    expect(s.other).toBe(9213.05);
    expect(s.material).toBe(200);
    const m = deriveProjectMargins({ laborCost: 0, purchaseCost: s.material, otherCost: s.other, permitCost: s.permits, productCost: 0, productRevenue: 0 });
    expect(m.otherRevenue).toBe(9113.05 + 115);
    expect(m.permitCost).toBe(9113.05);
  });
  it("geeft ze eigen regels tegen kostprijs in de werklijst", () => {
    const rows = clientWorkRows({ labor: [], purchases: purchases as never, costs: costs as never, laborRevenue: 0, purchaseRevenue: 230, otherRevenue: 9228.05 });
    const permits = rows.filter(r => r.kind === "permit");
    expect(permits.map(r => [r.description, r.amount])).toEqual([
      ["Architect — Estudios Previos (factuur A03/2026)", 3300], ["ECUV-keuring vergunning (EQA)", 1413.05], ["Leonor Torres Segarra A11/2026", 4400],
    ]);
    expect(rows.filter(r => r.kind === "other").map(r => r.amount)).toEqual([115]);
  });
});
