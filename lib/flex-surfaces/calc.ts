/**
 * Flex-Surfaces calculator: offertes voor bestellingen direct uit China, op de
 * vaste prijslijst (lib/flex-surfaces/prijslijst.ts). Los van onze eigen
 * voorraad en de catalogusprijzen — die worden hier nergens aangepast.
 */
import { FLEX_PRIJSLIJST } from "./prijslijst";
import type { FlexKosten, FlexPrijsRegel } from "./types";

export type Levering = "fob" | "port";

/** Doelmarges: FOB 33%, tot de haven 39% (Nick 16-12: "39% is meer dan genoeg";
 * de echte marge ligt hoger omdat de 40% voor vracht/invoer een buffer is). */
export const DOELMARGE: Record<Levering, number> = { fob: 0.33, port: 0.39 };
/** Fabrieksminimum per kleur. */
export const MIN_M2_PER_KLEUR = 200;

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const roundUp2 = (n: number) => Math.ceil(n * 100 - 1e-9) / 100;

/** Sleutel van een variant: "MS-353|3000x1200". */
export function variantKey(r: Pick<FlexPrijsRegel, "ref" | "lengthMm" | "widthMm">): string {
  return `${r.ref}|${r.lengthMm}x${r.widthMm}`;
}

const BY_KEY = new Map(FLEX_PRIJSLIJST.map((r) => [variantKey(r), r]));

export function findVariant(key: string): FlexPrijsRegel | null {
  return BY_KEY.get(key.trim()) ?? null;
}

export function sizeLabel(r: Pick<FlexPrijsRegel, "lengthMm" | "widthMm">): string {
  return `${r.lengthMm} × ${r.widthMm}`;
}

export function m2PerPanel(r: Pick<FlexPrijsRegel, "lengthMm" | "widthMm">): number {
  return (r.lengthMm * r.widthMm) / 1_000_000;
}

export function listPrice(r: FlexPrijsRegel, levering: Levering): number | null {
  return levering === "fob" ? r.fobPrice : r.valenciaPrice;
}

/** Onze kostprijs per paneel, uit de kosten die de server uit flex_cost_prices haalt. */
export function unitCost(r: FlexPrijsRegel, levering: Levering, kosten: FlexKosten | null | undefined): number | null {
  const k = kosten?.[variantKey(r)];
  if (!k) return null;
  return levering === "fob" ? k.fob : k.port;
}

export type RegelInvoer = { key: string; panels: number; /** Afwijkende prijs per paneel; leeg = lijstprijs. */ price?: number | null };

export type RegelUitkomst = {
  variant: FlexPrijsRegel;
  panels: number;
  m2: number;
  listPrice: number | null;
  unitPrice: number | null;
  lineTotal: number | null;
  cost: number | null;
  grossProfit: number | null;
  margin: number | null;
  /** Laagste prijs bij de doelmarge (kosten ÷ (1 − marge), naar boven op centen). */
  minPrice: number | null;
  belowTarget: boolean;
  /** Minder dan 200 m² van deze kleur in de hele offerte. */
  underMinimum: boolean;
};

export type Uitkomst = {
  levering: Levering;
  lines: RegelUitkomst[];
  total: number;
  /** null = niet van alle regels is de kostprijs bekend. */
  totalCost: number | null;
  grossProfit: number | null;
  margin: number | null;
  m2: number;
  /** Regels zonder prijs ("on request") zonder eigen prijs. */
  onRequest: string[];
};

