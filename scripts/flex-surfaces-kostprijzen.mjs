/**
 * Leest onze Flex-Surfaces-KOSTprijzen (FOB en tot de haven) uit de interne
 * xlsx in de tabel flex_cost_prices. Bewust niet in de code/git: de bron is
 * intern. Standaard een proefrun; met --toepassen wordt er geschreven.
 *
 *   node scripts/flex-surfaces-kostprijzen.mjs <xlsx> <yyyy-mm-dd> [--toepassen]
 */
import postgres from "postgres";
import X from "xlsx";

const args = process.argv.slice(2);
const toepassen = args.includes("--toepassen");
const [file, datum] = args.filter((a) => !a.startsWith("--"));
if (!file || !/^\d{4}-\d{2}-\d{2}$/.test(datum ?? "")) {
  console.error("Gebruik: node scripts/flex-surfaces-kostprijzen.mjs <xlsx> <yyyy-mm-dd> [--toepassen]");
  process.exit(1);
}
const ws = X.readFile(file).Sheets["Pricing and Margins"];
const num = (v) => (typeof v === "number" && v > 0 ? v : null);
const rows = [];
for (const r of X.utils.sheet_to_json(ws, { header: 1 }).slice(7)) {
  const [ref, , size, fobCost, , , , valCost] = r;
  if (!ref || !size) continue;
  const m = String(size).match(/(\d+)\s*[×x]\s*(\d+)/);
  if (!m) throw new Error(`Onleesbare maat: ${ref} ${size}`);
  rows.push({
    ref: String(ref).trim(),
    length_mm: Number(m[1]),
    width_mm: Number(m[2]),
    fob_cost: num(fobCost),
    valencia_cost: num(valCost),
    price_list_date: datum,
  });
}
const sleutels = new Set(rows.map((r) => `${r.ref}|${r.length_mm}x${r.width_mm}`));
if (sleutels.size !== rows.length) throw new Error("Dubbele varianten in de bron — controleer de lijst.");
console.log(`${rows.length} varianten in de bron, ${rows.filter((r) => r.fob_cost == null).length} zonder kostprijs (on request).`);

const sql = postgres(process.env.DATABASE_URL, { ssl: "require", max: 1 });
try {
  const [{ n }] = await sql`select count(*)::int n from flex_cost_prices`;
  console.log(`Nu in de database: ${n} rijen.`);
  if (!toepassen) {
    console.log("Proefrun — niets geschreven. Draai met --toepassen om in te lezen.");
  } else {
    await sql.begin(async (tx) => {
      for (const r of rows) {
        await tx`insert into flex_cost_prices ${tx(r)}
          on conflict (ref, length_mm, width_mm) do update set
            fob_cost = excluded.fob_cost, valencia_cost = excluded.valencia_cost,
            price_list_date = excluded.price_list_date, updated_at = now()`;
      }
    });
    const [{ m }] = await sql`select count(*)::int m from flex_cost_prices`;
    console.log(`Ingelezen. Nu in de database: ${m} rijen.`);
  }
} finally {
  await sql.end();
}
