/**
 * IMAP-poll: haal nieuwe mails op via Gmail en schrijf ze naar email_inbox.
 *
 * Pollt álle geconfigureerde postvakken (hi@ + evt. purchase@), elk met een
 * eigen sync-cursor in email_sync_state (id = het e-mailadres van het postvak).
 * Gedeeld door de cron-route (app/api/cron/imap-poll) én de "Mails ophalen"-
 * knop op /inbox.
 */
import { eq } from "drizzle-orm";

import { extractAttachmentAmount } from "@/lib/amount-extract";
import { autoLinkEmail } from "@/lib/auto-link";
import { tryAutoCreatePurchaseInvoice } from "@/lib/auto-purchase-invoice";
import { db } from "@/lib/db";
import { emailInbox, emailSyncState, mailAttachments } from "@/lib/db/schema";
import { storeMailAttachments } from "@/lib/email-attachments";
import { fetchNewMails, getMailAccounts, type MailAccount, type ParsedEmail } from "@/lib/gmail";
import { ALWAYS_BCC } from "@/lib/mail-bcc";
import { recordExternalStaffReply } from "@/lib/external-staff-reply";
import { crmUrl } from "@/lib/crm-url";
import { forwardInbound, shouldForward } from "@/lib/mail-forward";

export type ImapPollResult = {
  ok: boolean;
  fetched?: number;
  inserted?: number;
  duplicates?: number;
  failed?: number;
  attachmentsStored?: number;
  invoicesAutoCreated?: number;
  invoicesNeedReview?: number;
  error?: string;
};

type IngestStats = {
  inserted: number;
  duplicates: number;
  failed: number;
  attachmentsStored: number;
  invoicesAutoCreated: number;
  invoicesNeedReview: number;
  /** Nieuwe wachtrij-rijen deze ronde, voor één samenvattende melding. */
  reviewIds: string[];
  /** Laagste UID van een mislukte (niet-duplicate) mail — cursor mag hier niet voorbij. */
  firstFailedUid: number | null;
};

/**
 * Verwerk geparseerde mails: opslaan, bijlagen, bedrag-extractie, auto-link,
 * auto-factuur. `mailboxUser` is het postvak waar ze zijn opgehaald — dat wordt
 * bij de mail vastgelegd, zodat de inbox er later op kan filteren in plaats van
 * het uit To/Cc te moeten raden.
 */
