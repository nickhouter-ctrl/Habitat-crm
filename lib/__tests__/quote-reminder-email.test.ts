import { describe, expect, it } from "vitest";
import { quoteReminderEmail } from "@/lib/email";

const basis = { docNumber: "OFF-2026-0041", url: "https://crm.example/offerte/abc", sentOn: "27 Nov 2026" };

describe("quoteReminderEmail", () => {
  it("vraagt de eerste keer of de offerte goed is ontvangen, in de taal van de klant", () => {
    const m = quoteReminderEmail({ ...basis, lang: "en", contactName: "Ksenija" });
    expect(m.subject).toBe("Your quote OFF-2026-0041 — received well?");
    expect(m.text).toContain("Dear Ksenija,");
    expect(m.text).toContain("reached you safely");
    expect(m.html).toContain("https://crm.example/offerte/abc#akkoord");
  });
  it("is de tweede keer een opvolging", () => {
    const m = quoteReminderEmail({ ...basis, lang: "nl", count: 2 });
    expect(m.text).toContain("Graag kom ik nog even terug op offerte OFF-2026-0041");
  });
  it("noemt geldig-tot en de eigen regel alleen als ze er zijn, en escapet HTML", () => {
    const zonder = quoteReminderEmail({ ...basis, lang: "es" });
    expect(zonder.text).not.toContain("válido hasta");
    const met = quoteReminderEmail({ ...basis, lang: "es", validUntil: "31 dic 2026", note: "Precio <fijo>" });
    expect(met.text).toContain("válido hasta el 31 dic 2026");
    expect(met.html).toContain("Precio &lt;fijo&gt;");
  });
  it("valt terug op Engels bij een onbekende taal", () => {
    expect(quoteReminderEmail({ ...basis, lang: "lv" }).subject).toContain("Your quote");
  });
});
