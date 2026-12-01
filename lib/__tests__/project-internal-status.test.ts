import { describe, expect, it } from "vitest";
import { deriveAdvanceCover, deriveProjectMargins } from "@/lib/project-financials";
import { deriveInternalStatus } from "@/lib/project-internal-status";

describe("deriveInternalStatus", () => {
  // Voorbeeld: contante uren tegen € 28 doorberekend, minder echt betaald.
  const s = deriveInternalStatus({
    cover: { totalReceived: 100000, saldo: -60000 },
    margins: { laborCost: 100000, laborRevenue: 115000, purchaseCost: 20000, purchaseRevenue: 23000, otherCost: 2000, otherRevenue: 2300 },
    ownProductCost: 19700,
    laborRateGain: 8000,
  });
  it("rekent arbeid tegen werkelijk betaald tarief", () => {
    expect(s.labor.cost).toBe(92000);
    expect(s.totalCost).toBe(133700);
  });
  it("geeft echt voorgeschoten en het voorschot-tekort", () => {
    expect(s.prefinancedReal).toBe(33700);
    expect(s.prefinancedClient).toBe(60000);
  });
  it("verklaart het verschil volledig", () => {
    expect(s.markup).toBe(18300);
    expect(s.laborRateGain).toBe(8000);
    expect(s.adjustments).toBe(0);
  });
});

/** Beide kolommen moeten sluiten op wat het voorschotoverzicht zelf uitrekent. */
function scenario(o: { productCost: number; productReceived: number; credit: number; permits: number }) {
  const m = deriveProjectMargins({ laborCost: 100000, purchaseCost: 20000, otherCost: 12000, permitCost: o.permits, productCost: 0, productRevenue: 0 });
  const liquid = 200000 - o.productReceived;
  const cover = deriveAdvanceCover({
    laborCost: m.laborCost, purchaseCost: m.purchaseCost, coverReceivedEx: liquid,
    ownProductReceivedEx: o.productReceived, ownProductCost: o.productCost, advanceCreditEx: o.credit,
    requiredRevenue: m.laborRevenue + m.purchaseRevenue + m.otherRevenue,
  });
  return { cover, s: deriveInternalStatus({ cover, margins: m, ownProductCost: o.productCost, laborRateGain: 0 }) };
}

describe("stand intern sluit op het voorschotoverzicht", () => {
  it("productontvangst boven kostprijs, met tegoed", () => {
    const { cover, s } = scenario({ productCost: 30000, productReceived: 60000, credit: 5000, permits: 10000 });
    expect(s.permits).toEqual({ cost: 10000, charged: 10000 });
    expect(s.other).toEqual({ cost: 2000, charged: 2300 });
    expect(s.products).toEqual({ cost: 30000, charged: 60000 });
    expect(s.credit).toBe(5000);
    // De kolom "doorberekend" − ontvangen = het voorschot-saldo.
    expect(Math.round((s.totalCharged - s.received) * 100) / 100).toBe(-cover.saldo);
    expect(s.prefinancedClient).toBe(-cover.saldo);
    expect(s.productGain).toBe(30000);
    expect(s.adjustments).toBe(0);
  });
  it("producten deels onbetaald: kostprijs telt als doorberekend", () => {
    const { cover, s } = scenario({ productCost: 30000, productReceived: 8000, credit: 0, permits: 0 });
    expect(s.products.charged).toBe(30000);
    expect(s.productGain).toBe(0);
    expect(Math.round((s.totalCharged - s.received) * 100) / 100).toBe(-cover.saldo);
    expect(s.adjustments).toBe(0);
  });
});
