import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { LaborDecision } from "./labor-invoices";

/** A neutral question, never an assertion that the supplier made a mistake. */
export function laborReviewDraft(d: Pick<LaborDecision, "reference" | "amount">) {
  const reference = d.reference || "de ontvangen factuur";
  const amount = d.amount == null ? "" : ` (€ ${d.amount.toFixed(2).replace(".", ",")} excl. btw)`;
  return {
    subject: `Vraag over factuur ${reference}`,
    body: [
      "Hoi,", "",
      `Wij lopen factuur ${reference}${amount} en de bijbehorende urenverantwoording nog even na.`, "",
      "Kun je de persoon, werkperiode, het totaal aantal uren en het afgesproken uurtarief bij deze factuur bevestigen?",
      "Dit is een vraag ter verduidelijking, geen afkeuring van de factuur.", "",
      "Alvast bedankt.", "", "Groet,", "Habitat One",
    ].join("\n"),
  };
}

/** Internal only. Serialize by review so concurrent cron runs cannot duplicate the task. */
export async function saveLaborDecision(d: LaborDecision, database: Pick<typeof db, "execute" | "transaction"> = db) {
  const key = `autopilot:labor:${d.reviewId}`;
  await database.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
    await tx.execute(sql`insert into kv_cache(key, value) values (${key}, ${JSON.stringify(d)}::jsonb)
      on conflict (key) do update set value = excluded.value, updated_at = now()
      where (kv_cache.value - 'at') is distinct from (excluded.value - 'at')`);
    if (d.outcome !== "manual") return;
    const marker = `[autopilot-review:${d.reviewId}]`;
    const subject = `Zelf controleren: urenfactuur ${d.reference || d.supplier}`;
    const body = [
      marker,
      "Wil je dit zelf controleren en beslissen of je de leverancier wilt benaderen? Er is geen leveranciersmail verstuurd en de factuur is niet automatisch afgekeurd.",
      `Leverancier: ${d.supplier}`,
      `Factuur: ${d.reference || "nog te controleren"}`,
      d.sheet ? `Mogelijk bijbehorende urenstaat: ${d.sheet} (koppeling controleren)` : "Bijbehorende urenstaat nog vaststellen.",
      d.summary ? `Automatische uitlezing, nog te verifiëren: ${d.summary}` : "",
      "Controlepunten, nog niet bevestigd:", ...d.reasons.map((r) => `- ${r}`),
      "Controleer eerst de originele bijlagen, persoon, periode, uren en tarief.",
      "Conceptbericht om zelf te controleren en te gebruiken: /autopilot",
      "Factuurkeuring: /inkooporders/te-verwerken",
    ].filter(Boolean).join("\n\n");
    const owner = process.env.HERMES_AGENT_OWNER_EMAIL || "nick@habitat-one.com";
    await tx.execute(sql`insert into activities(type, subject, body, due_at, assignee_id)
      select 'task', ${subject}, ${body} || E'\n\nBronmail: /inbox/' || r.email_id::text, now(), u.id
      from users u cross join purchase_invoice_reviews r
      where lower(u.email) = lower(${owner}) and u.role = 'admin'
        and r.id = ${d.reviewId}::uuid and r.status = 'pending'
        and not exists (select 1 from activities a where position(${marker} in coalesce(a.body, '')) > 0)`);
  });
}
