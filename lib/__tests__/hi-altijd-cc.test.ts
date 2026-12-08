import { describe, expect, it } from "vitest";
import { metBedrijfsCc, withMandatoryBcc } from "@/lib/mail-bcc";

describe("hi@ altijd zichtbaar in CC", () => {
  it("verplaatst hi@ van BCC naar CC bij gewone klantmail", () => {
    const to = "klant@example.com";
    const r = metBedrijfsCc({ to, bcc: withMandatoryBcc(undefined, to) }, {});
    expect(r.cc).toBe("hi@habitat-one.com");
    expect(r.bcc ?? "").not.toMatch(/hi@habitat-one\.com/);
    expect(r.bcc).toMatch(/nick@habitat-one\.com/);
  });
  it("voegt hi@ toe naast een teamkopie", () => {
    const r = metBedrijfsCc({ to: "a@b.es", cc: "nick@habitat-one.com" }, {});
    expect(r.cc).toBe("nick@habitat-one.com, hi@habitat-one.com");
  });
  it("niet dubbel als hi@ al in To of CC staat", () => {
    expect(metBedrijfsCc({ to: "Habitat <hi@habitat-one.com>" }, {}).cc).toBeUndefined();
    expect(metBedrijfsCc({ to: "a@b.es", cc: "HI@habitat-one.com" }, {}).cc).toBe("HI@habitat-one.com");
  });
  it("nooit bij inloglinks of interne meldingen", () => {
    expect(metBedrijfsCc({ to: "a@b.es" }, { noCompanyBcc: true }).cc).toBeUndefined();
    expect(metBedrijfsCc({ to: "nick@habitat-one.com" }, { interneMelding: true }).cc).toBeUndefined();
  });
});