export async function ingestMails(mails: ParsedEmail[], mailboxUser?: string): Promise<IngestStats> {
  const s: IngestStats = {
    inserted: 0, duplicates: 0, failed: 0,
    attachmentsStored: 0, invoicesAutoCreated: 0, invoicesNeedReview: 0, reviewIds: [] as string[],
    firstFailedUid: null,
  };
  // Onze eigen verzendadressen — mail die HIERVANDAAN komt is een interne
  // melding of BCC-kopie (bv. accountaanvragen naar hi@) en hoort NIET in de
  // inbox-verwerking (anders klutter + risico op auto-inkoopfacturen uit onze
  // eigen offerte-/factuur-PDF's).
  const ownAddresses = new Set(
    [process.env.GMAIL_USER, process.env.GMAIL_PURCHASE_USER, process.env.GMAIL_MARKETING_USER, ...ALWAYS_BCC]
      .map((a) => a?.trim().toLowerCase())
      .filter(Boolean) as string[],
  );
  // Mail NAAR de inkoop-mailbox is (bijna) altijd een doorgestuurde/ontvangen
  // inkoopfactuur en moet verwerkt worden — óók als een collega 'm vanaf een
  // eigen adres (hi@) doorstuurt. Die override ontbrak, waardoor zulke facturen
  // stilletjes werden overgeslagen.
  const purchaseInbox = process.env.GMAIL_PURCHASE_USER?.trim().toLowerCase() || "";
  /**
   * Automatische rapporten die geen mens hoeft te lezen: ze komen dagelijks en
   * zouden de inbox vullen. DMARC-rapporten zijn XML voor machines; we halen ze
   * wel binnen (voor de historie) maar meteen als afgehandeld.
   */
  const STIL = /(^|[<@.])dmarcreport@microsoft\.com|noreply-dmarc-support@google\.com|dmarc[-.]?(report|rua|noreply)@/i;

  // Doorsturen naar Nick en Hans loopt parallel en wordt aan het eind afgewacht.
  const doorsturen: Promise<boolean>[] = [];
  for (const m of mails) {
    try {
      const staffReply = await recordExternalStaffReply(m, mailboxUser);
      const stil = !!m.fromEmail && STIL.test(m.fromEmail.trim().toLowerCase());
      const toPurchase =
        !!purchaseInbox && `${m.toEmail ?? ""} ${m.ccEmail ?? ""}`.toLowerCase().includes(purchaseInbox);
      if (!toPurchase && m.fromEmail && ownAddresses.has(m.fromEmail.trim().toLowerCase())) {
        s.duplicates++; // niet echt een duplicaat, maar telt als "overgeslagen"
        continue;
      }
      const [row] = await db
        .insert(emailInbox)
        .values({
          messageId: m.messageId,
          imapUid: m.imapUid,
          threadId: m.threadId,
          referencesHeader: m.referencesHeader,
          fromEmail: m.fromEmail,
          fromName: m.fromName,
          toEmail: m.toEmail,
          ccEmail: m.ccEmail,
          subject: m.subject,
          bodyText: m.bodyText,
          bodyHtml: m.bodyHtml,
          receivedAt: m.receivedAt,
          attachments: m.attachments.map((a) => ({
            filename: a.filename,
            size: a.size,
            contentType: a.contentType,
          })),
          status: stil || staffReply ? "archived" : "new",
          readAt: stil || staffReply ? new Date() : null,
          mailboxUser: mailboxUser?.trim().toLowerCase() ?? null,
        })
        .returning({ id: emailInbox.id });
      s.inserted++;
      // Alleen bij de eerste keer opslaan: een duplicaat komt hier nooit.
      if (row?.id && mailboxUser && shouldForward(m, mailboxUser, { stil, staffReply: !!staffReply })) {
        doorsturen.push(forwardInbound(m, mailboxUser, `${crmUrl()}/inbox/${row.id}`));
      }

      // Upload bijlagen naar Storage + categoriseer + bedrag-extractie
      if (m.attachments.length > 0 && row?.id) {
        try {
          const r = await storeMailAttachments({ emailId: row.id, mail: m });
          s.attachmentsStored += r.stored;

          const newAtts = await db
            .select()
            .from(mailAttachments)
            .where(eq(mailAttachments.emailId, row.id));
          for (const a of newAtts) {
            if (a.amountEur) continue;
            try {
              const amt = await extractAttachmentAmount({
                storagePath: a.storagePath,
                filename: a.filename,
                contentType: a.contentType ?? "",
              });
              if (amt != null) {
                await db
                  .update(mailAttachments)
                  .set({ amountEur: String(amt) })
                  .where(eq(mailAttachments.id, a.id));
              }
            } catch (e: any) {
              console.error(`Amount-extract fail voor ${a.filename}:`, e?.message);
            }
          }
        } catch (e: any) {
          console.error(`Attachment store fail voor ${m.subject}:`, e?.message);
        }
      }

      // Queue invoices before shipment-reference linking: an existing PO
      // reference must not hide a new supplier invoice from approval.
      if (row?.id && !staffReply) {
        try {
          const r = await tryAutoCreatePurchaseInvoice(row.id);
          s.invoicesAutoCreated += r.created;
          s.invoicesNeedReview += r.needsReview;
          s.reviewIds.push(...r.reviewIds);
          if (r.created === 0 && r.needsReview === 0) await autoLinkEmail(row.id);
        } catch (e: any) {
          console.error(`Auto-invoice fail voor ${m.subject}:`, e?.message);
        }
      }
    } catch (e: any) {
      // Drizzle wikkelt de Postgres-fout — code kan op e of e.cause zitten.
      const pgCode = e?.code ?? e?.cause?.code;
      if (pgCode === "23505") {
        s.duplicates++; // mail bestaat al (messageId-uniek)
      } else {
        // Eén kapotte mail mag de hele poll niet stoppen — log en ga door.
        // Onthoud de laagste mislukte UID zodat de cursor er niet voorbij schuift
        // (anders zou deze mail nooit meer opnieuw opgehaald worden).
        s.failed++;
        if (m.imapUid && (s.firstFailedUid === null || m.imapUid < s.firstFailedUid)) {
          s.firstFailedUid = m.imapUid;
        }
        console.error(`Mail overgeslagen (${m.messageId}):`, e?.cause?.message ?? e?.message ?? e);
      }
    }
  }
  if (doorsturen.length) {
    const ok = (await Promise.all(doorsturen)).filter(Boolean).length;
    console.log(`doorgestuurd naar Nick en Hans: ${ok}/${doorsturen.length}`);
  }
  return s;
}

