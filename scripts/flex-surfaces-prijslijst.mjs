/**
 * Zet de VERKOOPprijzen uit de Flex-Surfaces-prijslijst (xlsx, tabblad "Pricing
 * and Margins") om naar een vaste lijst in de code: lib/flex-surfaces/prijslijst.ts.
 * Kostprijzen gaan NIET in de code (bron is intern): die leest
 * scripts/flex-surfaces-kostprijzen.ts in de database in.
 *
 *   node scripts/flex-surfaces-prijslijst.mjs <pad-naar-xlsx> <datum yyyy-mm-dd>
 */
import { writeFileSync } from "node:fs";
import X from "xlsx";

const [file, datum] = process.argv.slice(2);
if (!file || !/^\d{4}-\d{2}-\d{2}$/.test(datum ?? "")) {
  console.error("Gebruik: node scripts/flex-surfaces-prijslijst.mjs <xlsx> <yyyy-mm-dd>");
  process.exit(1);
}
const ws = X.readFile(file).Sheets["Pricing and Margins"];
const rows = X.utils.sheet_to_json(ws, { header: 1 }).slice(7);
const num = (v) => (typeof v === "number" && v > 0 ? v : null);
const r2 = (v) => (v == null ? null : Math.round(v * 100) / 100);
const out = [];
for (const r of rows) {
  const [ref, model, size, , fobPrice, , , , valPrice] = r;
  if (!ref || !size) continue;
  const m = String(size).match(/(\d+)\s*[×x]\s*(\d+)/);
  if (!m) throw new Error(`Onleesbare maat: ${ref} ${size}`);
  out.push({
    ref: String(ref).trim(),
    model: String(model).trim().replace(/\s*\(\)\s*$/, ""),
    lengthMm: Number(m[1]),
    widthMm: Number(m[2]),
    fobPrice: r2(num(fobPrice)),
    valenciaPrice: r2(num(valPrice)),
  });
}
const body = `/* AUTOMATISCH GEMAAKT door scripts/flex-surfaces-prijslijst.mjs — niet met de hand wijzigen.
 * Bron: Flex-Surfaces price list (${datum}), ${out.length} varianten.
 * Vaste VERKOOPprijzen per paneel, ex btw. null = "on request".
 * Kostprijzen staan bewust niet hier maar in de tabel flex_cost_prices. */
import type { FlexPrijsRegel } from "./types";

export const FLEX_PRIJSLIJST_DATUM = "${datum}";

export const FLEX_PRIJSLIJST: readonly FlexPrijsRegel[] = ${JSON.stringify(out, null, 0).replace(/\},\{/g, "},\n  {").replace(/^\[/, "[\n  ").replace(/\]$/, ",\n]")};
`;
writeFileSync("lib/flex-surfaces/prijslijst.ts", body);
console.log(`${out.length} varianten geschreven (alleen verkoopprijzen)`);
