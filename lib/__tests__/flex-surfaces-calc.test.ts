import { describe, expect, it } from "vitest";
import { calculate, findVariant, splitModel } from "../flex-surfaces/calc";
import { FLEX_PRIJSLIJST } from "../flex-surfaces/prijslijst";
import type { FlexKosten } from "../flex-surfaces/types";

// Kostprijzen komen in productie uit flex_cost_prices (niet in git). Hier
// verzonnen testwaarden.
const KOSTEN: FlexKosten = {
  "MS-353|3000x1200": { fob: 60, port: 80 },
  "MS-353|3000x600": { fob: 30, port: 40 },
};

describe("Flex-Surfaces calculator", () => {
  it("heeft de volledige vaste prijslijst", () => {
    expect(FLEX_PRIJSLIJST).toHaveLength(548);
  });

  it("rekent de voorbeeldofferte MS-353 3000×1200, 50 panelen, na", () => {
    const port = calculate([{ key: "MS-353|3000x1200", panels: 50 }], "port", KOSTEN);
    expect(port.lines[0].unitPrice).toBe(140.91);
    expect(port.total).toBe(7045.5);
    expect(port.m2).toBe(180);
    expect(port.lines[0].underMinimum).toBe(true); // 180 < 200 m²
    expect(port.grossProfit).toBe(3045.5); // 7045,50 − 50 × 80
    expect(port.lines[0].minPrice).toBe(131.15); // 80 ÷ 0,61, naar boven

    const fob = calculate([{ key: "MS-353|3000x1200", panels: 50 }], "fob", KOSTEN);
    expect(fob.total).toBe(4706.5);
    expect(fob.grossProfit).toBe(1706.5); // 4706,50 − 50 × 60
    expect(fob.lines[0].minPrice).toBe(89.56); // 60 ÷ 0,67, naar boven
  });

  it("telt het minimum per kleur over alle maten", () => {
    const r = calculate([{ key: "MS-353|3000x1200", panels: 50 }, { key: "MS-353|3000x600", panels: 12 }], "port");
    expect(r.lines.every((l) => !l.underMinimum)).toBe(true); // 180 + 21,6 m²
  });

  it("de lijstprijs zelf geeft nooit een waarschuwing, ook als hij onder de minimumprijs ligt", () => {
    // Verzonnen kostprijs, zo hoog dat de lijstprijs onder de minimumprijs valt.
    const r = calculate([{ key: "MS-353|3000x1200", panels: 60 }], "port", { "MS-353|3000x1200": { fob: 100, port: 120 } });
    expect(r.lines[0].minPrice).toBe(196.73); // 120 ÷ 0,61, naar boven
    expect(r.lines[0].belowTarget).toBe(false);
  });

  it("een eigen prijs onder de doelmarge wordt gemarkeerd", () => {
    const r = calculate([{ key: "MS-353|3000x1200", panels: 60, price: 120 }], "port", KOSTEN);
    expect(r.lines[0].unitPrice).toBe(120);
    expect(r.lines[0].belowTarget).toBe(true);
  });

  it("'on request' zonder eigen prijs telt niet mee in het totaal", () => {
    const r = calculate([{ key: "MS-006|3000x1200", panels: 10 }], "port");
    expect(r.total).toBe(0);
    expect(r.onRequest).toEqual(["MS-006 3000 × 1200"]);
    expect(findVariant("MS-006|3000x1200")?.valenciaPrice).toBeNull();
  });

  it("zonder kostprijzen: verkoop klopt, winst en marge blijven leeg (geen nep-winst)", () => {
    const r = calculate([{ key: "MS-353|3000x1200", panels: 50 }], "port");
    expect(r.total).toBe(7045.5);
    expect(r.grossProfit).toBeNull();
    expect(r.margin).toBeNull();
    expect(r.lines[0].minPrice).toBeNull();
  });

  it("de prijslijst in de code bevat geen kostprijzen", () => {
    expect(Object.keys(FLEX_PRIJSLIJST[0]).sort()).toEqual(["fobPrice", "lengthMm", "model", "ref", "valenciaPrice", "widthMm"]);
  });

  it("splitst model in collectie en kleur", () => {
    expect(splitModel("Crude Wood Ripple Board - Light Yellow")).toEqual({ collection: "Crude Wood Ripple Board", colour: "Light Yellow" });
    expect(splitModel("Gold Sand - /")).toEqual({ collection: "Gold Sand", colour: null });
  });
});

import { normaliseLineItem } from "../documents";

describe("Flex-kenmerk op een offerteregel", () => {
  it("overleeft opslaan via het gewone formulier", () => {
    const it = normaliseLineItem({ name: "Crude Wood Ripple Board — Light Yellow", units: 50, price: 140.91, flex: { ref: "MS-353", lengthMm: 3000, widthMm: 1200, delivery: "port", port: "Valencia, Spain" } });
    expect(it?.flex).toEqual({ ref: "MS-353", lengthMm: 3000, widthMm: 1200, delivery: "port", port: "Valencia, Spain" });
    expect(it?.productId).toBeUndefined();
  });
  it("laat een ongeldig kenmerk vallen", () => {
    expect(normaliseLineItem({ name: "x", units: 1, price: 1, flex: { ref: "", delivery: "boat" } })?.flex).toBeUndefined();
  });
});

import { werkelijkeMarge } from "../flex-surfaces/calc";

describe("werkelijke marge met echte vracht (intern)", () => {
  const KOST: FlexKosten = { "MS-353|3000x1200": { fob: 60, port: 80 } };
  it("rekent FOB-kostprijs + echte vracht, klantprijs blijft gelijk", () => {
    const u = calculate([{ key: "MS-353|3000x1200", panels: 50 }], "port", KOST);
    const w = werkelijkeMarge(u, KOST, 290);
    expect(u.total).toBe(7045.5);
    expect(w).toEqual({ cost: 3290, grossProfit: 3755.5, margin: 3755.5 / 7045.5 });
  });
  it("niet bij FOB of zonder kostprijs", () => {
    expect(werkelijkeMarge(calculate([{ key: "MS-353|3000x1200", panels: 50 }], "fob", KOST), KOST, 100)).toBeNull();
    expect(werkelijkeMarge(calculate([{ key: "MS-353|3000x1200", panels: 50 }], "port"), {}, 100)).toBeNull();
  });
});