/** Poll één Gmail-postvak en verwerk de nieuwe mail. */
async function pollOneMailbox(account: MailAccount): Promise<IngestStats & { fetched: number }> {
  const stateId = account.user;
  const stateRows = await db
    .select()
    .from(emailSyncState)
    .where(eq(emailSyncState.id, stateId))
    .limit(1);
  const sinceUid = stateRows[0]?.lastImapUid ?? 0;

  const { mails, maxUid } = await fetchNewMails(sinceUid, 100, account);
  const stats = await ingestMails(mails, account.user);

  // Schuif de cursor niet voorbij een mislukte mail, anders gaat die voorgoed
  // verloren. Reeds-verwerkte mails ervoor komen als duplicaat terug (geen schade).
  const cursorUid =
    stats.firstFailedUid != null ? Math.min(maxUid, stats.firstFailedUid - 1) : maxUid;

  await db
    .insert(emailSyncState)
    .values({ id: stateId, lastImapUid: cursorUid, lastPolledAt: new Date(), errorMessage: null })
    .onConflictDoUpdate({
      target: emailSyncState.id,
      set: { lastImapUid: cursorUid, lastPolledAt: new Date(), errorMessage: null, updatedAt: new Date() },
    });

  return { ...stats, fetched: mails.length };
}

/**
 * Wrap een belofte met een harde deadline. Serverless-functies hebben een
 * tijdslimiet (60s); als een IMAP-operatie ergens blijft hangen moet de poll
 * tóch netjes terugkeren i.p.v. de hele functie te laten time-outen (504).
 */
