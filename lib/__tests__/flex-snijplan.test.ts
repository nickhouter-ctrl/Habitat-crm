import { describe, expect, it } from "vitest";
import { panelenVoorWand, snijplan } from "@/lib/flex-surfaces/snijplan";

describe("panelenVoorWand", () => {
  it("telt hele panelen als de wand precies past", () => {
    expect(panelenVoorWand(1200, 2400, 600, 1200)).toEqual({ rijen: 2, panelen: 4 });
  });

  it("hergebruikt het restant van de vorige rij", () => {
    // 900 breed met panelen van 600: rij 1 = 600 + 300 (restant 300),
    // rij 2 = restant 300 + 600 → 3 panelen i.p.v. 4.
    expect(panelenVoorWand(900, 2000, 600, 1000)).toEqual({ rijen: 2, panelen: 3 });
  });

  it("gooit restanten kleiner dan 100 mm weg", () => {
    // 1150 breed: rij = 600 + 550 (restant 50, te klein) → 2 per rij.
    expect(panelenVoorWand(1150, 2000, 600, 1000)).toEqual({ rijen: 2, panelen: 4 });
  });

  it("weigert maten van 0", () => {
    expect(() => panelenVoorWand(0, 1000, 600, 1200)).toThrow();
  });
});

describe("snijplan", () => {
  it("draait het paneel volgens de richting en telt reserve erbij", () => {
    const u = snijplan({ lengteMm: 3000, breedteMm: 600 }, [{ naam: "Woonkamer", breedteMm: 2400, hoogteMm: 2800 }], "staand", 5);
    expect(u.opWandMm).toEqual({ breedte: 600, hoogte: 3000 });
    expect(u.wanden[0]).toMatchObject({ rijen: 1, panelenPerWand: 4, panelen: 4 });
    expect(u.panelenNetto).toBe(4);
    expect(u.panelenTotaal).toBe(5); // 4 × 1,05 = 4,2 → 5
    expect(u.wandM2).toBe(6.72);
    expect(u.paneelM2).toBe(9);
  });

  it("vermenigvuldigt met het aantal gelijke wanden", () => {
    const u = snijplan({ lengteMm: 1200, breedteMm: 600 }, [{ breedteMm: 1200, hoogteMm: 1200, aantal: 3 }], "liggend", 0);
    expect(u.opWandMm).toEqual({ breedte: 1200, hoogte: 600 });
    expect(u.wanden[0].panelen).toBe(6);
    expect(u.panelenTotaal).toBe(6);
  });
});
