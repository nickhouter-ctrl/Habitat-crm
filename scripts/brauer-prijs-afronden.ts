/**
 * Brauer-verkoopprijzen: adviesprijs incl. btw, afgerond OMLAAG op een mooi bedrag
 * (tot € 100 op hele euro's, tot € 1.000 op € 5, daarboven op € 10). Besluit Nick 08-12-2026:
 * we zaten door omhoog afronden boven de adviesprijs; kortingen komen via acties, en we bieden
 * een laagste-prijsgarantie.
 *
 * Alleen prijzen BOVEN de nieuwe regel gaan omlaag; wat er al onder zit (handmatige korting)
 * blijft staan en wordt gemeld.
 *
 *   npx tsx scripts/brauer-prijs-afronden.ts             # droogloop
 *   npx tsx scripts/brauer-prijs-afronden.ts --toepassen # schrijven + projectie naar additionalSizes
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { brands, productVariants, products } from "@/lib/db/schema";
import { syncVariantProjection } from "@/lib/variants-sync";
import { brauerPrijs } from "@/lib/brauer-prijs";

const TOEPASSEN = process.argv.includes("--toepassen");

async function main() {
  const [merk] = await db.select().from(brands).where(eq(brands.slug, "brauer"));
  const vs = await db
    .select({ id: productVariants.id, productId: productVariants.productId, code: productVariants.code, price: productVariants.priceEur, list: productVariants.listPriceEur, name: products.name })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(products.brandId, merk.id));

  const wijzig: { id: string; productId: string; nieuw: number }[] = [];
  const handmatig: string[] = [];
  let gelijk = 0, zonder = 0, verschilIncl = 0;
  for (const v of vs) {
    if (v.list == null || v.price == null) { zonder++; continue; }
    const advies = Number(v.list), prijs = Number(v.price);
    const nieuw = brauerPrijs(advies);
    if (Math.abs(prijs - nieuw) < 0.005) { gelijk++; continue; }
    if (prijs < nieuw) { handmatig.push(`${v.code}\t${(prijs * 1.21).toFixed(2)} incl (regel: ${(nieuw * 1.21).toFixed(0)})\t${v.name}`); continue; }
    wijzig.push({ id: v.id, productId: v.productId, nieuw });
    verschilIncl += (prijs - nieuw) * 1.21;
  }
  console.log(`${vs.length} uitvoeringen: ${wijzig.length} gaan omlaag, ${gelijk} al goed, ${zonder} zonder advies/prijs, ${handmatig.length} al lager (blijven)`);
  console.log(`gemiddeld ${(verschilIncl / Math.max(wijzig.length, 1)).toFixed(2)} incl. btw goedkoper per uitvoering`);
  if (handmatig.length) console.log("handmatig:\n" + handmatig.slice(0, 30).join("\n"));
  const voorbeeld = vs.filter((v) => ["5-CE-028", "5-CE-230", "DR-SRF120NG", "5-CE-466", "5-S-485", "5-GG-162"].includes(v.code ?? ""));
  for (const v of voorbeeld) console.log(`  ${v.code}: ${(Number(v.price) * 1.21).toFixed(0)} → ${(brauerPrijs(Number(v.list)) * 1.21).toFixed(0)} incl (advies ${(Number(v.list) * 1.21).toFixed(2)})`);

  if (!TOEPASSEN) { console.log("droogloop — niets geschreven"); process.exit(0); }
  for (let i = 0; i < wijzig.length; i += 8) {
    await Promise.all(wijzig.slice(i, i + 8).map((w) => db.update(productVariants).set({ priceEur: String(w.nieuw), updatedAt: new Date() }).where(eq(productVariants.id, w.id))));
  }
  const ps = [...new Set(wijzig.map((w) => w.productId))];
  for (const p of ps) await syncVariantProjection(p);
  console.log(`${wijzig.length} prijzen geschreven, ${ps.length} producten geprojecteerd`);
  process.exit(0);
}
main();
