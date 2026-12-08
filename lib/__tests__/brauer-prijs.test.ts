import { describe, expect, it } from "vitest";
import { brauerPrijs } from "@/lib/brauer-prijs";

const incl = (ex: number) => Math.round(ex * 1.21 * 100) / 100;

describe("brauerPrijs", () => {
  it("rondt de adviesprijs incl. btw omlaag af", () => {
    expect(incl(brauerPrijs(1122.52 / 1.21))).toBe(1120);
    expect(incl(brauerPrijs(657.76 / 1.21))).toBe(655);
    expect(incl(brauerPrijs(87.4 / 1.21))).toBe(87);
  });
  it("laat een al rond bedrag staan", () => {
    expect(incl(brauerPrijs(250 / 1.21))).toBe(250);
    expect(incl(brauerPrijs(2000 / 1.21))).toBe(2000);
  });
  it("komt nooit boven de adviesprijs", () => {
    for (const a of [12.34, 99.99, 100.01, 999.5, 1000.2, 4321.09]) expect(brauerPrijs(a)).toBeLessThanOrEqual(a);
  });
});
