/**
 * Inkomende mail van de gedeelde postvakken (hi@ en purchase@) doorsturen naar
 * Nick en Hans, zodat ze die ook in hun eigen inbox hebben (Nick 08-12-2026:
 * "ik wil graag dat Hans en Nick de mails van Hi en Purchase ook binnen krijgen").
 *
 * Gebeurt in de IMAP-poll, direct nadat een mail voor het eerst is opgeslagen:
 * een mail die al bestaat (duplicaat) wordt dus nooit nog eens doorgestuurd.
 * "Beantwoorden" gaat via Reply-To rechtstreeks naar de oorspronkelijke afzender.
 *
 * Niet doorgestuurd:
 *  - mail van ons eigen domein (kopieën van onze eigen uitgaande mail, collega's);
 *  - automatische rapporten (DMARC) en externe antwoorden van collega's;
 *  - teresa@ (privépostvak marketing).
 */
import { escapeHtml } from "@/lib/email";
import type { ParsedEmail } from "@/lib/gmail";

const EIGEN_DOMEIN = "@habitat-one.com";
/** Totale bijlagegrootte die nog mee mag; Gmail weigert boven ~25 MB. */
const MAX_BIJLAGEN = 18 * 1024 * 1024;

/** Ontvangers van de doorgestuurde kopie; via env MAIL_FORWARD_TO aan te passen. */
export function forwardRecipients(): string[] {
  return (process.env.MAIL_FORWARD_TO?.trim() || "nick@habitat-one.com, hans@habitat-one.com")
    .split(",")
    .map((a) => a.trim().toLowerCase())
    .filter(Boolean);
}

/** De postvakken die worden doorgestuurd: hi@ en purchase@. */
export function forwardedMailboxes(): string[] {
  return [process.env.GMAIL_USER, process.env.GMAIL_PURCHASE_USER]
    .map((a) => a?.trim().toLowerCase())
    .filter((a): a is string => !!a);
}

export function shouldForward(m: Pick<ParsedEmail, "fromEmail">, mailboxUser: string | undefined, opts: { stil?: boolean; staffReply?: boolean } = {}): boolean {
  const postvak = mailboxUser?.trim().toLowerCase();
  if (!postvak || !forwardedMailboxes().includes(postvak)) return false;
  if (opts.stil || opts.staffReply) return false;
  const van = m.fromEmail?.trim().toLowerCase() ?? "";
  if (!van || van.endsWith(EIGEN_DOMEIN)) return false;
  return true;
}

function kaal(html: string): string {
  return html
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<head[\s\S]*?<\/head>/gi, "")
    .replace(/<\/?(html|body)[^>]*>/gi, "");
}

export function buildForward(m: ParsedEmail, mailboxUser: string, crmLink?: string | null) {
  const postvak = mailboxUser.trim().toLowerCase().split("@")[0];
  const onderwerp = m.subject?.trim() || "(geen onderwerp)";
  const van = m.fromName ? `${m.fromName} <${m.fromEmail}>` : m.fromEmail ?? "";
  const datum = m.receivedAt
    ? m.receivedAt.toLocaleString("nl-NL", { timeZone: "Europe/Madrid", dateStyle: "long", timeStyle: "short" })
    : "";

  const echteBijlagen = m.attachments.filter((a) => !a.related);
  let totaal = 0;
  const mee = echteBijlagen.filter((a) => (totaal += a.size) <= MAX_BIJLAGEN);
  const teGroot = echteBijlagen.length - mee.length;

  const regels: [string, string][] = [
    ["Van", van],
    ["Aan", m.toEmail ?? ""],
    ...(m.ccEmail ? ([["CC", m.ccEmail]] as [string, string][]) : []),
    ["Datum", datum],
    ["Onderwerp", onderwerp],
  ];
  const kop = `<div style="margin:0 0 16px;padding:10px 14px;background:#f6f3ef;border-left:3px solid #1b1a19;font:13px/1.6 Arial,sans-serif;color:#3a3530">
<div style="margin:0 0 4px;font-weight:600">Doorgestuurd uit ${escapeHtml(postvak)}@ · beantwoorden gaat naar de afzender</div>
${regels.map(([k, v]) => `<div><b>${k}:</b> ${escapeHtml(v)}</div>`).join("\n")}
${teGroot ? `<div style="color:#a04a2a">${teGroot} bijlage(n) te groot om mee te sturen — staan in het CRM.</div>` : ""}
${crmLink ? `<div><a href="${crmLink}">Openen in het CRM</a></div>` : ""}
</div>`;
  const body = m.bodyHtml
    ? kaal(m.bodyHtml)
    : `<pre style="white-space:pre-wrap;font:14px/1.5 Arial,sans-serif">${escapeHtml(m.bodyText ?? "")}</pre>`;

  const tekst = [
    `---------- Doorgestuurd uit ${postvak}@ ----------`,
    ...regels.map(([k, v]) => `${k}: ${v}`),
    ...(crmLink ? [`CRM: ${crmLink}`] : []),
    "",
    m.bodyText ?? "",
  ].join("\n");

  return {
    subject: `[${postvak}@] ${onderwerp}`,
    fromName: `${m.fromName?.trim() || m.fromEmail} via ${postvak}@`,
    replyTo: m.fromEmail ?? undefined,
    html: `${kop}${body}`,
    text: tekst,
    attachments: mee.map((a) => ({ filename: a.filename, content: a.content, contentType: a.contentType })),
  };
}

/** Stuur één mail door; faalt nooit hard (de mail staat al in het CRM). */
export async function forwardInbound(m: ParsedEmail, mailboxUser: string, crmLink?: string | null): Promise<boolean> {
  try {
    const { sendMail } = await import("@/lib/gmail");
    const f = buildForward(m, mailboxUser, crmLink);
    await sendMail({
      to: forwardRecipients().join(", "),
      ...f,
      // Alleen naar Nick en Hans: geen bedrijfs-BCC/CC (anders weer in hi@ en bij
      // de rest van kantoor), en interneMelding houdt de ontvangers binnen kantoor.
      noCompanyBcc: true,
      interneMelding: true,
      systemMailScope: "office",
    });
    return true;
  } catch (e) {
    console.error(`Doorsturen mislukt (${m.messageId}):`, e instanceof Error ? e.message : e);
    return false;
  }
}
