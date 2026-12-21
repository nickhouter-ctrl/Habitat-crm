/**
 * Snijplan voor wandpanelen: hoeveel hele panelen zijn nodig om wanden te
 * bekleden, met hergebruik van reststukken binnen dezelfde wand.
 *
 * Werkwijze per wand (rij voor rij, van onder naar boven):
 * - Een rij is zo hoog als het paneel in de gekozen richting; de bovenste rij
 *   wordt in hoogte op maat gezaagd (dat restant wordt niet hergebruikt).
 * - In een rij wordt eerst een bruikbaar restant van een eerdere rij gebruikt,
 *   dan hele panelen; het laatste paneel wordt op maat gezaagd en het restant
 *   (≥ MIN_RESTSTUK_MM) gaat mee naar de volgende rij.
 * - Restanten gaan niet over naar een andere wand (andere plek, andere zaagsnede).
 *
 * Bewust een veilige schatting: sparingen (ramen/deuren) worden niet afgetrokken,
 * en de reserve komt er als percentage bovenop (naar boven afgerond).
 */

export type Richting = "staand" | "liggend";

export type Wand = { naam?: string; breedteMm: number; hoogteMm: number; aantal?: number };

export type WandUitkomst = {
  naam: string;
  breedteMm: number;
  hoogteMm: number;
  aantal: number;
  rijen: number;
  /** Hele panelen voor één exemplaar van deze wand. */
  panelenPerWand: number;
  panelen: number;
  wandM2: number;
};

export type SnijplanUitkomst = {
  paneelMm: { lengte: number; breedte: number };
  richting: Richting;
  /** Maat van het paneel zoals het op de wand zit: breedte × hoogte. */
  opWandMm: { breedte: number; hoogte: number };
  wanden: WandUitkomst[];
  panelenNetto: number;
  reservePct: number;
  panelenTotaal: number;
  wandM2: number;
  paneelM2: number;
  verliesPct: number;
};

export const MIN_RESTSTUK_MM = 100;

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Panelen voor één wand, met restanthergebruik binnen de wand. */
export function panelenVoorWand(breedteMm: number, hoogteMm: number, pBreedte: number, pHoogte: number): { rijen: number; panelen: number } {
  if (!(breedteMm > 0 && hoogteMm > 0 && pBreedte > 0 && pHoogte > 0)) throw new Error("Maten moeten groter dan 0 zijn");
  const rijen = Math.ceil(hoogteMm / pHoogte - 1e-9);
  let panelen = 0;
  let restanten: number[] = [];
  for (let rij = 0; rij < rijen; rij++) {
    let nodig = breedteMm;
    const nieuweRestanten: number[] = [];
    // Grootste restant eerst; elk restant één keer gebruiken.
    restanten.sort((a, b) => b - a);
    for (const rest of restanten) {
      if (nodig <= 0) { nieuweRestanten.push(rest); continue; }
      const gebruikt = Math.min(rest, nodig);
      nodig -= gebruikt;
      if (rest - gebruikt >= MIN_RESTSTUK_MM) nieuweRestanten.push(rest - gebruikt);
    }
    while (nodig > 1e-9) {
      panelen++;
      const gebruikt = Math.min(pBreedte, nodig);
      nodig -= gebruikt;
      if (pBreedte - gebruikt >= MIN_RESTSTUK_MM) nieuweRestanten.push(pBreedte - gebruikt);
    }
    restanten = nieuweRestanten;
  }
  return { rijen, panelen };
}

export function snijplan(
  paneel: { lengteMm: number; breedteMm: number },
  wanden: Wand[],
  richting: Richting,
  reservePct = 5,
): SnijplanUitkomst {
  if (!wanden.length) throw new Error("Geef minstens één wand");
  const lang = Math.max(paneel.lengteMm, paneel.breedteMm);
  const kort = Math.min(paneel.lengteMm, paneel.breedteMm);
  // Staand: lange kant verticaal. Liggend: lange kant horizontaal.
  const opWand = richting === "staand" ? { breedte: kort, hoogte: lang } : { breedte: lang, hoogte: kort };

  const uit: WandUitkomst[] = wanden.map((w, i) => {
    const aantal = Math.max(1, Math.floor(w.aantal ?? 1));
    const { rijen, panelen } = panelenVoorWand(w.breedteMm, w.hoogteMm, opWand.breedte, opWand.hoogte);
    return {
      naam: w.naam?.trim() || `Wand ${i + 1}`,
      breedteMm: w.breedteMm,
      hoogteMm: w.hoogteMm,
      aantal,
      rijen,
      panelenPerWand: panelen,
      panelen: panelen * aantal,
      wandM2: r2((w.breedteMm * w.hoogteMm * aantal) / 1_000_000),
    };
  });

  const panelenNetto = uit.reduce((s, w) => s + w.panelen, 0);
  const pct = Math.max(0, reservePct);
  const panelenTotaal = Math.ceil(panelenNetto * (1 + pct / 100) - 1e-9);
  const wandM2 = r2(uit.reduce((s, w) => s + w.wandM2, 0));
  const paneelM2 = r2((panelenTotaal * lang * kort) / 1_000_000);
  return {
    paneelMm: { lengte: lang, breedte: kort },
    richting,
    opWandMm: opWand,
    wanden: uit,
    panelenNetto,
    reservePct: pct,
    panelenTotaal,
    wandM2,
    paneelM2,
    verliesPct: paneelM2 > 0 ? r2(((paneelM2 - wandM2) / paneelM2) * 100) : 0,
  };
}
