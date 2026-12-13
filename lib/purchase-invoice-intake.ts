/**
 * De goedkeuringspoort voor binnenkomende inkoopfacturen.
 *
 * Kernregel: `purchase_orders` IS de administratie. Wat nog niet is goedgekeurd
 * staat daar niet in — het staat in `purchase_invoice_reviews` en telt dus
 * nergens mee (niet in projectkosten, niet op het dashboard, niet naar Holded).
 *
 * Dit bestand is de enige plek die uit een mail-bijlage een inkooporder maakt.
 * Vóór de poort deden drie routes dat elk net iets anders, met drie verschillende
 * referentie-opbouw en dus lekkende dubbelcontrole.
 *
 * Bewust géén `server-only`: de scripts in scripts/ moeten deze functies kunnen
 * aanroepen om de poort te testen zonder de hele app te starten.
 */
import { and, desc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";

import { readInvoiceWithAI, type AiInvoiceFields } from "@/lib/ai-invoice-extract";
import { db } from "@/lib/db";
import { zelfdeFactuurbedrag } from "@/lib/dubbele-facturen";
import {
  activities,
  emailInbox,
  mailAttachments,
  projectCosts,
  projects,
  properties,
  overheadSuppliers,
  overheadSupplierKey,
  purchaseInvoiceReviews,
  purchaseOrders,
  timeEntries,
  workers,
  type PurchaseInvoiceReview,
} from "@/lib/db/schema";
import { buildInvoicePdfAttachment, isExcelAttachment } from "@/lib/excel-to-pdf";
import { rateToEur } from "@/lib/fx";
import { evaluateInvoice, type Check, type InvoiceVerdict } from "@/lib/invoice-checks";
import { matchProject, type ProjectNeedle } from "@/lib/project-match";
import { matchWorkerByName, poExVatAssumingSpanishVat } from "@/lib/purchase-orders";
import { VerdelingFoutError, verdeelBedragen, verdeelOverWerven, verdelingFout } from "@/lib/verdeel-bedragen";
import { sendEmail } from "@/lib/email";
import { recordSentEmail } from "@/lib/sent-email";
import { copyMailAttachmentToPoBucket, downloadMailAttachmentBuffer } from "@/lib/storage";

/** Bijlagecategorieën die een te-betalen post kúnnen zijn. */
export const FINANCIAL_CATEGORIES = [
  "supplier-invoice",
  "freight-invoice",
  "agent-fee-china",
  "agent-fee-spain",
  "opex",
  "contractor",
] as const;

// Puur op de bestandsnaam en dus los te testen; hier doorgegeven zodat
// bestaande aanroepers dit pad houden.
export { isProformaOrQuote, isSpecificationAttachment } from "@/lib/invoice-attachment-kind";

/**
 * Bouw een nette referentie "Fabrieksnaam Factuurnummer" uit het mail-onderwerp.
 *
 * Agent-facturen (Allpack) hebben onderwerpen als:
 *   "PI +CI for PJ0050481-22044646 ,Factory:GEORGELIGHTING&ELECTRICITY"
 * → wordt "Georgelighting PJ0050481-22044646".
 *
 * Valt terug op de bestandsnaam als het onderwerp geen herkenbaar patroon
 * heeft, zodat leveranciers met een net factuurnummer in de bestandsnaam
 * (SHN, Hollandse Meesters, ...) ongewijzigd blijven. Handling-cost-facturen
 * krijgen een suffix zodat ze los van de goederenfactuur herkenbaar blijven.
 */
export function buildPurchaseReference(subject: string | null, filename: string): string {
  const subj = (subject ?? "").trim();
  // Factuurnummer: na "for " het eerste code-achtige token (bevat een cijfer).
  const numMatch = subj.match(/\bfor\s+([A-Za-z0-9][\w./-]*\d[\w./-]*)/i);
  // Fabriek: na "Factory:" tot komma/regeleinde.
  const facMatch = subj.match(/Factory\s*[:：]\s*([^,\n]+)/i);

  let base: string;
  if (numMatch) {
    const invoiceNo = numMatch[1].replace(/[.,;]+$/, "");
    const factory = facMatch ? cleanFactoryName(facMatch[1]) : "";
    base = factory ? `${factory} ${invoiceNo}` : invoiceNo;
  } else {
    // Nummer moet met een cijfer beginnen — voorkomt dat "factuur…" de
    // "FAC"-prefix triggert en "tuur" oplevert.
    const refMatch = filename.match(/(?:FAC[_-]?|Factura[_\s]*|Invoice[_\s]*)(\d[\w-]*)/i);
    base = refMatch?.[1] ?? filename.replace(/\.[a-z]+$/i, "");
  }

  // Handling-cost-factuur apart herkenbaar maken (zelfde order, eigen regel).
  if (/handling/i.test(filename)) base += " (handlingcost)";
  return base.trim();
}

/** Maak een fabrieksnaam leesbaar: drop "&…"-staart en Co./Ltd, en title-case. */
function cleanFactoryName(raw: string): string {
  let s = raw.split("&")[0].trim();
  s = s.replace(/[,\s]*\b(Co\.?,?\s*Ltd\.?|Limited|Inc\.?|Company|LLC)\b/gi, "").trim();
  s = s.replace(/\s{2,}/g, " ").replace(/[.,\s]+$/, "");
  return s.replace(/\S+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

/**
 * Bestaat deze factuur al als inkooporder? Vergelijkt NIET letterlijk op de
 * referentie: dezelfde factuur van Ferhaoui stond twee keer in de administratie
 * als "0011/2026" (handmatig ingevoerd) en "Ferhaoui Mohamed 0011/2026" (via de
 * mail), samen € 6.940,50 arbeid voor een factuur van € 3.800. Daarom drie
 * signalen, van hard naar zacht:
 *  1. exact dezelfde referentie;
 *  2. hetzelfde factuurnummer bij dezelfde leverancier (opmaak weggedacht) —
 *     "0011/2026" zit in "Ferhaoui Mohamed 0011/2026";
 *  3. dezelfde leverancier met exact hetzelfde bedrag.
 * Signaal 3 kan een terechte tweede factuur raken (een bouwer die twee weken
 * hetzelfde factureert), dus dat blijft een WAARSCHUWING in de wachtrij — het
 * blokkeert niets automatisch.
 */
export async function findExistingPurchaseOrder(args: {
  supplier: string | null;
  reference: string | null;
  invoiceNumber: string | null;
  total: number | null;
  /**
   * Signaal 3 (zelfde leverancier én bedrag) meenemen. Alleen voor de
   * WAARSCHUWING in de wachtrij — nooit voor de harde grens bij goedkeuren: een
   * bouwer die twee weken achter elkaar hetzelfde bedrag factureert zou dan
   * stilzwijgend geweigerd worden.
   */
  matchOnAmount?: boolean;
}): Promise<{ id: string; reference: string | null; reason: string } | null> {
  const norm = (v: string | null | undefined) => (v ?? "").replace(/[^0-9a-z]/gi, "").toLowerCase();

  // Zelfde nummer én zelfde bedrag is dezelfde factuur; zelfde nummer met een
  // ánder bedrag is een tweede document van dezelfde leverancier (Allpack
  // factureert handling apart onder hetzelfde nummer). Dat laatste mag nooit
  // stilzwijgend verdwijnen.
  const zelfdeFactuur = (kandidaatTotal: string | number | null | undefined) =>
    zelfdeFactuurbedrag(kandidaatTotal != null ? Number(kandidaatTotal) : null, args.total);

  if (args.reference) {
    const exact = await db.query.purchaseOrders.findFirst({
      where: eq(purchaseOrders.reference, args.reference),
      columns: { id: true, reference: true, total: true },
    });
    if (exact && zelfdeFactuur(exact.total)) {
      return { id: exact.id, reference: exact.reference, reason: "zelfde referentie" };
    }
  }

  const leverancier = norm(args.supplier);
  if (!leverancier) return null;
  // Kandidaten van deze leverancier ophalen en in code vergelijken: de
  // normalisatie (streepjes, spaties, hoofdletters) is in SQL niet te doen
  // zonder functie-index, en het gaat om een handvol rijen per leverancier.
  const kandidaten = await db
    .select({
      id: purchaseOrders.id,
      reference: purchaseOrders.reference,
      supplier: purchaseOrders.supplier,
      total: purchaseOrders.total,
      orderDate: purchaseOrders.orderDate,
    })
    .from(purchaseOrders)
    .where(sql`lower(regexp_replace(${purchaseOrders.supplier}, '[^0-9a-zA-Z]', '', 'g')) = ${leverancier}`);

  const nummer = norm(args.invoiceNumber);
  // Korte nummers als heel woord vergelijken. Wilhelmus factureert "0-01" t/m
  // "0-05"; genormaliseerd is dat "001" — drie tekens, dus de bevat-regel
  // hieronder sloeg hem over en factuur N° 3 kwam twee keer in de administratie.
  // Woord-voor-woord kijken vangt zowel "Wilhelmus Mark Strijks 0-04" als een
  // gesplitste referentie ("Wilhelmus 0-04 — Showroom"), zónder dat "0-04" op
  // "1004" aanslaat zoals een kale bevat-regel zou doen.
  const woord = (args.invoiceNumber ?? "").trim().toLowerCase();
  if (woord.length >= 2) {
    for (const k of kandidaten) {
      const ref = (k.reference ?? "").trim().toLowerCase();
      const woorden = ref.split(/[\s,;]+/).map((w) => w.replace(/[.,;:]+$/, ""));
      if ((ref === woord || woorden.includes(woord)) && zelfdeFactuur(k.total)) {
        return { id: k.id, reference: k.reference, reason: `zelfde factuurnummer (${args.invoiceNumber})` };
      }
    }
  }
  if (nummer.length >= 4) {
    for (const k of kandidaten) {
      const ref = norm(k.reference);
      if (ref && (ref.includes(nummer) || nummer.includes(ref)) && zelfdeFactuur(k.total)) {
        return { id: k.id, reference: k.reference, reason: `zelfde factuurnummer (${args.invoiceNumber})` };
      }
    }
  }

  if (args.matchOnAmount && args.total != null && args.total !== 0) {
    for (const k of kandidaten) {
      if (Math.abs(Number(k.total ?? 0) - args.total) < 0.02) {
        return { id: k.id, reference: k.reference, reason: "zelfde leverancier en bedrag" };
      }
    }
  }
  return null;
}


/** Staat deze leverancier op de lijst met vaste lasten (energie, telefonie, …)? */
export async function isOverheadSupplier(supplier: string | null): Promise<boolean> {
  if (!supplier?.trim()) return false;
  const key = overheadSupplierKey(supplier);
  if (!key) return false;
  const rij = await db.query.overheadSuppliers.findFirst({
    where: eq(overheadSuppliers.supplierKey, key),
    columns: { id: true },
  });
  return !!rij;
}

/** Zet een leverancier op die lijst — gebeurt bij goedkeuren als "algemene kosten". */
export async function markOverheadSupplier(args: {
  supplier: string;
  taxId?: string | null;
  userId: string | null;
}): Promise<void> {
  const key = overheadSupplierKey(args.supplier);
  if (!key) return;
  await db
    .insert(overheadSuppliers)
    .values({
      supplierKey: key,
      supplierName: args.supplier.trim(),
      taxId: args.taxId ?? null,
      createdBy: args.userId,
    })
    .onConflictDoNothing();
}

/* ─────────────────────────── voorstel opbouwen ─────────────────────────── */

export type ProposalLine = {
  projectId: string | null;
  projectHint: string | null;
  description: string | null;
  hours: number | null;
  amount: number | null;
};

export type InvoiceProposal = {
  emailId: string;
  attachmentId: string;
  supplier: string | null;
  reference: string;
  /** In EUR. */
  total: number | null;
  subtotal: number | null;
  currency: string | null;
  totalOriginal: number | null;
  fxRate: number | null;
  invoiceDate: string | null;
  projectId: string | null;
  kind: "labor" | "material" | null;
  hours: number | null;
  /** Gevuld als de uren zijn terugberekend uit het bedrag i.p.v. van de factuur gelezen. */
  hoursDerivedFrom: string | null;
  lines: ProposalLine[];
  fields: AiInvoiceFields | null;
  verdict: InvoiceVerdict;
  supplierEmail: string | null;
  supplierEmailSource: string | null;
  duplicateOfPoId: string | null;
  aiModel: string | null;
  aiPromptVersion: number | null;
};

async function loadProjectNeedles(): Promise<ProjectNeedle[]> {
  return db
    .select({
      id: projects.id,
      name: projects.name,
      code: projects.code,
      siteAlias: projects.siteAlias,
      propTitle: properties.title,
      propRef: properties.reference,
      propLoc: properties.location,
    })
    .from(projects)
    .leftJoin(properties, eq(projects.propertyId, properties.id))
    .where(ne(projects.status, "archived"));
}

/**
 * Leest één factuurbijlage uit en bouwt het voorstel: wat de inkooporder zou
 * worden, plus het oordeel of de factuur compleet is.
 *
 * Faalt de uitlezing, dan levert dit nog steeds een voorstel op — met het
 * oordeel "onleesbaar". Een factuur mag nooit verdwijnen omdat de AI hikte.
 */
export async function buildInvoiceProposal(args: {
  emailId: string;
  attachmentId: string;
}): Promise<InvoiceProposal | null> {
  const att = await db.query.mailAttachments.findFirst({ where: eq(mailAttachments.id, args.attachmentId) });
  const mail = await db.query.emailInbox.findFirst({ where: eq(emailInbox.id, args.emailId) });
  if (!att || !mail) return null;

  const read = await readInvoiceWithAI({
    storagePath: att.storagePath,
    filename: att.filename,
    contentType: att.contentType ?? "application/pdf",
  });
  const f = read.ok ? read.fields : null;

  // Valuta: alles wordt in EUR opgeslagen.
  const detected = (f?.currency ?? "EUR").toUpperCase();
  let total = f?.total ?? (att.amountEur != null ? Number(att.amountEur) : null);
  let subtotal = f?.subtotal ?? null;
  let fxRate: number | null = null;
  let totalOriginal: number | null = null;
  if (detected !== "EUR" && f?.total != null && f.total > 0) {
    fxRate = await rateToEur(detected);
    totalOriginal = f.total;
    total = Math.round(f.total * fxRate * 100) / 100;
    if (subtotal != null) subtotal = Math.round(subtotal * fxRate * 100) / 100;
  }

  const supplier = f?.supplierLegalName ?? f?.supplier ?? att.supplierTag ?? null;
  const reference = f?.invoiceNumber
    ? `${supplier ?? att.supplierTag ?? ""} ${f.invoiceNumber}`.replace(/\s+/g, " ").trim()
    : buildPurchaseReference(mail.subject, att.filename);

  // Projectherkenning op hint én omschrijving; per regel als de factuur over
  // meerdere werven loopt (weekfacturen van onderaannemers).
  const needles = await loadProjectNeedles();
  const wholeText = [f?.projectHint, f?.descriptionText].filter(Boolean).join(" · ");
  const wholeMatch = matchProject(wholeText, needles);
  const lines: ProposalLine[] = (f?.lines ?? []).map((l) => {
    const m = matchProject([l.projectHint, l.description].filter(Boolean).join(" · "), needles);
    return {
      projectId: m.kind === "match" ? m.projectId : null,
      projectHint: l.projectHint,
      description: l.description,
      hours: l.hours,
      amount: l.amount,
    };
  });
  // Eén werf op de hele factuur → geen regels nodig.
  const distinctProjects = new Set(lines.map((l) => l.projectId).filter(Boolean));
  const projectId = wholeMatch.kind === "match" ? wholeMatch.projectId : null;

  // Dubbelcontrole: bestaat deze factuur al als inkooporder?
  const dup = await findExistingPurchaseOrder({
    supplier,
    reference,
    invoiceNumber: f?.invoiceNumber ?? null,
    total,
    matchOnAmount: true,
  });

  // Stuurt een bouwer alleen een totaalbedrag? Reken de uren terug met het
  // bekende uurtarief — anders staat er een urenregel van "1 post" op het
  // project en klopt het uurtarief niet.
  const kind = f?.isLabor === true ? "labor" : f?.isLabor === false ? "material" : null;
  let hours = f?.hours ?? null;
  let hoursDerivedFrom: string | null = null;
  const exBtw = subtotal ?? total;
  if (kind === "labor" && (hours == null || hours <= 0) && exBtw != null && exBtw > 0) {
    const tarief = await guessHourlyRate(supplier);
    if (tarief) {
      hours = Math.round((exBtw / tarief.rate) * 100) / 100;
      hoursDerivedFrom = `${hours} uur afgeleid uit €${exBtw.toFixed(2)} ÷ €${tarief.rate.toFixed(2)}/uur (${tarief.source})`;
    }
  }

  const isOverhead = await isOverheadSupplier(supplier);
  const verdict = evaluateInvoice(read, {
    projectMatched: !!projectId || distinctProjects.size > 0,
    overhead: isOverhead,
    knownIbans: f?.supplierTaxId ? await knownIbansFor(f.supplierTaxId) : [],
    duplicateOf: dup?.id ?? null,
  });

  return {
    emailId: args.emailId,
    attachmentId: args.attachmentId,
    supplier,
    reference,
    total,
    subtotal,
    currency: detected,
    totalOriginal,
    fxRate,
    invoiceDate: f?.invoiceDate ?? null,
    projectId,
    kind,
    hours,
    hoursDerivedFrom,
    lines: distinctProjects.size > 1 ? lines : [],
    fields: f,
    verdict,
    supplierEmail: f?.supplierEmail ?? null,
    supplierEmailSource: f?.supplierEmail ? "invoice" : null,
    duplicateOfPoId: dup?.id ?? null,
    aiModel: read.ok ? read.model : null,
    aiPromptVersion: read.ok ? read.promptVersion : null,
  };
}

/**
 * Grenzen waarbinnen een bedrag een gelóófwaardig uurtarief is. Nodig omdat een
 * factuur zónder urenopgave in dit systeem als "1 post" wordt geboekt met het
 * hele factuurbedrag als tarief — zie de conventie bij time_entries. Zouden we
 * dat als uurtarief overnemen, dan rekent de terugrekening altijd 1 uur uit.
 */
const MIN_UURTARIEF = 8;
const MAX_UURTARIEF = 150;

/**
 * Uurtarief van deze bouwer, om uren terug te rekenen als de factuur alleen een
 * totaalbedrag noemt. Eerst het vastgelegde kostentarief van de arbeider, anders
 * wat er de vorige keer voor dezelfde leverancier is geboekt.
 */
export async function guessHourlyRate(
  supplier: string | null,
): Promise<{ rate: number; source: string } | null> {
  const sup = (supplier ?? "").trim().toLowerCase();
  if (sup.length < 4) return null;

  // Naam-match arbeider ↔ leverancier: bevat-elkaar, zoals bij het koppelen van
  // een weekfactuur ("Zerghini Abdelmjid" ↔ arbeider "Abdelmjid").
  const alleWorkers = await db
    .select({ name: workers.name, rate: workers.hourlyCostEur })
    .from(workers)
    .where(eq(workers.active, true));
  const treffers = alleWorkers.filter((w) => {
    const n = w.name.trim().toLowerCase();
    const tarief = Number(w.rate);
    return (
      n.length >= 4 &&
      (sup.includes(n) || n.includes(sup)) &&
      tarief >= MIN_UURTARIEF &&
      tarief <= MAX_UURTARIEF
    );
  });
  if (treffers.length === 1) {
    return { rate: Number(treffers[0].rate), source: `tarief van ${treffers[0].name}` };
  }

  // Anders: het laatst geboekte tarief voor deze leverancier. Alleen regels met
  // écht getelde uren en een plausibel tarief — een "1 post"-regel zegt niets
  // over het uurtarief.
  const [laatste] = await db
    .select({ rate: timeEntries.hourlyCostEur, date: timeEntries.date, hours: timeEntries.hours })
    .from(timeEntries)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, timeEntries.purchaseOrderId))
    .where(
      sql`lower(${purchaseOrders.supplier}) = ${sup}
        and ${timeEntries.hours}::numeric > 1
        and ${timeEntries.hourlyCostEur}::numeric between ${MIN_UURTARIEF} and ${MAX_UURTARIEF}`,
    )
    .orderBy(desc(timeEntries.date))
    .limit(1);
  if (laatste) {
    return { rate: Number(laatste.rate), source: `vorige factuur (${laatste.date})` };
  }
  return null;
}

/** IBAN's die deze leverancier eerder gebruikte — een afwijking is een fraudesignaal. */
async function knownIbansFor(taxId: string): Promise<string[]> {
  const rows = await db
    .select({ fields: purchaseInvoiceReviews.aiFields })
    .from(purchaseInvoiceReviews)
    .where(and(eq(purchaseInvoiceReviews.status, "approved"), isNotNull(purchaseInvoiceReviews.aiFields)))
    .limit(200);
  const wanted = taxId.toUpperCase().replace(/[^0-9A-Z]/g, "");
  const out = new Set<string>();
  for (const r of rows) {
    const f = r.fields as AiInvoiceFields | null;
    if (!f?.iban || !f.supplierTaxId) continue;
    if (f.supplierTaxId.toUpperCase().replace(/[^0-9A-Z]/g, "") === wanted) out.add(f.iban);
  }
  return [...out];
}

/* ─────────────────────────── wachtrij vullen ─────────────────────────── */

/**
 * Zet het voorstel in de wachtrij. Idempotent dankzij de unieke index op de
 * bijlage: de mailpoll draait elke 15 minuten en mag geen dubbele rijen maken.
 * Een al beoordeelde factuur wordt nooit overschreven.
 */
export async function upsertInvoiceReview(p: InvoiceProposal, source: "auto" | "manual" = "auto"): Promise<string> {
  const values = {
    emailId: p.emailId,
    mailAttachmentId: p.attachmentId,
    source,
    proposedSupplier: p.supplier,
    proposedReference: p.reference,
    proposedTotal: p.total != null ? p.total.toFixed(2) : null,
    proposedSubtotal: p.subtotal != null ? p.subtotal.toFixed(2) : null,
    proposedCurrency: p.currency,
    proposedTotalOriginal: p.totalOriginal != null ? p.totalOriginal.toFixed(2) : null,
    fxRate: p.fxRate != null ? String(p.fxRate) : null,
    proposedInvoiceDate: p.invoiceDate,
    suggestedProjectId: p.projectId,
    suggestedKind: p.kind,
    suggestedHours: p.hours != null ? String(p.hours) : null,
    aiFields: p.fields as unknown,
    aiReadOk: p.verdict.readOk,
    // Foutcode mét technische toelichting — anders valt achteraf niet meer te
    // achterhalen wáárom een uitlezing faalde (statuscode, fetch-oorzaak).
    aiError: p.verdict.readError
      ? [p.verdict.readError as string, p.verdict.readDetail].filter(Boolean).join(": ").slice(0, 500)
      : null,
    aiModel: p.aiModel,
    aiPromptVersion: p.aiPromptVersion,
    aiCheckedAt: new Date(),
    verdict: p.verdict.status,
    findings: [
      ...p.verdict.checks,
      ...(p.hoursDerivedFrom
        ? [
            {
              key: "hours_derived",
              label: p.hoursDerivedFrom,
              severity: "warning" as const,
              ok: false,
              internal: true,
              es: "",
            },
          ]
        : []),
    ] as unknown,
    duplicateOfPoId: p.duplicateOfPoId,
    supplierEmail: p.supplierEmail,
    supplierEmailSource: p.supplierEmailSource,
    updatedAt: new Date(),
  };
  const [row] = await db
    .insert(purchaseInvoiceReviews)
    .values(values)
    .onConflictDoUpdate({
      target: purchaseInvoiceReviews.mailAttachmentId,
      set: values,
      // Nooit een al genomen besluit overschrijven.
      setWhere: eq(purchaseInvoiceReviews.status, "pending"),
    })
    .returning({ id: purchaseInvoiceReviews.id });
  if (row) {
    await supersedePendingDuplicate(row.id);
    return row.id;
  }
  const bestaand = await db.query.purchaseInvoiceReviews.findFirst({
    where: eq(purchaseInvoiceReviews.mailAttachmentId, p.attachmentId),
    columns: { id: true },
  });
  return bestaand!.id;
}

/**
 * Staat dezelfde factuur al te wachten? Dan hoort er maar één kaart in de
 * wachtrij te staan.
 *
 * Nodig omdat de dubbelcontrole tot nu toe alleen naar `purchase_orders` keek:
 * twee nog niet goedgekeurde kaarten zagen elkaar niet. Een doorgestuurde mail
 * ("Fwd: factura … nummer 3") leverde zo een tweede kaart voor factuur N° 3 op
 * die al geboekt was — en de eerste die je goedkeurt lijkt gewoon te kloppen.
 *
 * Zelfde leverancier én zelfde factuurnummer is per definitie dezelfde factuur.
 * De oudste kaart blijft staan; de nieuwe gaat op `superseded` — niet weg, wel
 * uit de wachtrij, met een spoor in het logboek.
 */
async function supersedePendingDuplicate(reviewId: string): Promise<void> {
  const nieuw = await db.query.purchaseInvoiceReviews.findFirst({
    where: eq(purchaseInvoiceReviews.id, reviewId),
  });
  if (!nieuw || nieuw.status !== "pending") return;
  const nummer = (nieuw.aiFields as AiInvoiceFields | null)?.invoiceNumber?.trim();
  if (!nummer || nummer.length < 2) return;

  const norm = (v: string | null | undefined) => (v ?? "").replace(/[^0-9a-z]/gi, "").toLowerCase();
  const leverancier = norm(nieuw.proposedSupplier);
  if (!leverancier) return;

  const wachtenden = await db
    .select()
    .from(purchaseInvoiceReviews)
    .where(and(eq(purchaseInvoiceReviews.status, "pending"), ne(purchaseInvoiceReviews.id, reviewId)));

  const tweeling = wachtenden.find(
    (r) =>
      norm(r.proposedSupplier) === leverancier &&
      norm((r.aiFields as AiInvoiceFields | null)?.invoiceNumber) === norm(nummer) &&
      r.createdAt <= nieuw.createdAt &&
      // Zelfde nummer is niet genoeg: Allpack stuurt de handling-nota onder
      // hetzelfde factuurnummer als de goederen. Verschilt het bedrag, dan zijn
      // het twee documenten en moeten ze allebei blijven staan.
      zelfdeFactuurbedrag(
        r.proposedTotal != null ? Number(r.proposedTotal) : null,
        nieuw.proposedTotal != null ? Number(nieuw.proposedTotal) : null,
      ),
  );
  if (!tweeling) return;

  await db
    .update(purchaseInvoiceReviews)
    .set({
      status: "superseded",
      decisionNote: `dubbel-van:${tweeling.id}`,
      decidedAt: new Date(),
      decidedVia: "app",
      updatedAt: new Date(),
    })
    .where(and(eq(purchaseInvoiceReviews.id, reviewId), eq(purchaseInvoiceReviews.status, "pending")));

  await db.insert(activities).values({
    type: "note",
    subject: `Dezelfde factuur stond al klaar: ${nieuw.proposedSupplier ?? ""} ${nummer}`.trim(),
    body:
      `Deze bijlage levert factuurnummer ${nummer} van ${nieuw.proposedSupplier ?? "onbekende leverancier"} op, ` +
      `en die staat al ter beoordeling als "${tweeling.proposedReference ?? tweeling.id}". ` +
      `De nieuwe kaart is uit de wachtrij gehaald zodat dezelfde factuur niet twee keer geboekt kan worden.`,
  });
}

/* ─────────────────────────── goedkeuren ─────────────────────────── */

export type ApprovalOverrides = {
  supplier?: string | null;
  reference?: string | null;
  total?: number | null;
  subtotal?: number | null;
  projectId?: string | null;
  kind?: "labor" | "material" | null;
  hours?: number | null;
  /** Uren staan al via het portaal op het project — geen nieuwe urenregel maken. */
  hoursAlreadyLogged?: boolean;
  /** Verdeling over meerdere werven; overschrijft `projectId` als 'ie gevuld is. */
  split?: { projectId: string; hours?: number | null; amount?: number | null }[];
  /**
   * Losse kostenposten op de factuur (transport, reiskosten), bedrag ex btw.
   * Ze gaan van het factuurbedrag af vóór de uren worden verdeeld, en komen als
   * kostenregel op dezelfde werven — naar rato van de uren.
   */
  extras?: { label: string; amount: number }[];
  /**
   * Urenregels per dag en werf uit een urenstaat (autopilot, lib/autopilot/
   * labor-invoices.ts). Vervangt de ene regel per werf: de verdeling volgt
   * hieruit en elke regel komt met zijn eigen datum, persoon en tarief op de
   * inkooporder. De sluitcontrole geldt gewoon — samen moeten ze de factuur zijn.
   */
  timeEntries?: { projectId: string; date: string; hours: number; workerId: string; workerName: string; hourlyCostEur: number; paymentMethod: "cash" | "invoice"; note: string }[];
  /**
   * Vaste last (energie, telefonie, verzekering): hoort bij geen project. Zet de
   * leverancier op de overhead-lijst, zodat de volgende factuur van dezelfde
   * partij niet opnieuw om een werfreferentie vraagt.
   */
  overhead?: boolean;
};

/**
 * Keurt goed en maakt DE inkooporder. Claimt de review eerst atomair, zodat
 * dubbelklikken of twee openstaande tabbladen nooit twee inkooporders opleveren.
 */
export async function approveInvoiceReview(args: {
  reviewId: string;
  overrides?: ApprovalOverrides;
  userId: string | null;
  via: "app" | "mail" | "agent";
}): Promise<{ purchaseOrderId: string | null; reason?: string }> {
  const candidate = await db.query.purchaseInvoiceReviews.findFirst({ where: eq(purchaseInvoiceReviews.id, args.reviewId) });
  if ((candidate?.aiFields as { documentType?: string } | null)?.documentType === "timesheet")
    throw new Error("Dit is een urenstaat. Verwerk deze via de urenstaatcontrole, niet als inkoopfactuur.");
  const candidateKind = args.overrides?.kind ?? (candidate?.suggestedKind as "labor" | "material" | null);
  if (candidate && candidateKind === "labor") {
    const siblings = await db.select({ id: purchaseInvoiceReviews.id, status: purchaseInvoiceReviews.status, aiFields: purchaseInvoiceReviews.aiFields })
      .from(purchaseInvoiceReviews).where(eq(purchaseInvoiceReviews.emailId, candidate.emailId));
    if (siblings.some((r) => r.id !== candidate.id && r.status === "pending" && (r.aiFields as { documentType?: string } | null)?.documentType === "timesheet"))
      throw new Error("Keur eerst de Excel-urenstaat uit dezelfde mail goed. Zo worden de uren niet dubbel geboekt.");
  }
  const claimed = await db
    .update(purchaseInvoiceReviews)
    .set({
      status: "approved",
      decidedBy: args.userId,
      decidedAt: new Date(),
      decidedVia: args.via,
      updatedAt: new Date(),
    })
    .where(and(eq(purchaseInvoiceReviews.id, args.reviewId), eq(purchaseInvoiceReviews.status, "pending")))
    .returning();
  const review = claimed[0];
  if (!review) return { purchaseOrderId: null, reason: "al-afgehandeld" };

  const o = args.overrides ?? {};
  const sameMailReviews = await db.select({ id: purchaseInvoiceReviews.id, status: purchaseInvoiceReviews.status, aiFields: purchaseInvoiceReviews.aiFields })
    .from(purchaseInvoiceReviews).where(eq(purchaseInvoiceReviews.emailId, review.emailId));
  const approvedTimesheetIds = sameMailReviews.filter((r) => r.id !== review.id && r.status === "approved" && (r.aiFields as { documentType?: string } | null)?.documentType === "timesheet").map((r) => r.id);
  const hasApprovedTimesheet = approvedTimesheetIds.length > 0;
  const supplier = (o.supplier ?? review.proposedSupplier ?? "Onbekende leverancier").trim();
  const reference = (o.reference ?? review.proposedReference ?? "").trim() || null;
  const total = o.total ?? (review.proposedTotal != null ? Number(review.proposedTotal) : 0);
  const subtotal = o.subtotal ?? (review.proposedSubtotal != null ? Number(review.proposedSubtotal) : null);

  // Dubbelcontrole als harde grens: bestaat deze factuur al, dan koppelen we de
  // mail aan die inkooporder in plaats van een tweede aan te maken. Kijkt door de
  // opmaak van de referentie heen — zie findExistingPurchaseOrder.
  {
    const bestaand = await findExistingPurchaseOrder({
      supplier,
      reference,
      invoiceNumber: (review.aiFields as AiInvoiceFields | null)?.invoiceNumber ?? null,
      total,
    });
    if (bestaand) {
      await db
        .update(purchaseInvoiceReviews)
        .set({ status: "superseded", purchaseOrderId: bestaand.id, updatedAt: new Date() })
        .where(eq(purchaseInvoiceReviews.id, review.id));
      await db
        .update(emailInbox)
        .set({ linkedPurchaseOrderId: bestaand.id, status: "linked", updatedAt: new Date() })
        .where(eq(emailInbox.id, review.emailId));
      return { purchaseOrderId: bestaand.id, reason: "bestond-al" };
    }
  }

  const att = await db.query.mailAttachments.findFirst({ where: eq(mailAttachments.id, review.mailAttachmentId) });
  const mail = await db.query.emailInbox.findFirst({ where: eq(emailInbox.id, review.emailId) });

  // Twee documenten onder één factuurnummer (goederen + handling) krijgen
  // anders twee regels met exact dezelfde naam op de werf. De leverancier zegt
  // zelf welke het is: zijn bestandsnaam bevat "handling costs".
  const isHandling = /handling/i.test(att?.filename ?? "");
  const referenceMetSoort =
    reference && isHandling && !/handling/i.test(reference) ? `${reference} — handling` : reference;

  // Bijlagen naar de inkoop-bucket (pas nu — een afgekeurde factuur laat geen
  // sporen achter in de administratie).
  const poAttachments: { name: string; path: string; size?: number; uploadedAt?: string }[] = [];
  if (att) {
    const copied = await copyMailAttachmentToPoBucket({ mailStoragePath: att.storagePath, filename: att.filename, sizeBytes: att.sizeBytes });
    if (copied) poAttachments.push({ ...copied, uploadedAt: new Date().toISOString() });
    if (isExcelAttachment(att.filename, att.contentType ?? "")) {
      try {
        const xbuf = await downloadMailAttachmentBuffer(att.storagePath);
        const pdf = xbuf ? await buildInvoicePdfAttachment(xbuf, att.filename) : null;
        if (pdf) poAttachments.push(pdf);
      } catch (e) {
        console.error("Excel→PDF mislukt:", e instanceof Error ? e.message : e);
      }
    }
  }

  // Specificaties (urenverantwoording, pakbon) die als "bijlage bij deze
  // factuur" zijn gemarkeerd: hun PDF komt mee op dezelfde inkooporder.
  const bijlagen = await bijlageReviewsVoor(review);
  for (const b of bijlagen) {
    const ba = await db.query.mailAttachments.findFirst({ where: eq(mailAttachments.id, b.mailAttachmentId) });
    if (!ba) continue;
    const copied = await copyMailAttachmentToPoBucket({ mailStoragePath: ba.storagePath, filename: ba.filename, sizeBytes: ba.sizeBytes });
    if (copied) poAttachments.push({ ...copied, uploadedAt: new Date().toISOString() });
  }
  // Approved hours spreadsheets remain attached to the invoice's audit trail.
  for (const siblingId of approvedTimesheetIds) {
    const sibling = await db.query.purchaseInvoiceReviews.findFirst({ where: eq(purchaseInvoiceReviews.id, siblingId) });
    const sheetAttachment = sibling ? await db.query.mailAttachments.findFirst({ where: eq(mailAttachments.id, sibling.mailAttachmentId) }) : null;
    if (!sheetAttachment) continue;
    const copied = await copyMailAttachmentToPoBucket({ mailStoragePath: sheetAttachment.storagePath, filename: sheetAttachment.filename, sizeBytes: sheetAttachment.sizeBytes });
    if (copied) poAttachments.push({ ...copied, uploadedAt: new Date().toISOString() });
    if (isExcelAttachment(sheetAttachment.filename, sheetAttachment.contentType ?? "")) {
      try {
        const xbuf = await downloadMailAttachmentBuffer(sheetAttachment.storagePath);
        const pdf = xbuf ? await buildInvoicePdfAttachment(xbuf, sheetAttachment.filename) : null;
        if (pdf) poAttachments.push(pdf);
      } catch (e) {
        console.error("Excel-urenstaat→PDF mislukt:", e instanceof Error ? e.message : e);
      }
    }
  }

  // "Algemene kosten" aangevinkt: onthouden voor de volgende keer. Bewust vóór
  // de inkooporder, zodat het ook klopt als de rest hierna misgaat.
  if (o.overhead) {
    await markOverheadSupplier({
      supplier,
      taxId: (review.aiFields as AiInvoiceFields | null)?.supplierTaxId ?? null,
      userId: args.userId,
    });
  }

  const kind = o.kind ?? (review.suggestedKind as "labor" | "material" | null);
  // Bij een urenfactuur de arbeider erbij zoeken, zodat de uren onder zijn naam
  // op zijn ploegpagina staan en niet als losse tekst.
  const werker =
    kind === "labor"
      ? matchWorkerByName(
          supplier,
          await db
            .select({
              id: workers.id,
              name: workers.name,
              defaultPaymentMethod: workers.defaultPaymentMethod,
              hourlyCostEur: workers.hourlyCostEur,
            })
            .from(workers),
        )
      : null;
  const detail = kind === "labor" && o.timeEntries?.length ? o.timeEntries : null;
  const split = detail
    ? [...detail.reduce((m, e) => {
        const d = m.get(e.projectId) ?? { projectId: e.projectId, hours: 0, amount: 0 };
        d.hours = Math.round((d.hours + e.hours) * 100) / 100;
        d.amount = Math.round((d.amount + e.hours * e.hourlyCostEur) * 100) / 100;
        return m.set(e.projectId, d);
      }, new Map<string, { projectId: string; hours: number; amount: number }>()).values()]
    : o.split?.length ? o.split : null;
  const projectId = split ? null : (o.projectId ?? review.suggestedProjectId);

  // Kosten op de juiste plek zetten.
  const ex = poExVatAssumingSpanishVat({ subtotal, total, tax: null, items: [] });
  // Transport en reiskosten eerst van de factuur af: de uren (of het
  // materiaal) krijgen wat er overblijft, de extra posten gaan er daarna naar
  // rato van de uren overheen. Zo staat bij Wilhelmus 0-14 de € 180 reiskosten
  // op dezelfde twee werven als zijn uren, en niet op een regel zonder werf.
  const extras = (o.extras ?? []).filter((x) => x.amount > 0);
  const extraTotaal = Math.round(extras.reduce((s, x) => s + x.amount, 0) * 100) / 100;
  if (extraTotaal > ex.amount + 0.01) {
    await db
      .update(purchaseInvoiceReviews)
      .set({ status: "pending", decidedBy: null, decidedAt: null, decidedVia: null, updatedAt: new Date() })
      .where(eq(purchaseInvoiceReviews.id, review.id));
    throw new VerdelingFoutError(
      `De extra kosten (€ ${extraTotaal.toFixed(2).replace(".", ",")}) zijn meer dan de factuur ex btw (€ ${ex.amount.toFixed(2).replace(".", ",")}).`,
    );
  }
  const basis = Math.round((ex.amount - extraTotaal) * 100) / 100;
  const ruw = split ?? (projectId ? [{ projectId, hours: o.hours ?? null, amount: basis }] : []);

  // Een verdeling kan nooit méér kosten dan de factuur ex btw waard is. Bij
  // Wilhelmus 0-05 telden de ingevulde bedragen op tot € 1.061,78 — het totaal
  // INCLUSIEF btw — en stond er dus 21% te veel arbeidskost op drie werven.
  // De verhouding tussen de delen blijft; alleen de schaal gaat terug naar het
  // bedrag ex btw. Btw is geen kostprijs.
  // Ontbrekende bedragen aanvullen en het geheel binnen de factuur houden —
  // zie lib/verdeel-bedragen.ts voor de regel en de tests.
  // Staat de leverancier als arbeider in de ploeg, dan is zijn uurtarief bekend
  // en volgt het bedrag per werf uit uren × tarief. Zo hoef je bij het
  // goedkeuren alleen de uren per werf in te vullen.
  const verdelingen = verdeelBedragen(ruw, basis, werker?.hourlyCostEur != null ? Number(werker.hourlyCostEur) : null);
  const extraDelen = extras.flatMap((x) =>
    verdeelOverWerven(verdelingen, x.amount).map((d) => ({ projectId: d.projectId, amount: d.amount, label: x.label })),
  );
  const somDelen = ruw.reduce((s, d) => s + (d.amount ?? 0), 0);
  if (somDelen > basis + 0.01) {
    console.warn(
      `[inkoop] verdeling van ${reference ?? supplier} telde op tot ${somDelen.toFixed(2)} terwijl de factuur ${ex.amount.toFixed(2)} ex btw is — teruggeschaald`,
    );
  }

  // Harde grens: wat er op de werven komt, is precies de factuur ex btw. Bij
  // Pieter Hoogendijk 260074 stond een urenfactuur van € 2.255 op geen enkele
  // werf, en bij 260076 alleen zijn eigen uren (€ 1.260 van € 2.020) — de tweede
  // man en het vervoer waren weg. Dan liever niet goedkeuren en het zeggen.
  const fout = verdelingFout({
    kind,
    verdelingen: [...verdelingen, ...extraDelen],
    exBtw: ex.amount,
    vrijgesteld: !!o.overhead || !!o.hoursAlreadyLogged || hasApprovedTimesheet,
  });
  if (fout) {
    await db
      .update(purchaseInvoiceReviews)
      .set({ status: "pending", decidedBy: null, decidedAt: null, decidedVia: null, updatedAt: new Date() })
      .where(eq(purchaseInvoiceReviews.id, review.id));
    throw new VerdelingFoutError(fout);
  }

  const [po] = await db
    .insert(purchaseOrders)
    .values({
      supplier,
      reference: referenceMetSoort,
      kind: "invoice",
      status: "received",
      currency: "EUR",
      orderDate: review.proposedInvoiceDate ?? (mail?.receivedAt ?? new Date()).toISOString().slice(0, 10),
      receivedAt: mail?.receivedAt ?? new Date(),
      total: total.toFixed(2),
      subtotal: subtotal != null ? subtotal.toFixed(2) : null,
      tax: subtotal != null ? (Math.round((total - subtotal) * 100) / 100).toFixed(2) : null,
      // Bij een verdeling over werven blijft de inkooporder zelf ongekoppeld
      // (projectId is dan null): anders telt het hele bedrag óók nog eens op
      // één project bovenop de verdeelde kostenregels.
      projectId,
      countAsLabor: kind === "labor",
      items: [
        {
          name: review.proposedReference ?? mail?.subject ?? "Inkoopfactuur",
          units: 1,
          unitPrice: total,
          note: att ? `Bron: ${att.filename}` : undefined,
        },
      ],
      attachments: poAttachments,
      notes: `Goedgekeurd uit mail "${mail?.subject ?? ""}" (${mail?.fromEmail ?? ""}).`,
      stockAppliedAt: new Date(), // geen voorraadmutatie
    })
    .returning({ id: purchaseOrders.id });

  if (kind === "labor" && hasApprovedTimesheet) {
    // The detailed spreadsheet rows are the source of hours. Link them to the
    // approved invoice instead of creating a second aggregate labor entry.
    await db.update(timeEntries).set({ purchaseOrderId: po.id, updatedAt: new Date() }).where(and(
      isNull(timeEntries.purchaseOrderId),
      sql`${timeEntries.note} like ${`%[urenstaat-email:${review.emailId}]%`}`,
    ));
  }
  for (const deel of verdelingen) {
    if (detail) continue; // detailregels hieronder, met eigen datum en persoon
    if (kind === "labor" && !o.hoursAlreadyLogged && !hasApprovedTimesheet) {
      const uren = deel.hours && deel.hours > 0 ? deel.hours : 1;
      await db.insert(timeEntries).values({
        projectId: deel.projectId,
        workerId: werker?.id ?? null,
        workerName: werker?.name ?? supplier,
        date: review.proposedInvoiceDate ?? new Date().toISOString().slice(0, 10),
        hours: String(uren),
        // Betaalwijze zegt hoe het geld is gegaan, niet waar de regel vandaan
        // komt: een factuur kan contant afgerekend worden, en zo gaat het bij
        // een deel van de ploeg ook. Daarom de standaard van zijn ploegkaart —
        // die zet je per persoon. Zonder ploegkaart is "per factuur" de regel;
        // contant komt nog maar zelden voor. Voorheen stond hier niets en viel
        // de kolom terug op 'cash', wat bij nieuwe facturen altijd fout was.
        paymentMethod: werker?.defaultPaymentMethod ?? "invoice",
        // Zes decimalen, want de geboekte kost moet EXACT het factuurbedrag zijn.
        // Met twee decimalen werd € 3.000 ÷ 107,14 uur afgerond op € 28,00 en
        // boekte het systeem € 2.999,92 — 8 cent minder dan de leverancier vraagt.
        hourlyCostEur: (deel.amount / uren).toFixed(6),
        purchaseOrderId: po.id,
        note: `Uren via inkoopfactuur${reference ? ` ${reference}` : ""}`,
      });
    } else if (kind !== "labor" && split) {
      // Materiaal verdeeld over werven: per project een kostenregel, want
      // purchase_orders kan maar aan één project hangen.
      await db.insert(projectCosts).values({
        projectId: deel.projectId,
        date: review.proposedInvoiceDate ?? new Date().toISOString().slice(0, 10),
        category: "material",
        description: `Inkoopfactuur ${reference ?? supplier}`,
        supplier,
        purchaseOrderId: po.id,
        amountEur: deel.amount.toFixed(2),
      });
    }
  }

  if (detail) {
    await db.insert(timeEntries).values(detail.map((e) => ({
      projectId: e.projectId,
      workerId: e.workerId,
      workerName: e.workerName,
      date: e.date,
      hours: String(e.hours),
      hourlyCostEur: e.hourlyCostEur.toFixed(6),
      paymentMethod: e.paymentMethod,
      approvedAt: new Date(),
      purchaseOrderId: po.id,
      note: e.note,
    })));
  }

  // De extra posten als kostenregel per werf. Niet bij materiaal op één werf:
  // dan hangt de inkooporder zelf aan dat project en telt het hele bedrag —
  // transport incluis — daar al mee.
  if (kind === "labor" || split) {
    for (const d of extraDelen) {
      if (d.amount === 0) continue;
      await db.insert(projectCosts).values({
        projectId: d.projectId,
        date: review.proposedInvoiceDate ?? new Date().toISOString().slice(0, 10),
        category: "other",
        description: `${d.label} · inkoopfactuur ${reference ?? supplier}`,
        supplier,
        purchaseOrderId: po.id,
        amountEur: d.amount.toFixed(2),
      });
    }
  }

  await db
    .update(purchaseInvoiceReviews)
    .set({ purchaseOrderId: po.id, updatedAt: new Date() })
    .where(eq(purchaseInvoiceReviews.id, review.id));
  // De bijlage-kaarten horen bij dezelfde inkooporder — dan is het spoor
  // compleet ("waar is die urenverantwoording gebleven?").
  for (const b of bijlagen) {
    await db
      .update(purchaseInvoiceReviews)
      .set({ purchaseOrderId: po.id, updatedAt: new Date() })
      .where(eq(purchaseInvoiceReviews.id, b.id));
  }
  await db
    .update(emailInbox)
    .set({ linkedPurchaseOrderId: po.id, status: "linked", updatedAt: new Date() })
    .where(eq(emailInbox.id, review.emailId));

  const correcties: string[] = [];
  if (o.total != null && review.proposedTotal != null && Math.abs(o.total - Number(review.proposedTotal)) > 0.01) {
    correcties.push(`bedrag bijgesteld €${Number(review.proposedTotal).toFixed(2)} → €${o.total.toFixed(2)}`);
  }
  if (o.supplier && o.supplier !== review.proposedSupplier) correcties.push(`leverancier bijgesteld`);
  await db.insert(activities).values({
    type: "note",
    subject: `Inkoopfactuur goedgekeurd: ${supplier}${reference ? ` · ${reference}` : ""}`,
    body:
      `€${total.toFixed(2)}${subtotal != null ? ` (ex. btw €${subtotal.toFixed(2)})` : ""}` +
      `${verdelingen.length ? ` · ${kind === "labor" ? "uren" : "materiaal"} op ${verdelingen.length} project(en)` : " · nog geen project"}` +
      `${extras.length ? ` · ${extras.map((x) => `${x.label.toLowerCase()} €${x.amount.toFixed(2)}`).join(", ")} verdeeld over de werven` : ""}` +
      `${correcties.length ? ` · ${correcties.join(", ")}` : ""}` +
      `${args.via === "mail" ? " · goedgekeurd vanuit de meldingsmail" : ""}` +
      `${args.via === "agent" ? " · automatisch goedgekeurd op basis van de urenstaat" : ""}`,
    authorId: args.userId,
  });

  return { purchaseOrderId: po.id };
}

/* ─────────────────────────── afkeuren / negeren ─────────────────────────── */

export async function rejectInvoiceReview(args: {
  reviewId: string;
  reason: string;
  userId: string | null;
  via: "app" | "mail" | "agent";
  messageId?: string | null;
  /** Terugsturen naar de leverancier; leeg = alleen intern afkeuren. */
  mail?: { to: string; subject: string; html: string; text: string; attachInvoice?: boolean };
  /** Namens wie de mail uitgaat — komt in de From-naam, het adres blijft purchase@. */
  sender?: { name?: string | null };
}): Promise<{ ok: boolean; mailSent?: boolean; mailReason?: string }> {
  // An automated finding is not permission to reject or contact a supplier.
  // Guard before claiming the review: it must stay pending for a human.
  if (args.via === "agent") {
    return { ok: false, mailSent: false, mailReason: "manual-approval-required" };
  }
  const claimed = await db
    .update(purchaseInvoiceReviews)
    .set({
      status: "rejected",
      decidedBy: args.userId,
      decidedAt: new Date(),
      decidedVia: args.via,
      decisionNote: args.reason,
      rejectMessageId: args.messageId ?? null,
      updatedAt: new Date(),
    })
    .where(and(eq(purchaseInvoiceReviews.id, args.reviewId), eq(purchaseInvoiceReviews.status, "pending")))
    .returning();
  const review = claimed[0];
  if (!review) return { ok: false };

  // Terugsturen naar de leverancier, als antwoord in dezelfde thread vanaf het
  // inkoop-postvak — daar stuurde hij de factuur immers naartoe.
  let mailSent: boolean | undefined;
  let mailReason: string | undefined;
  let messageId = args.messageId ?? null;
  if (args.mail?.to) {
    const mail = await db.query.emailInbox.findFirst({
      where: eq(emailInbox.id, review.emailId),
      columns: { messageId: true, referencesHeader: true },
    });
    const att = args.mail.attachInvoice
      ? await db.query.mailAttachments.findFirst({ where: eq(mailAttachments.id, review.mailAttachmentId) })
      : null;
    const bijlagen = att
      ? await (async () => {
          const buf = await downloadMailAttachmentBuffer(att.storagePath);
          return buf ? [{ filename: att.filename, content: buf, contentType: att.contentType ?? undefined }] : [];
        })()
      : [];

    const res = await sendEmail({
      to: args.mail.to,
      subject: args.mail.subject,
      html: args.mail.html,
      text: args.mail.text,
      attachments: bijlagen,
      fromPurchase: true,
      // Vanaf purchase@ met de naam van de afzender erbij: de leverancier ziet
      // wie hem schreef, en zijn antwoord — met de gecorrigeerde factuur — komt
      // meteen op purchase@ binnen en dus terug in deze wachtrij.
      fromUser: args.sender,
      inReplyTo: mail?.messageId ? ensureAngles(mail.messageId) : undefined,
      references: [mail?.referencesHeader, mail?.messageId ? ensureAngles(mail.messageId) : null]
        .filter(Boolean)
        .join(" ") || undefined,
    });
    mailSent = res.sent;
    mailReason = res.reason;
    messageId = res.messageId ?? messageId;
    if (res.sent) {
      await recordSentEmail({
        kind: "other",
        toEmail: args.mail.to,
        subject: args.mail.subject,
        html: args.mail.html,
        text: args.mail.text,
      });
    }
  }

  await db
    .update(purchaseInvoiceReviews)
    .set({ rejectMessageId: messageId, updatedAt: new Date() })
    .where(eq(purchaseInvoiceReviews.id, review.id));
  await db
    .update(emailInbox)
    .set({ status: "archived", updatedAt: new Date() })
    .where(eq(emailInbox.id, review.emailId));
  await db.insert(activities).values({
    type: "note",
    subject: `Inkoopfactuur afgekeurd: ${review.proposedSupplier ?? "onbekend"}${review.proposedReference ? ` · ${review.proposedReference}` : ""}`,
    body:
      args.reason +
      (args.mail?.to
        ? mailSent
          ? `\n\nTeruggestuurd naar ${args.mail.to}.`
          : `\n\nMail naar ${args.mail.to} MISLUKT (${mailReason ?? "onbekend"}) — handmatig versturen.`
        : "\n\nNiet gemaild; alleen intern afgekeurd."),
    authorId: args.userId,
  });
  return { ok: true, mailSent, mailReason };
}

/** Message-ID's moeten tussen punthaken staan; sommige bronnen leveren ze zonder. */
function ensureAngles(id: string): string {
  const v = id.trim();
  return v.startsWith("<") ? v : `<${v}>`;
}

/* ─────────────────────── bijlage bij een andere factuur ───────────────────────
 * Eén mail bevat soms een factuur ÉN een specificatie (urenverantwoording,
 * pakbon). Die specificatie is geen eigen te-betalen post: hij hoort als
 * bijlage op dezelfde inkooporder als de factuur. De markering leeft in
 * decision_note ("bijlage-bij:<reviewId>"); goedkeuren van de factuur neemt
 * de bijlage dan mee. */

const BIJLAGE_PREFIX = "bijlage-bij:";

export async function attachReviewToSibling(args: {
  reviewId: string;
  targetReviewId: string;
  userId: string | null;
}): Promise<{ ok: boolean; reason?: string }> {
  if (args.reviewId === args.targetReviewId) return { ok: false, reason: "zelfde-kaart" };
  const target = await db.query.purchaseInvoiceReviews.findFirst({
    where: eq(purchaseInvoiceReviews.id, args.targetReviewId),
  });
  if (!target) return { ok: false, reason: "doel-onbekend" };

  // Alleen een wachtende kaart uit DEZELFDE mail kan bijlage worden — claim
  // atomair, zodat dubbelklikken of een parallelle beslissing niets dubbel doet.
  const claimed = await db
    .update(purchaseInvoiceReviews)
    .set({
      status: "superseded",
      decisionNote: `${BIJLAGE_PREFIX}${args.targetReviewId}`,
      purchaseOrderId: target.purchaseOrderId ?? null,
      decidedBy: args.userId,
      decidedAt: new Date(),
      decidedVia: "app",
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(purchaseInvoiceReviews.id, args.reviewId),
        eq(purchaseInvoiceReviews.status, "pending"),
        eq(purchaseInvoiceReviews.emailId, target.emailId),
      ),
    )
    .returning();
  const review = claimed[0];
  if (!review) return { ok: false, reason: "al-afgehandeld-of-andere-mail" };

  const att = await db.query.mailAttachments.findFirst({ where: eq(mailAttachments.id, review.mailAttachmentId) });

  // Is de factuur al goedgekeurd (inkooporder bestaat), zet de bijlage er dan
  // nu meteen bij; anders neemt approveInvoiceReview hem straks mee.
  if (target.purchaseOrderId && att) {
    const po = await db.query.purchaseOrders.findFirst({ where: eq(purchaseOrders.id, target.purchaseOrderId) });
    if (po) {
      const copied = await copyMailAttachmentToPoBucket({ mailStoragePath: att.storagePath, filename: att.filename, sizeBytes: att.sizeBytes });
      if (copied) {
        const bestaande = (po.attachments as { name: string; path: string; size?: number; uploadedAt?: string }[] | null) ?? [];
        await db
          .update(purchaseOrders)
          .set({ attachments: [...bestaande, { ...copied, uploadedAt: new Date().toISOString() }], updatedAt: new Date() })
          .where(eq(purchaseOrders.id, po.id));
      }
    }
  }

  await db.insert(activities).values({
    type: "note",
    subject: `Specificatie gekoppeld aan factuur${target.proposedReference ? ` ${target.proposedReference}` : ""}`,
    body: `"${att?.filename ?? "bijlage"}" is gemarkeerd als specificatie bij ${
      target.proposedReference ?? "de andere factuur uit dezelfde mail"
    } — geen eigen inkooporder.`,
    authorId: args.userId,
  });
  return { ok: true };
}

/** Bijlage-kaarten die bij deze factuur horen (gemarkeerd via attachReviewToSibling). */
async function bijlageReviewsVoor(review: { id: string; emailId: string }) {
  return db
    .select()
    .from(purchaseInvoiceReviews)
    .where(
      and(
        eq(purchaseInvoiceReviews.emailId, review.emailId),
        eq(purchaseInvoiceReviews.status, "superseded"),
        eq(purchaseInvoiceReviews.decisionNote, `${BIJLAGE_PREFIX}${review.id}`),
      ),
    );
}

/**
 * Negeren. De reden wordt meegeschreven in `decisionNote` (leeg mag): daar
 * leert de wachtrij van, zodat hetzelfde soort bestand van dezelfde afzender
 * de volgende keer niet meer bovenaan staat.
 */
export async function ignoreInvoiceReview(args: { reviewId: string; userId: string | null; reden?: string | null }): Promise<void> {
  const claimed = await db
    .update(purchaseInvoiceReviews)
    .set({ status: "ignored", decidedBy: args.userId, decidedAt: new Date(), decidedVia: "app", decisionNote: args.reden?.trim() || null, updatedAt: new Date() })
    .where(and(eq(purchaseInvoiceReviews.id, args.reviewId), eq(purchaseInvoiceReviews.status, "pending")))
    .returning();
  const review = claimed[0];
  if (!review) return;
  await db
    .update(emailInbox)
    .set({ status: "archived", updatedAt: new Date() })
    .where(eq(emailInbox.id, review.emailId));
  const { sluitVoorstellenVoorMail } = await import("@/lib/assistant/achterhaald");
  await sluitVoorstellenVoorMail(review.emailId);
  const { vergeetCache } = await import("@/lib/invoice-learning");
  vergeetCache();
}

/** Het opgeslagen oordeel terug als lijst met controles. */
export function reviewChecks(review: Pick<PurchaseInvoiceReview, "findings">): Check[] {
  return Array.isArray(review.findings) ? (review.findings as Check[]) : [];
}

/** Aantal facturen dat op beoordeling wacht — voor tellers op dashboard/zijbalk. */
export async function pendingReviewCount(): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(purchaseInvoiceReviews)
    .where(eq(purchaseInvoiceReviews.status, "pending"));
  return row?.n ?? 0;
}
