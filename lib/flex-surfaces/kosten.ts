/** Server-only: onze Flex-Surfaces-kostprijzen uit flex_cost_prices. */
import "server-only";

import { db } from "@/lib/db";
import { flexCostPrices } from "@/lib/db/schema";

import { variantKey } from "./calc";
import type { FlexKosten } from "./types";

/**
 * Alle kostprijzen, per variant-sleutel. Ontbreekt de tabel nog (migratie niet
 * gedraaid) of is hij leeg, dan een lege lijst: de calculator werkt dan gewoon,
 * alleen zonder kostprijs en marge.
 */
export async function loadFlexKosten(): Promise<FlexKosten> {
  try {
    const rows = await db.select().from(flexCostPrices);
    const out: FlexKosten = {};
    for (const r of rows) {
      const n = (v: string | null) => (v != null && Number(v) > 0 ? Number(v) : null);
      out[variantKey(r)] = { fob: n(r.fobCost), port: n(r.valenciaCost) };
    }
    return out;
  } catch (e) {
    console.error("[flex-surfaces] kostprijzen niet te laden:", e instanceof Error ? e.message : e);
    return {};
  }
}
