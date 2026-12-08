import { z } from 'zod';
import { dateInput } from '@/lib/partners';

/**
 * Een contactmoment vastleggen vanuit de opvolglijst: bellen, WhatsApp of een
 * los mailtje, één voor één (Nick 01-12-2026, beursopvolging door Frank).
 *
 * De uitkomst bepaalt wat er daarna gebeurt:
 *  - een opvolgdatum → de klant verdwijnt uit "Nog opvolgen" en komt op die dag terug;
 *  - "geen gehoor" zonder datum → over twee dagen opnieuw;
 *  - "wil verkooppunt worden" → verkooppuntinteresse in het dossier;
 *  - "afspraak" → de afspraakplanner van het dossier opent;
 *  - "geen interesse" → afgehandeld, zonder nieuwe opvolging.
 */
export const UITKOMSTEN = {
  'geen-gehoor': 'Geen gehoor',
  gesproken: 'Gesprek gehad',
  verkooppunt: 'Wil verkooppunt worden',
  project: 'Heeft een project',
  afspraak: 'Afspraak gemaakt',
  'geen-interesse': 'Geen interesse',
} as const;
export type Uitkomst = keyof typeof UITKOMSTEN;
export const CONTACTMOMENT_PREFIX = 'Contactmoment: ';

export const contactmomentInput = z.object({
  contactId: z.string().uuid(),
  uitkomst: z.enum(Object.keys(UITKOMSTEN) as [Uitkomst, ...Uitkomst[]]),
  kanaal: z.enum(['telefoon', 'whatsapp', 'mail']).default('telefoon'),
  notitie: z.string().trim().max(4000).default(''),
  opnieuwOp: z.union([dateInput, z.literal('')]).default(''),
});

/** Kalenderdag + n dagen (YYYY-MM-DD). */
export function plusDagen(dag: string, n: number): string {
  const d = new Date(`${dag}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Wanneer moet deze klant terugkomen? null = niet meer opvolgen. */
export function volgendeOpvolging(uitkomst: Uitkomst, opnieuwOp: string, vandaag: string): string | null {
  if (opnieuwOp) return opnieuwOp > vandaag ? opnieuwOp : plusDagen(vandaag, 1);
  if (uitkomst === 'geen-gehoor') return plusDagen(vandaag, 2);
  return null;
}

/** Tel. nummer voor wa.me: alleen cijfers, Spaans 9-cijferig nummer krijgt 34 ervoor. */
export function whatsappNummer(tel: string | null | undefined): string | null {
  let n = (tel ?? '').replace(/[^\d+]/g, '');
  if (!n) return null;
  if (n.startsWith('+')) n = n.slice(1);
  else if (n.startsWith('00')) n = n.slice(2);
  else if (/^[6789]\d{8}$/.test(n)) n = `34${n}`;
  return n.length >= 8 ? n : null;
}
