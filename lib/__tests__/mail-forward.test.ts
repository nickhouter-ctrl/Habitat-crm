import { beforeEach, describe, expect, it } from "vitest";

import { buildForward, forwardRecipients, shouldForward } from "@/lib/mail-forward";
import type { ParsedEmail } from "@/lib/gmail";

const mail = (over: Partial<ParsedEmail> = {}): ParsedEmail => ({
  messageId: "<x@y>", imapUid: 1, threadId: null, referencesHeader: null,
  fromEmail: "klant@example.com", fromName: "Klant BV", toEmail: "hi@habitat-one.com", ccEmail: null,
  subject: "Offerte badkamer", bodyText: "Hallo", bodyHtml: "<html><head><title>t</title></head><body><p>Hallo</p></body></html>",
  receivedAt: new Date("2026-12-08T10:00:00Z"), attachments: [], ...over,
});

describe("doorsturen hi@/purchase@ naar Nick en Hans", () => {
  beforeEach(() => {
    process.env.GMAIL_USER = "hi@habitat-one.com";
    process.env.GMAIL_PURCHASE_USER = "purchase@habitat-one.com";
    delete process.env.MAIL_FORWARD_TO;
  });

  it("gaat naar nick@ en hans@", () => {
    expect(forwardRecipients()).toEqual(["nick@habitat-one.com", "hans@habitat-one.com"]);
  });

  it("alleen externe mail in hi@ en purchase@", () => {
    expect(shouldForward(mail(), "hi@habitat-one.com")).toBe(true);
    expect(shouldForward(mail(), "purchase@habitat-one.com")).toBe(true);
    expect(shouldForward(mail(), "teresa@habitat-one.com")).toBe(false);
    expect(shouldForward(mail({ fromEmail: "Frank@Habitat-One.com" }), "hi@habitat-one.com")).toBe(false);
    expect(shouldForward(mail(), "hi@habitat-one.com", { stil: true })).toBe(false);
    expect(shouldForward(mail(), "hi@habitat-one.com", { staffReply: true })).toBe(false);
    expect(shouldForward(mail({ fromEmail: null }), "hi@habitat-one.com")).toBe(false);
  });

  it("bouwt een leesbare doorgestuurde mail met antwoord naar de afzender", () => {
    const f = buildForward(mail({
      attachments: [
        { filename: "factuur.pdf", size: 1000, contentType: "application/pdf", content: Buffer.from("x") },
        { filename: "logo.png", size: 10, contentType: "image/png", content: Buffer.from("y"), related: true },
      ],
    }), "purchase@habitat-one.com", "https://crm/inbox/1");
    expect(f.subject).toBe("[purchase@] Offerte badkamer");
    expect(f.replyTo).toBe("klant@example.com");
    expect(f.fromName).toBe("Klant BV via purchase@");
    expect(f.html).toContain("<p>Hallo</p>");
    expect(f.html).not.toContain("<head>");
    expect(f.html).toContain("https://crm/inbox/1");
    expect(f.attachments.map((a) => a.filename)).toEqual(["factuur.pdf"]);
  });

  it("te grote bijlagen blijven achter met een melding", () => {
    const groot = { filename: "groot.zip", size: 30 * 1024 * 1024, contentType: "application/zip", content: Buffer.from("z") };
    const f = buildForward(mail({ attachments: [groot] }), "hi@habitat-one.com");
    expect(f.attachments).toEqual([]);
    expect(f.html).toContain("te groot");
  });
});
