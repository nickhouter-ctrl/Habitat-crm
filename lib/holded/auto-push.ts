/**
 * Mag het CRM uit zichzelf naar Holded schrijven (zonder dat iemand op een
 * knop drukt)? Standaard NEE: op 15-12-2026 uitgezet omdat bedragen in Holded
 * niet goed werden afgeboekt. Handmatig pushen (knoppen "Push naar Holded",
 * "Bijwerken in Holded", inkoop → Holded) blijft gewoon werken.
 *
 * Valt hieronder: urenfacturen na goedkeuring + de retry-cron, de autopilot-
 * push van urenfacturen en het doorzetten van betalingen bij "betaald".
 * Weer aanzetten: HOLDED_AUTO_PUSH=on in Vercel.
 */
export function holdedAutoPushEnabled(): boolean {
  return process.env.HOLDED_AUTO_PUSH === "on";
}
