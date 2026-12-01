import { describe, expect, it } from 'vitest';
import { contactmomentInput, plusDagen, volgendeOpvolging, whatsappNummer } from '@/lib/contactmoment';

describe('contactmoment', () => {
  it('geen gehoor zonder datum → over twee dagen opnieuw', () => {
    expect(volgendeOpvolging('geen-gehoor', '', '2026-12-01')).toBe('2026-12-03');
  });
  it('een gekozen datum wint; vandaag of eerder wordt morgen', () => {
    expect(volgendeOpvolging('gesproken', '2026-12-10', '2026-12-01')).toBe('2026-12-10');
    expect(volgendeOpvolging('gesproken', '2026-12-01', '2026-12-01')).toBe('2026-12-02');
  });
  it('zonder datum en geen "geen gehoor" → niet meer opvolgen', () => {
    expect(volgendeOpvolging('geen-interesse', '', '2026-12-01')).toBeNull();
    expect(volgendeOpvolging('afspraak', '', '2026-12-01')).toBeNull();
  });
  it('plusDagen over de maandgrens', () => expect(plusDagen('2026-12-31', 1)).toBe('2027-01-01'));
  it('WhatsApp-nummers', () => {
    expect(whatsappNummer('609 130 240')).toBe('34609130240');
    expect(whatsappNummer('+31 6 1234 5678')).toBe('31612345678');
    expect(whatsappNummer('0049 170 1234567')).toBe('491701234567');
    expect(whatsappNummer('')).toBeNull();
  });
  it('valideert de invoer', () => {
    expect(contactmomentInput.safeParse({ contactId: 'x', uitkomst: 'gesproken' }).success).toBe(false);
    expect(contactmomentInput.parse({ contactId: '45cf0d76-7163-4cc9-a0fd-ff307bcc5929', uitkomst: 'verkooppunt' }).kanaal).toBe('telefoon');
  });
});
