/** Een variant met zijn vaste verkoopprijzen. Kostprijzen staan NIET in de code
 * maar in de tabel flex_cost_prices (bron is intern). */
export type FlexPrijsRegel = {
  /** MS-referentie (of P09-… uit de fabriekslijst). */
  ref: string;
  /** "Collectie - Kleur", zoals in de fabriekslijst. */
  model: string;
  lengthMm: number;
  widthMm: number;
  /** Vaste verkoopprijs FOB China, per paneel ex btw. null = on request. */
  fobPrice: number | null;
  /** Vaste verkoopprijs geleverd in de haven (Valencia e.a.), per paneel ex btw. */
  valenciaPrice: number | null;
};

/** Onze kostprijs per paneel (uit flex_cost_prices), per variant-sleutel. */
export type FlexKosten = Record<string, { fob: number | null; port: number | null }>;
