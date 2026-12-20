/**
 * Verkoopprijs ex btw voor een merkproduct (Brauer) uit de adviesprijs ex btw:
 * advies incl. btw, OMLAAG afgerond op een mooi bedrag — tot € 100 op hele euro's,
 * tot € 1.000 op € 5, daarboven op € 10. Nooit boven de adviesprijs (besluit 08-12-2026).
 */
export function brauerPrijs(adviesEx: number, btwPct = 21): number {
  const incl = adviesEx * (1 + btwPct / 100);
  const stap = incl < 100 ? 1 : incl < 1000 ? 5 : 10;
  const inclNet = Math.floor(incl / stap + 1e-9) * stap;
  return Math.round((inclNet / (1 + btwPct / 100)) * 100) / 100;
}