function withDeadline<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label}: time-out na ${Math.round(ms / 1000)}s`)),
      ms,
    );
  });
  return Promise.race([p, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Poll alle geconfigureerde postvakken. Een fout in één postvak stopt de andere
 * niet.
 *
 * `budgetMs` is het totaalbudget dat over de postvakken wordt verdeeld. De cron
 * mag ruim (die route staat op maxDuration 300); de knop op /inbox krap, want
 * die pagina heeft 60 seconden. Met een vast budget van 48s zou het derde
 * postvak nog maar 16s krijgen, en dat is te weinig voor een inhaalslag met
 * bijlagen.
 */
export async function runImapPoll(budgetTotaalMs = 48_000): Promise<ImapPollResult> {
  const totals = {
    fetched: 0, inserted: 0, duplicates: 0, failed: 0,
    attachmentsStored: 0, invoicesAutoCreated: 0, invoicesNeedReview: 0, reviewIds: [] as string[],
  };
  const errors: string[] = [];

  let accounts: MailAccount[];
  try {
    accounts = getMailAccounts();
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) };
  }

  const budgetMs = Math.floor(budgetTotaalMs / accounts.length);

  for (const account of accounts) {
    try {
      const r = await withDeadline(pollOneMailbox(account), budgetMs, account.user);
      totals.fetched += r.fetched;
      totals.inserted += r.inserted;
      totals.duplicates += r.duplicates;
      totals.failed += r.failed;
      totals.attachmentsStored += r.attachmentsStored;
      totals.invoicesAutoCreated += r.invoicesAutoCreated;
      totals.invoicesNeedReview += r.invoicesNeedReview;
      totals.reviewIds.push(...r.reviewIds);
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      errors.push(`${account.user}: ${msg}`);
      // Log de fout op de sync-rij van dít postvak; cursor blijft ongemoeid.
      await db
        .insert(emailSyncState)
        .values({ id: account.user, lastImapUid: 0, lastPolledAt: new Date(), errorMessage: msg })
        .onConflictDoUpdate({
          target: emailSyncState.id,
          set: { lastPolledAt: new Date(), errorMessage: msg, updatedAt: new Date() },
        })
        .catch(() => {});
    }
  }

  // Herkans facturen waarvan de AI-uitlezing technisch faalde (netwerkfout,
  // 5xx, timeout) — die bleven anders voorgoed op "niet gelezen" staan.
  // Best-effort en na het mailwerk, zodat het poll-budget voorgaat.
  try {
    const { retryFailedAiReads, recoverMissingInvoiceReviews } = await import("@/lib/auto-purchase-invoice");
    const recovered = await recoverMissingInvoiceReviews();
    totals.reviewIds.push(...recovered);
    totals.invoicesAutoCreated += recovered.length;
    const r = await retryFailedAiReads(1);
    if (r.geprobeerd > 0) console.log(`AI-herkansing: ${r.hersteld}/${r.geprobeerd} alsnog gelezen`);
  } catch (e) {
    console.error("AI-herkansing mislukt:", e instanceof Error ? e.message : e);
  }

  // Assistent opruimen: voorstellen bij mail waar al mee gehandeld is (gelezen,
  // gekoppeld, factuur gekeurd) hoeven niet meer op de lijst te staan.
  try {
    const { sluitAchterhaaldeVoorstellen } = await import("@/lib/assistant/achterhaald");
    const gesloten = await sluitAchterhaaldeVoorstellen();
    if (gesloten > 0) console.log(`assistent: ${gesloten} achterhaalde voorstellen gesloten`);
  } catch (e) {
    console.error("assistent opruimen mislukt:", e instanceof Error ? e.message : e);
  }

  // Eén melding per ronde over de nieuwe facturen — niet één per factuur, anders
  // levert een inhaalslag van twintig facturen twintig mails op.
  if (totals.reviewIds.length > 0) {
    try {
      const { notifyNewInvoiceReviews } = await import("@/lib/purchase-invoice-notify");
      await notifyNewInvoiceReviews(totals.reviewIds);
    } catch (e) {
      // Een mislukte melding mag de poll nooit laten falen: de facturen staan al
      // in de wachtrij en zijn zichtbaar op het dashboard.
      console.error("Melding inkoopfacturen mislukt:", e instanceof Error ? e.message : e);
    }
  }

  // Een klant die antwoordt op onze opvolgmail komt automatisch terug op
  // /opvolging, maar dat ziet niemand zonder die pagina te openen. Eén mail per
  // ronde met wie er reageerde en waarop. Faalt die melding, dan faalt de poll
  // niet: de reacties staan al in de inbox en op de opvolglijst.
  try {
    const { notifyFollowupReplies } = await import("@/lib/followup-reply-notify");
    const r = await notifyFollowupReplies();
    if (r.count > 0) console.log(`opvolging: ${r.count} reactie(s) gemeld (verstuurd: ${r.sent})`);
  } catch (e) {
    console.error("Melding klantreacties mislukt:", e instanceof Error ? e.message : e);
  }

  return {
    ok: errors.length === 0,
    ...totals,
    error: errors.length ? errors.join(" | ") : undefined,
  };
}
