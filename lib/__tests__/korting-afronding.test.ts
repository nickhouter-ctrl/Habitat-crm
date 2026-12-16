import { describe, expect, it } from "vitest";
import { computeTotals, lineNet } from "../documents";
import type { DocumentLineItem } from "../db/schema";

// FAC-2026-0050 (TOP - SERVICE): Holded gaf €2.351,33 ex btw, het CRM €2.351,14
// omdat het de stukprijs-na-korting eerst op centen afrondde.
const regel = (price: number, units: number): DocumentLineItem =>
  ({ name: "x", price, units, discount: 20, taxRate: 21 }) as DocumentLineItem;
const items = [
  regel(41.28, 50),
  regel(66.07, 3),
  regel(33.02, 6),
  regel(41.28, 4),
  regel(24.75, 6),
  regel(82.6, 2),
];

describe("korting afronden zoals Holded", () => {
  it("rekent aantal × prijs eerst, dan de korting", () => {
    expect(lineNet(regel(41.28, 50))).toBe(1651.2);
    expect(lineNet(regel(66.07, 3))).toBe(158.57);
    expect(lineNet(regel(33.02, 6))).toBe(158.5);
    expect(lineNet(regel(41.28, 4))).toBe(132.1);
  });

  it("komt op hetzelfde subtotaal als de Holded-factuur", () => {
    expect(computeTotals(items)).toEqual({ subtotal: 2351.33, tax: 493.77, total: 2845.1 });
  });
});