export function calculate(invoer: RegelInvoer[], levering: Levering, kosten?: FlexKosten | null): Uitkomst {
  const regels = invoer
    .map((r) => ({ r, v: findVariant(r.key) }))
    .filter((x): x is { r: RegelInvoer; v: FlexPrijsRegel } => !!x.v && x.r.panels > 0);

  // Minimum geldt per kleur (referentie), over alle maten samen.
  const m2PerRef = new Map<string, number>();
  for (const { r, v } of regels) m2PerRef.set(v.ref, (m2PerRef.get(v.ref) ?? 0) + r.panels * m2PerPanel(v));

  const lines: RegelUitkomst[] = regels.map(({ r, v }) => {
    const panels = Math.floor(r.panels);
    const lp = listPrice(v, levering);
    const eigen = r.price != null && Number.isFinite(r.price) && r.price > 0 ? round2(r.price) : null;
    const unitPrice = eigen ?? lp;
    const cost = unitCost(v, levering, kosten);
    const lineTotal = unitPrice != null ? round2(unitPrice * panels) : null;
    const grossProfit = unitPrice != null && cost != null ? round2((unitPrice - cost) * panels) : null;
    const margin = unitPrice != null && cost != null && unitPrice > 0 ? (unitPrice - cost) / unitPrice : null;
    const minPrice = cost != null ? roundUp2(cost / (1 - DOELMARGE[levering])) : null;
    return {
      variant: v,
      panels,
      m2: round2(panels * m2PerPanel(v)),
      listPrice: lp,
      unitPrice,
      lineTotal,
      cost: cost != null ? round2(cost * panels) : null,
      grossProfit,
      margin,
      minPrice,
      // Alleen een EIGEN prijs onder de minimumprijs is een waarschuwing waard: de
      // vaste lijstprijs is de afgesproken prijs en geeft nooit een waarschuwing.
      belowTarget: eigen != null && minPrice != null && eigen < minPrice,
      underMinimum: (m2PerRef.get(v.ref) ?? 0) < MIN_M2_PER_KLEUR,
    };
  });

  const total = round2(lines.reduce((s, l) => s + (l.lineTotal ?? 0), 0));
  // Brutowinst alleen als van álle geprijsde regels de kostprijs bekend is —
  // anders zou een ontbrekende kostprijs als pure winst meetellen.
  const geprijsd = lines.filter((l) => l.lineTotal != null);
  const kostBekend = geprijsd.length > 0 && geprijsd.every((l) => l.cost != null);
  const totalCost = kostBekend ? round2(geprijsd.reduce((s, l) => s + (l.cost ?? 0), 0)) : null;
  const grossProfit = totalCost != null ? round2(total - totalCost) : null;
  return {
    levering,
    lines,
    total,
    totalCost,
    grossProfit,
    margin: total > 0 && grossProfit != null ? grossProfit / total : null,
    m2: round2(lines.reduce((s, l) => s + l.m2, 0)),
    onRequest: lines.filter((l) => l.unitPrice == null).map((l) => `${l.variant.ref} ${sizeLabel(l.variant)}`),
  };
}

/** "Crude Wood Ripple Board - Light Yellow" → collectie + kleur. */
export function splitModel(model: string): { collection: string; colour: string | null } {
  const i = model.lastIndexOf(" - ");
  if (i < 0) return { collection: model, colour: null };
  const colour = model.slice(i + 3).trim();
  return { collection: model.slice(0, i).trim(), colour: colour && colour !== "/" ? colour : null };
}

export type WerkelijkeMarge = { cost: number; grossProfit: number; margin: number | null };

/**
 * Intern: de marge met de ECHTE vracht van deze order in plaats van de 40%-
 * opslag. Kosten = FOB-kostprijs (fabrieksprijs + 15% handling) × panelen +
 * de vracht. Alleen voor levering tot de haven; de klantprijs verandert niet.
 * null als niet van alle regels de FOB-kostprijs bekend is.
 */
export function werkelijkeMarge(u: Uitkomst, kosten: FlexKosten | null | undefined, vrachtEur: number): WerkelijkeMarge | null {
  if (u.levering !== "port" || !(vrachtEur >= 0) || !u.lines.length) return null;
  let cost = 0;
  for (const l of u.lines) {
    if (l.lineTotal == null) continue;
    const fob = unitCost(l.variant, "fob", kosten);
    if (fob == null) return null;
    cost += fob * l.panels;
  }
  cost = round2(cost + vrachtEur);
  const grossProfit = round2(u.total - cost);
  return { cost, grossProfit, margin: u.total > 0 ? grossProfit / u.total : null };
}
