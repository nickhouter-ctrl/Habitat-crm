import type { AdvanceCover, ProjectMargins } from "@/lib/project-financials";

/**
 * Interne stand van een project: wat we ÉCHT kwijt zijn naast wat we
 * doorberekenen. Zelfde bronnen als het voorschotoverzicht (loadProjectFunding),
 * plus het verschil tussen het doorberekende en het werkelijk betaalde
 * uurtarief (time_entries.actual_hourly_cost_eur).
 *
 * Nooit naar de klant: hier staan onze kostprijzen en marges in.
 */
export type InternalStatus = {
  labor: { cost: number; charged: number };
  materials: { cost: number; charged: number };
  /** Overige diensten zonder architect/landmeting/vergunning. */
  other: { cost: number; charged: number };
  /** Architect, landmeting en vergunning: tegen kostprijs doorbelast. */
  permits: { cost: number; charged: number };
  work: { cost: number; charged: number };
  /** Eigen producten: onze kostprijs tegenover wat het voorschot ervoor rekent
   * (de productontvangst, maar nooit minder dan de kostprijs). */
  products: { cost: number; charged: number };
  /** Tegoed aan de klant (bijv. credit deuren/badkamer): verlaagt het doorberekende. */
  credit: number;
  totalCost: number;
  totalCharged: number;
  received: number;
  /** Wat er netto uit eigen zak is gegaan (positief = voorgeschoten). */
  prefinancedReal: number;
  /** Wat de klant volgens het voorschotoverzicht nog moet aanvullen (positief = tekort). */
  prefinancedClient: number;
  /** Uitsplitsing van het verschil tussen beide. */
  markup: number;
  laborRateGain: number;
  /** Winst op eigen producten: productontvangst boven de kostprijs. */
  productGain: number;
  /** Restpost als de kolommen toch niet sluiten (hoort 0 te zijn). */
  adjustments: number;
};

const r2 = (n: number) => Math.round(n * 100) / 100 || 0; // geen -0

export function deriveInternalStatus(i: {
  cover: Pick<AdvanceCover, "totalReceived" | "saldo"> & Partial<Pick<AdvanceCover, "ownProductReceived" | "advanceCredit">>;
  margins: Pick<ProjectMargins, "laborCost" | "laborRevenue" | "purchaseCost" | "purchaseRevenue" | "otherCost" | "otherRevenue"> & Partial<Pick<ProjectMargins, "permitCost">>;
  ownProductCost: number;
  /** Doorberekend − werkelijk betaald uurloon (≥ 0 als we minder betalen dan we rekenen). */
  laborRateGain: number;
}): InternalStatus {
  const { margins: m } = i;
  const labor = { cost: r2(m.laborCost - i.laborRateGain), charged: r2(m.laborRevenue) };
  const materials = { cost: r2(m.purchaseCost), charged: r2(m.purchaseRevenue) };
  const permitCost = r2(m.permitCost ?? 0);
  // Architect/vergunning gaat tegen kostprijs door; de rest van "overig" met opslag.
  const permits = { cost: permitCost, charged: permitCost };
  const other = { cost: r2(m.otherCost - permitCost), charged: r2(m.otherRevenue - permitCost) };
  const work = {
    cost: r2(labor.cost + materials.cost + other.cost + permits.cost),
    charged: r2(labor.charged + materials.charged + other.charged + permits.charged),
  };
  // Zelfde regel als deriveAdvanceCover: wat de klant voor producten betaalde,
  // en wat hij nog niet betaalde van onze kostprijs telt ook als doorberekend.
  const products = { cost: r2(i.ownProductCost), charged: r2(Math.max(i.cover.ownProductReceived ?? 0, i.ownProductCost)) };
  const credit = r2(i.cover.advanceCredit ?? 0);
  const totalCost = r2(work.cost + products.cost);
  const totalCharged = r2(work.charged + products.charged - credit);
  const received = r2(i.cover.totalReceived);
  const prefinancedReal = r2(totalCost - received);
  const prefinancedClient = r2(-i.cover.saldo);
  const markup = r2(work.charged - (m.laborCost + m.purchaseCost + m.otherCost));
  const laborRateGain = r2(i.laborRateGain);
  const productGain = r2(products.charged - products.cost);
  const adjustments = r2(prefinancedClient - prefinancedReal - markup - laborRateGain - productGain + credit);
  return { labor, materials, other, permits, work, products, credit, totalCost, totalCharged, received, prefinancedReal, prefinancedClient, markup, laborRateGain, productGain, adjustments };
}
