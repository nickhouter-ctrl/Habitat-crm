"use server";

import { and, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { requireModule } from "@/lib/auth/guards";

import { db } from "@/lib/db";
import { activities, companies, contacts, deals, deliveries, documents, holdedSyncMap, products, projectPayments, type DocumentLineItem } from "@/lib/db/schema";
import { syncDealFromDocument } from "@/lib/deals";
import { missingBillingFields } from "@/lib/invoice-validation";
import { invoiceOutstanding } from "@/lib/invoice-outstanding";
import { syncProjectReceiptFromDocument } from "@/lib/project-receipts";
import {
  billingAddressLines,
  computeTotals,
  normalizeDocItems,
  parseLineItems,
  type DocKind,
} from "@/lib/documents";
import { insertNumberedDocument } from "@/lib/doc-number";
import { richtProjectInNaAkkoord } from "@/lib/project-inrichting";
import {
  accountReminderEmail,
  offerteEmail,
  paymentReminderEmail,
  quoteReminderEmail,
  reviewRequestEmail,
  sendEmail,
  type ReminderLevel,
} from "@/lib/email";
import { REVIEW_URL } from "@/lib/review-requests";
import { recordSentEmail } from "@/lib/sent-email";
import { renderDocumentPdf } from "@/lib/document-pdf";
import { enrichDocItemsForPdf } from "@/lib/document-pdf-data";
import { uploadDocumentFile, deleteDocumentFile, fetchDocumentFileBytes, signDocumentUpload } from "@/lib/storage";
import { pushDocumentToHolded, updateDocumentInHolded } from "@/lib/holded/sync";
import { holdedAutoPushEnabled } from "@/lib/holded/auto-push";
import { holded } from "@/lib/holded/client";
import { formatDate, formatEUR } from "@/lib/utils";

function newToken(): string {
  return (crypto.randomUUID() + crypto.randomUUID()).replace(/-/g, "");
}

async function baseUrl(): Promise<string> {
  // Vaste APP_URL heeft voorrang: links in klant-mails mogen nooit uit de
  // (te spoofen) Host-header komen.
  const fixed = process.env.APP_URL?.trim().replace(/\/$/, "");
  if (fixed) return fixed;
  const h = await headers();
  const host = h.get("host") ?? "localhost:3001";
  const proto = h.get("x-forwarded-proto") ?? (host.includes("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

const KINDS = ["estimate", "proforma", "invoice", "creditnote", "salesreceipt", "deliverynote", "fondos"] as const;
const STATUSES = [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "paid",
  "partially_paid",
  "overdue",
  "void",
] as const;

const optionalUuid = z.string().uuid().optional().or(z.literal(""));
const optionalDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional()
  .or(z.literal(""));

const docSchema = z.object({
  kind: z.enum(KINDS).default("estimate"),
  status: z.enum(STATUSES).default("draft"),
  docNumber: z.string().trim().max(60).optional().or(z.literal("")),
  title: z.string().trim().max(200).optional().or(z.literal("")),
  contactId: optionalUuid,
  companyId: optionalUuid,
  dealId: optionalUuid,
  propertyId: optionalUuid,
  projectId: optionalUuid,
  issueDate: optionalDate,
  dueDate: optionalDate,
  currency: z.string().trim().min(3).max(3).default("EUR"),
  notes: z.string().trim().max(8000).optional().or(z.literal("")),
  items: z.string().optional(),
  /** Bron-document (bv. een proforma-voorschot gekoppeld aan een offerte). */
  sourceDocumentId: optionalUuid,
  /** Aanbetaling/voorschot op een project (checkbox). */
  isAdvance: z.coerce.boolean().optional(),
  /** BTW verlegd — factuur zonder BTW (checkbox). */
  vatReverseCharge: z.coerce.boolean().optional(),
});

function listPathFor(kind: DocKind): string {
  if (kind === "invoice") return "/invoices";
  if (kind === "estimate") return "/quotes";
  if (kind === "deliverynote") return "/pakbonnen";
  if (kind === "proforma" || kind === "fondos") return "/voorschotten";
  return "/";
}

function revalidateAround(kind: DocKind, id?: string) {
  revalidatePath(listPathFor(kind));
  if (id) revalidatePath(`/documents/${id}`);
  revalidatePath("/deals");
  revalidatePath("/");
}

function buildValues(v: z.infer<typeof docSchema>) {
  // Provisión de fondos (procedure boekhouder): geen omzet, dus nooit BTW en
  // ook géén ISP-vermelding; telt altijd als voorschot op het project.
  const isFondos = v.kind === "fondos";
  const reverseCharge = isFondos ? false : !!v.vatReverseCharge;
  // BTW verlegd → alle regels zonder BTW (0%), zodat de totalen kloppen en de
  // verplichte vermelding op de PDF komt.
  const items = reverseCharge || isFondos
    ? parseLineItems(v.items).map((it) => ({ ...it, taxRate: 0 }))
    : parseLineItems(v.items);
  const totals = computeTotals(items);
  return {
    values: {
      kind: v.kind,
      status: v.status,
      docNumber: v.docNumber || null,
      title: v.title || null,
      contactId: v.contactId || null,
      companyId: v.companyId || null,
      dealId: v.dealId || null,
      propertyId: v.propertyId || null,
      projectId: v.projectId || null,
      issueDate: v.issueDate || null,
      dueDate: v.dueDate || null,
      currency: (v.currency || "EUR").toUpperCase(),
      subtotalEur: String(totals.subtotal),
      taxEur: String(totals.tax),
      totalEur: String(totals.total),
      items,
      notes: v.notes?.trim() || null,
      sourceDocumentId: v.sourceDocumentId || null,
      isAdvance: isFondos ? true : !!v.isAdvance,
      vatReverseCharge: reverseCharge,
    },
    totals,
  };
}

async function requireUser() {
  // Centrale guard: ingelogd én geen alleen-lezen (viewer) account.
  return requireModule("verkoop");
}

/** Markeer aanbetalingen die op deze factuur worden verrekend (regels met
 *  advanceRef) als verrekend. Idempotent; draait niet terug bij verwijderde regel. */
async function settleReferencedAdvances(items: DocumentLineItem[]) {
  const refs = [...new Set(items.map((it) => it.advanceRef).filter((r): r is string => !!r))];
  for (const ref of refs) {
    await db
      .update(documents)
      .set({ advanceSettledAt: new Date() })
      .where(and(eq(documents.id, ref), isNull(documents.advanceSettledAt)))
      .catch(() => {});
  }
}

/** Bezorgafstand (km) van de showroom naar een ingevuld adres (OpenRouteService). */
export async function deliveryDistanceKm(address: string): Promise<number | null> {
  const key = process.env.ORS_API_KEY;
  if (!key || !address || !address.trim()) return null;
  // Land toevoegen helpt de geocoder als alleen straat+plaats is ingevuld.
  const addr = /spain|españa|espana/i.test(address) ? address : `${address}, España`;
  // Showroom Camí de la Fontana 3, Jávea — vast vertrekpunt (lng,lat).
  const SHOWROOM = "0.150464,38.785694";
  try {
    const g = await fetch(
      `https://api.openrouteservice.org/geocode/search?api_key=${key}&size=1&boundary.country=ES&focus.point.lon=0.150464&focus.point.lat=38.785694&text=${encodeURIComponent(addr)}`,
      { cache: "no-store" },
    );
    const gj = await g.json();
    const dest = gj?.features?.[0]?.geometry?.coordinates as [number, number] | undefined;
    if (!dest) return null;
    const r = await fetch(
      `https://api.openrouteservice.org/v2/directions/driving-car?api_key=${key}&start=${SHOWROOM}&end=${dest[0]},${dest[1]}`,
      { cache: "no-store" },
    );
    const rj = await r.json();
    const meters = rj?.features?.[0]?.properties?.summary?.distance;
    if (typeof meters !== "number") return null;
    return Math.round((meters / 1000) * 10) / 10;
  } catch (err) {
    console.warn("[habitat-crm] bezorgafstand mislukt:", err);
    return null;
  }
}

export type AddressSuggestion = {
  label: string;
  lng: number;
  lat: number;
  /** Gestructureerde delen (waar ORS ze geeft) om velden automatisch te vullen. */
  street: string | null;
  houseNumber: string | null;
  postalCode: string | null;
  city: string | null;
  province: string | null;
};

/** Adres-suggesties (autocomplete) via ORS — beperkt tot Spanje. */
export async function addressSuggestions(query: string): Promise<AddressSuggestion[]> {
  const key = process.env.ORS_API_KEY;
  if (!key || !query || query.trim().length < 3) return [];
  try {
    const r = await fetch(
      `https://api.openrouteservice.org/geocode/autocomplete?api_key=${key}&size=6&boundary.country=ES&focus.point.lon=0.150464&focus.point.lat=38.785694&text=${encodeURIComponent(query)}`,
      { cache: "no-store" },
    );
    const j = await r.json();
    type Props = {
      label?: string;
      street?: string;
      housenumber?: string;
      postalcode?: string;
      locality?: string;
      localadmin?: string;
      region?: string;
    };
    return (j?.features ?? [])
      .map((f: { properties?: Props; geometry?: { coordinates?: [number, number] } }) => {
        const p = f.properties ?? {};
        return {
          label: p.label ?? "",
          lng: f.geometry?.coordinates?.[0] ?? NaN,
          lat: f.geometry?.coordinates?.[1] ?? NaN,
          street: p.street ?? null,
          houseNumber: p.housenumber ?? null,
          postalCode: p.postalcode ?? null,
          city: p.locality ?? p.localadmin ?? null,
          province: p.region ?? null,
        };
      })
      .filter((s: AddressSuggestion) => s.label && Number.isFinite(s.lng));
  } catch {
    return [];
  }
}

/** Bezorgafstand (km) showroom → exacte coördinaten van een gekozen adres. */
export async function deliveryDistanceFromCoords(lng: number, lat: number): Promise<number | null> {
  const key = process.env.ORS_API_KEY;
  if (!key || !Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  const SHOWROOM = "0.150464,38.785694";
  try {
    const r = await fetch(
      `https://api.openrouteservice.org/v2/directions/driving-car?api_key=${key}&start=${SHOWROOM}&end=${lng},${lat}`,
      { cache: "no-store" },
    );
    const j = await r.json();
    const meters = j?.features?.[0]?.properties?.summary?.distance;
    return typeof meters === "number" ? Math.round((meters / 1000) * 10) / 10 : null;
  } catch {
    return null;
  }
}

export async function createDocument(formData: FormData) {
  await requireUser();
  const parsed = docSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    const kind = (formData.get("kind") as string) || "estimate";
    redirect(`/documents/new?kind=${kind}&error=validation`);
  }
  const { values } = buildValues(parsed.data);
  const { id } = await insertNumberedDocument(values.kind as DocKind, values);

  if (values.kind === "invoice") await settleReferencedAdvances(values.items);
  await syncDealFromDocument(values.dealId, values);
  revalidateAround(values.kind as DocKind);
  redirect(`/documents/${id}`);
}

/** Wizard flow: resolve/create the client (step 1), then create the document (step 2). */
export async function createDocumentFromWizard(formData: FormData) {
  const user = await requireUser();
  const raw = Object.fromEntries(formData);
  const kindParsed = z.enum(KINDS).safeParse(raw.kind);
  const kind = kindParsed.success ? kindParsed.data : "estimate";

  // Parse the step-2 fields up front (so we can use title/propertyId for an auto-deal).
  const docParsed = docSchema.safeParse({ ...raw, status: "draft" });
  if (!docParsed.success) redirect(`/documents/new?kind=${kind}&error=validation`);
  const { values } = buildValues(docParsed.data);

  // Step 1 — client (and, for a new lead, an auto-created deal)
  let contactId: string;
  let dealId: string | null = values.dealId;
  if (raw.clientMode === "new") {
    const name = String(raw.newClientName ?? "").trim();
    if (!name) redirect(`/documents/new?kind=${kind}&error=client`);
    const language = z.enum(["en", "nl", "es", "de"]).catch("es").parse(raw.newClientLanguage);
    const email = String(raw.newClientEmail ?? "").trim();
    const phone = String(raw.newClientPhone ?? "").trim();
    const [c] = await db
      .insert(contacts)
      .values({
        name,
        email: email || null,
        phone: phone || null,
        type: "lead",
        preferredLanguage: language,
        source: kind === "invoice" ? "factuur" : "offerte",
        ownerId: user.id,
      })
      .returning({ id: contacts.id });
    contactId = c.id;

    if (!dealId) {
      const dealTitle = (values.title ?? "").trim() || `Project — ${name}`;
      const [d] = await db
        .insert(deals)
        .values({
          title: dealTitle,
          type: "renovation",
          stage: "lead",
          contactId,
          propertyId: values.propertyId,
          ownerId: user.id,
        })
        .returning({ id: deals.id });
      dealId = d.id;
    }
  } else {
    const cid = z.string().uuid().safeParse(raw.contactId);
    if (!cid.success) redirect(`/documents/new?kind=${kind}&error=client`);
    contactId = cid.data;
  }

  const { id } = await insertNumberedDocument(kind, { ...values, contactId, dealId, status: "draft" });

  await syncDealFromDocument(dealId, { kind, status: "draft", totalEur: values.totalEur });

  // Optional: spin off a pakbon meteen, met dezelfde regels.
  const alsoDelivery = String(raw.alsoDeliveryNote ?? "") === "1";
  let deliveryId: string | null = null;
  if (alsoDelivery && (kind === "invoice" || kind === "estimate")) {
    deliveryId = await createDeliveryNoteInternal(id);
  }

  revalidateAround(kind);
  redirect(deliveryId ? `/documents/${id}?pakbon=${deliveryId}` : `/documents/${id}`);
}

export async function updateDocument(id: string, formData: FormData) {
  const user = await requireUser();
  await assertNotLocked(id, "bewerken");
  const parsed = docSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(`/documents/${id}/edit?error=validation`);

  // Oude staat onthouden: was de voorraad al afgeboekt? Dan moeten we 'm
  // her-synchroniseren met de gewijzigde regels (product erbij, ander aantal).
  const old = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { kind: true, stockAppliedAt: true, items: true },
  });
  const wasBooked = !!old && boektVoorraadAf(old.kind) && !!old.stockAppliedAt;
  const wasBookedCredit = old?.kind === "creditnote" && !!old.stockAppliedAt;

  const { values } = buildValues(parsed.data);
  // Don't clobber paidEur on edit.
  await db
    .update(documents)
    .set({
      kind: values.kind,
      status: values.status,
      docNumber: values.docNumber,
      title: values.title,
      contactId: values.contactId,
      companyId: values.companyId,
      dealId: values.dealId,
      propertyId: values.propertyId,
      projectId: values.projectId,
      issueDate: values.issueDate,
      dueDate: values.dueDate,
      currency: values.currency,
      subtotalEur: values.subtotalEur,
      taxEur: values.taxEur,
      totalEur: values.totalEur,
      items: values.items,
      notes: values.notes,
      isAdvance: values.isAdvance,
      vatReverseCharge: values.vatReverseCharge,
    })
    .where(eq(documents.id, id));

  // Voorschot-verrekening: markeer aanbetalingen die op deze factuur worden
  // weggestreept (regels met advanceRef) als verrekend, zodat ze niet dubbel gaan.
  if (values.kind === "invoice") await settleReferencedAdvances(values.items);

  // Voorraad bijtrekken: oude afboeking terugdraaien en de NIEUWE regels opnieuw
  // afboeken. Netto verandert de voorraad precies met het verschil (geen dubbele
  // afboeking dankzij de atomaire claim in bookStockOutInternal).
  if (wasBooked && values.kind === old!.kind) {
    await addBackStockForItems(await voorraadRegels(old!.items, old!.kind)); // oude aantallen terug op voorraad
    await db.update(documents).set({ stockAppliedAt: null }).where(eq(documents.id, id));
    await bookStockOutInternal(id, user.id, { auto: true }); // nieuwe aantallen afboeken
  } else if (wasBookedCredit && values.kind === "creditnote") {
    // Spiegelbeeld voor een creditnota: oude bijboeking eerst weer eraf, dan de
    // nieuwe regels opnieuw bijboeken.
    await removeStockForItems(old!.items);
    await db.update(documents).set({ stockAppliedAt: null }).where(eq(documents.id, id));
    await bookStockInForCreditNote(id, user.id, { auto: true });
  }

  await syncDealFromDocument(values.dealId, values);
  revalidateAround(values.kind as DocKind, id);
  revalidatePath("/products");
  redirect(`/documents/${id}`);
}

/** Upload bijlage(n) via een server-action (kleine bestanden < ~4,5 MB). */
export async function uploadDocumentAttachment(id: string, formData: FormData) {
  await requireUser();
  await assertNotLocked(id, "een bijlage toevoegen");
  const files = formData.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
  if (files.length === 0) return;
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { attachments: true, kind: true },
  });
  if (!doc) return;
  const current = doc.attachments ?? [];
  const added: NonNullable<typeof doc.attachments> = [];
  for (const file of files) {
    try {
      added.push(await uploadDocumentFile(id, file));
    } catch (err) {
      console.warn("[documents] bijlage-upload mislukt:", err instanceof Error ? err.message : err);
    }
  }
  if (added.length === 0) return;
  await db.update(documents).set({ attachments: [...current, ...added] }).where(eq(documents.id, id));
  revalidatePath(`/documents/${id}`);
}

/** Signed upload-URL voor directe (client→Supabase) upload — omzeilt Vercel's body-limiet. */
export async function signDocumentUploadAction(id: string, filename: string, contentType?: string) {
  await requireUser();
  return signDocumentUpload(id, filename, contentType);
}

/** Koppel al-geüploade bestanden (metadata) aan een document. */
export async function attachDocumentFiles(
  id: string,
  files: Array<{ name: string; path: string; size: number; contentType: string }>,
) {
  await requireUser();
  await assertNotLocked(id, "een bijlage koppelen");
  if (!files?.length) return;
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { attachments: true },
  });
  if (!doc) return;
  const clean = files
    .filter((f) => f && typeof f.path === "string" && f.path.startsWith(`documents/${id}/`))
    .map((f) => ({
      name: String(f.name).slice(0, 200),
      path: f.path,
      size: Number(f.size) || 0,
      contentType: String(f.contentType || "application/octet-stream"),
      uploadedAt: new Date().toISOString(),
    }));
  if (!clean.length) return;
  await db.update(documents).set({ attachments: [...(doc.attachments ?? []), ...clean] }).where(eq(documents.id, id));
  revalidatePath(`/documents/${id}`);
}

/** Verwijder een documentbijlage (uit de lijst + uit storage). */
export async function deleteDocumentAttachment(id: string, path: string) {
  await requireUser();
  await assertNotLocked(id, "een bijlage verwijderen");
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { attachments: true },
  });
  if (!doc?.attachments) return;
  await db
    .update(documents)
    .set({ attachments: doc.attachments.filter((a) => a.path !== path) })
    .where(eq(documents.id, id));
  await deleteDocumentFile(path);
  revalidatePath(`/documents/${id}`);
}

/**
 * Pakbon (de)markeren als afgeleverd. Een pakbon kent alleen klaargezet →
 * afgeleverd. Werkt door op de gekoppelde levering, de bron-factuur en het project.
 */
export async function setDeliveryNoteDelivered(id: string, delivered: boolean) {
  await requireUser();
  const ts = delivered ? new Date() : null;
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { sourceDocumentId: true, projectId: true },
  });
  await db.update(documents).set({ deliveredAt: ts, updatedAt: new Date() }).where(eq(documents.id, id));
  // Houd de gekoppelde levering in sync.
  await db
    .update(deliveries)
    .set({ status: delivered ? "geleverd" : "gepland", deliveredAt: ts, updatedAt: new Date() })
    .where(eq(deliveries.deliveryNoteId, id));
  revalidatePath(`/documents/${id}`);
  revalidatePath("/pakbonnen");
  revalidatePath("/leveringen");
  if (doc?.sourceDocumentId) revalidatePath(`/documents/${doc.sourceDocumentId}`);
  if (doc?.projectId) revalidatePath(`/projects/${doc.projectId}`);
}

/**
 * Stuur NU handmatig een betaalherinnering/aanmaning voor één factuur.
 * Anders dan de automatische cron is dit altijd toegestaan (expliciete actie),
 * ook als de auto-herinneringen uitstaan. Wel loggen we 'm en zetten we
 * payment_reminder_at zodat de cron 'm niet meteen dubbel verstuurt.
 */
const REMINDER_NAME: Record<ReminderLevel, string> = {
  1: "1e betaalherinnering",
  2: "2e betaalherinnering",
  3: "Aanmaning",
};

export async function sendPaymentReminderNow(
  id: string,
  level?: ReminderLevel,
): Promise<{ ok: boolean; error?: string }> {
  const actor = await requireUser();
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, id), eq(documents.kind, "invoice")),
    columns: {
      id: true,
      docNumber: true,
      dueDate: true,
      totalEur: true,
      paidEur: true,
      status: true,
      contactId: true,
      reminderLevel: true,
    },
    with: { contact: { columns: { name: true, email: true, preferredLanguage: true } } },
  });
  if (!doc) return { ok: false, error: "Factuur niet gevonden." };
  if (doc.status === "void") return { ok: false, error: "Factuur is geannuleerd." };
  const credits = await db.query.documents.findMany({
    where: and(eq(documents.kind, "creditnote"), eq(documents.sourceDocumentId, id)),
    columns: { totalEur: true, status: true },
  });
  const open = invoiceOutstanding(doc, credits);
  if (open <= 0.01) return { ok: false, error: "Deze factuur is al volledig betaald." };
  const email = doc.contact?.email;
  if (!email) return { ok: false, error: "Geen e-mailadres bij de klant bekend." };

  // Niveau: handmatig gekozen, anders automatisch oplopen (max 3 = aanmaning).
  const lvl: ReminderLevel = level ?? (Math.min(3, (doc.reminderLevel ?? 0) + 1) as ReminderLevel);

  const mail = paymentReminderEmail({
    lang: doc.contact?.preferredLanguage,
    contactName: doc.contact?.name,
    docNumber: doc.docNumber ?? "",
    amount: formatEUR(open),
    dueDate: doc.dueDate ? formatDate(doc.dueDate) : "—",
    level: lvl,
  });
  const res = await sendEmail({ to: email, ...mail });
  if (!res.sent) return { ok: false, error: "Versturen mislukt — probeer het later opnieuw." };
  await recordSentEmail({
    kind: "reminder",
    toEmail: email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    contactId: doc.contactId,
    documentId: doc.id,
  });

  await db
    .update(documents)
    .set({ paymentReminderAt: new Date(), reminderLevel: lvl, updatedAt: new Date() })
    .where(eq(documents.id, id));
  await db.insert(activities).values({
    type: "email",
    subject: `${REMINDER_NAME[lvl]} verstuurd — ${doc.docNumber ?? ""}`,
    authorId: actor.id,
    body: `Verstuurd naar ${email}. Openstaand ${formatEUR(open)}${
      doc.dueDate ? ` · vervallen op ${formatDate(doc.dueDate)}` : ""
    }.`,
    documentId: doc.id,
    contactId: doc.contactId,
  });
  revalidatePath(`/documents/${id}`);
  revalidatePath("/invoices");
  if (doc.contactId) revalidatePath(`/contacts/${doc.contactId}`);
  return { ok: true };
}

/**
 * Verzamelherinnering: alle openstaande facturen van één klant in ÉÉN mail met
 * een totaaloverzicht. Openstaande creditnota's worden meegenomen (verlagen het
 * totaal). Niveau loopt automatisch op tenzij handmatig gekozen.
 */
export async function sendAccountReminder(
  contactId: string,
  level?: ReminderLevel,
): Promise<{ ok: boolean; error?: string }> {
  const actor = await requireUser();
  const contact = await db.query.contacts.findFirst({
    where: eq(contacts.id, contactId),
    columns: { name: true, email: true, preferredLanguage: true },
  });
  if (!contact?.email) return { ok: false, error: "Geen e-mailadres bij de klant bekend." };

  const docs = await db.query.documents.findMany({
    where: and(
      eq(documents.contactId, contactId),
      inArray(documents.kind, ["invoice", "creditnote"]),
      ne(documents.status, "void"),
    ),
    columns: {
      id: true,
      kind: true,
      docNumber: true,
      dueDate: true,
      totalEur: true,
      paidEur: true,
      status: true,
      reminderLevel: true,
    },
  });

  const openOf = (d: (typeof docs)[number]) => Number(d.totalEur ?? 0) - Number(d.paidEur ?? 0);
  const invoices = docs.filter(
    (d) => d.kind === "invoice" && d.status !== "draft" && openOf(d) > 0.01,
  );
  const credits = docs.filter(
    (d) => d.kind === "creditnote" && d.status !== "draft" && d.status !== "rejected" && openOf(d) > 0.01,
  );
  if (invoices.length === 0) {
    return { ok: false, error: "Geen openstaande facturen voor deze klant." };
  }

  const invoiceTotal = invoices.reduce((s, d) => s + openOf(d), 0);
  const creditTotal = credits.reduce((s, d) => s + openOf(d), 0);
  const total = invoiceTotal - creditTotal;

  const lvl: ReminderLevel =
    level ??
    (Math.min(3, Math.max(0, ...invoices.map((d) => d.reminderLevel ?? 0)) + 1) as ReminderLevel);

  const mail = accountReminderEmail({
    lang: contact.preferredLanguage,
    contactName: contact.name,
    level: lvl,
    invoices: invoices.map((d) => ({
      docNumber: d.docNumber ?? "—",
      dueDate: d.dueDate ? formatDate(d.dueDate) : "—",
      amount: formatEUR(openOf(d)),
    })),
    credits: credits.map((d) => ({
      docNumber: d.docNumber ?? "—",
      amount: `− ${formatEUR(openOf(d))}`,
    })),
    total: formatEUR(total),
  });
  const res = await sendEmail({ to: contact.email, ...mail });
  if (!res.sent) return { ok: false, error: "Versturen mislukt — probeer het later opnieuw." };
  await recordSentEmail({
    kind: "reminder",
    toEmail: contact.email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    contactId,
  });

  // Markeer alle meegestuurde facturen + log één activiteit bij de klant.
  await db
    .update(documents)
    .set({ paymentReminderAt: new Date(), reminderLevel: lvl, updatedAt: new Date() })
    .where(
      inArray(
        documents.id,
        invoices.map((d) => d.id),
      ),
    );
  await db.insert(activities).values({
    type: "email",
    subject: `Verzamelherinnering verstuurd (${REMINDER_NAME[lvl]})`,
    authorId: actor.id,
    body: `${invoices.length} factu${invoices.length === 1 ? "ur" : "ren"}${
      credits.length ? ` − ${credits.length} creditnota('s)` : ""
    } · totaal te voldoen ${formatEUR(total)}. Naar ${contact.email}.`,
    contactId,
  });
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath("/invoices");
  return { ok: true };
}

/** Onderwerp waarmee een offerte-herinnering in de tijdlijn komt; ook de teller leest hierop. */
const OFFERTE_HERINNERING = "Offerte-herinnering";

const KLANT_DATUM: Record<string, string> = { nl: "nl-NL", en: "en-GB", es: "es-ES", de: "de-DE" };

/**
 * Herinnering bij een verstuurde offerte waar de klant (nog) niet op reageerde:
 * "goed ontvangen? nog vragen?" met de link naar de offerte. Optioneel verlengt
 * de medewerker de geldigheid (geldig-tot + klant-link) en voegt een eigen regel
 * toe. Altijd een expliciete actie — er gaat hier niets automatisch.
 */
export async function sendQuoteReminderNow(
  id: string,
  formData: FormData,
): Promise<{ ok: boolean; error?: string; count?: number }> {
  const actor = await requireUser();
  const doc = await db.query.documents.findFirst({
    where: and(eq(documents.id, id), eq(documents.kind, "estimate")),
    columns: {
      id: true,
      docNumber: true,
      title: true,
      status: true,
      sentAt: true,
      dueDate: true,
      acceptedAt: true,
      rejectedAt: true,
      acceptToken: true,
      acceptTokenExpiresAt: true,
      contactId: true,
    },
    with: { contact: { columns: { name: true, email: true, preferredLanguage: true } } },
  });
  if (!doc) return { ok: false, error: "Offerte niet gevonden." };
  if (!doc.sentAt || !doc.acceptToken) return { ok: false, error: "Deze offerte is nog niet verstuurd — verstuur 'm eerst." };
  if (doc.acceptedAt) return { ok: false, error: "De klant heeft deze offerte al geaccepteerd." };
  if (doc.rejectedAt) return { ok: false, error: "De klant heeft deze offerte afgewezen." };
  const to = String(formData.get("to") ?? "").trim() || doc.contact?.email || "";
  if (!to) return { ok: false, error: "Geen e-mailadres bij de klant bekend." };
  if (!z.string().email().safeParse(to).success) return { ok: false, error: "Ongeldig e-mailadres." };

  // Geldig tot: leeg = laten zoals het is; een datum in de toekomst verlengt.
  const geldigTot = String(formData.get("validUntil") ?? "").trim();
  if (geldigTot && !/^\d{4}-\d{2}-\d{2}$/.test(geldigTot)) return { ok: false, error: "Ongeldige datum bij 'geldig tot'." };
  const vandaag = new Date().toISOString().slice(0, 10);
  if (geldigTot && geldigTot < vandaag) return { ok: false, error: "'Geldig tot' ligt in het verleden." };
  const nieuweDue = geldigTot || doc.dueDate || null;
  const note = String(formData.get("note") ?? "").trim().slice(0, 2000);

  const eerdere = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(activities)
    .where(and(eq(activities.documentId, id), sql`${activities.subject} like ${OFFERTE_HERINNERING + "%"}`));
  const count = (eerdere[0]?.n ?? 0) + 1;

  const lang = doc.contact?.preferredLanguage ?? null;
  const loc = KLANT_DATUM[lang ?? ""] ?? "en-GB";
  const mail = quoteReminderEmail({
    lang,
    contactName: doc.contact?.name,
    docNumber: doc.docNumber ?? "",
    title: doc.title,
    url: `${await baseUrl()}/offerte/${doc.acceptToken}`,
    sentOn: formatDate(doc.sentAt, loc),
    validUntil: nieuweDue && nieuweDue >= vandaag ? formatDate(nieuweDue, loc) : null,
    note,
    count,
  });
  const res = await sendEmail({ to, ...mail });
  if (!res.sent) return { ok: false, error: "Versturen mislukt — probeer het later opnieuw." };
  await recordSentEmail({
    kind: "reminder",
    toEmail: to,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    contactId: doc.contactId,
    documentId: doc.id,
  });

  // Verlengen: geldig-tot naar de nieuwe datum, en de klant-link minstens tot
  // een week daarna, zodat de link niet eerder dood is dan de offerte.
  if (geldigTot && geldigTot !== doc.dueDate) {
    const linkTot = new Date(`${geldigTot}T23:59:59Z`).getTime() + 7 * 86_400_000;
    await db
      .update(documents)
      .set({
        dueDate: geldigTot,
        acceptTokenExpiresAt: new Date(Math.max(linkTot, doc.acceptTokenExpiresAt?.getTime() ?? 0)),
        updatedAt: new Date(),
      })
      .where(eq(documents.id, id));
  } else if (doc.acceptTokenExpiresAt && doc.acceptTokenExpiresAt.getTime() < Date.now() + 14 * 86_400_000) {
    // De link mag niet verlopen vlak nadat we de klant ernaar verwijzen.
    await db
      .update(documents)
      .set({ acceptTokenExpiresAt: new Date(Date.now() + 14 * 86_400_000), updatedAt: new Date() })
      .where(eq(documents.id, id));
  }

  await db.insert(activities).values({
    type: "email",
    subject: `${OFFERTE_HERINNERING} ${count === 1 ? "" : `(${count}e) `}verstuurd — ${doc.docNumber ?? ""}`,
    authorId: actor.id,
    body: [
      `Verstuurd naar ${to}.`,
      geldigTot && geldigTot !== doc.dueDate ? `Geldigheid verlengd tot ${formatDate(geldigTot)}.` : "",
      note ? `Eigen regel: ${note}` : "",
    ]
      .filter(Boolean)
      .join(" "),
    documentId: doc.id,
    contactId: doc.contactId,
  });
  revalidatePath(`/documents/${id}`);
  revalidatePath("/estimates");
  if (doc.contactId) revalidatePath(`/contacts/${doc.contactId}`);
  return { ok: true, count };
}

/** Stuur NU handmatig een review-verzoek (Google-review) naar een klant. */
export async function sendReviewRequestNow(
  contactId: string,
): Promise<{ ok: boolean; error?: string }> {
  const actor = await requireUser();
  const contact = await db.query.contacts.findFirst({
    where: eq(contacts.id, contactId),
    columns: { name: true, email: true, preferredLanguage: true },
  });
  if (!contact?.email) return { ok: false, error: "Geen e-mailadres bij de klant bekend." };

  const mail = reviewRequestEmail({
    lang: contact.preferredLanguage,
    contactName: contact.name,
    reviewUrl: REVIEW_URL,
  });
  const res = await sendEmail({ to: contact.email, ...mail });
  if (!res.sent) return { ok: false, error: "Versturen mislukt — probeer het later opnieuw." };
  await recordSentEmail({
    kind: "review",
    toEmail: contact.email,
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    contactId,
  });

  // Markeer de recentste afgeleverde pakbon, zodat de automatische cron niet dubbel vraagt.
  const lastDelivered = await db.query.documents.findFirst({
    where: and(
      eq(documents.contactId, contactId),
      eq(documents.kind, "deliverynote"),
      isNotNull(documents.deliveredAt),
    ),
    columns: { id: true },
    orderBy: desc(documents.deliveredAt),
  });
  if (lastDelivered) {
    await db
      .update(documents)
      .set({ reviewRequestedAt: new Date(), updatedAt: new Date() })
      .where(eq(documents.id, lastDelivered.id));
  }
  await db.insert(activities).values({
    type: "email",
    subject: "Review-verzoek verstuurd",
    authorId: actor.id,
    body: `Handmatig verstuurd naar ${contact.email}.`,
    contactId,
  });
  revalidatePath(`/contacts/${contactId}`);
  return { ok: true };
}

/**
 * Blokkeert het versturen/goedkeuren van een factuur (of creditnota) als de
 * klantgegevens niet compleet zijn: naam, NIF/CIF of buitenlands btw-nummer, en
 * een volledig adres. Redirect terug naar het document met een foutmelding.
 */
async function assertInvoiceClientComplete(docId: string) {
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, docId),
    columns: { kind: true, contactId: true, companyId: true },
  });
  if (!doc || (doc.kind !== "invoice" && doc.kind !== "creditnote")) return;
  const contact = doc.contactId
    ? await db.query.contacts.findFirst({
        where: eq(contacts.id, doc.contactId),
        columns: { name: true, taxId: true, companyId: true, addressLine: true, postalCode: true, city: true, country: true },
      })
    : null;
  // Bedrijf: van de factuur zelf, anders dat van het contact (zakelijke klant) —
  // zelfde volgorde als de PDF-route, anders vragen we een NIE/BSN van een SL.
  const companyId = doc.companyId ?? contact?.companyId ?? null;
  const company = companyId
    ? await db.query.companies.findFirst({
        where: eq(companies.id, companyId),
        columns: { name: true, vatNumber: true, addressLine: true, postalCode: true, city: true, country: true },
      })
    : null;
  const missing = missingBillingFields(contact, company);
  if (missing.length) {
    redirect(`/documents/${docId}?fout=${encodeURIComponent(`Klantgegevens onvolledig — vul eerst aan: ${missing.join(", ")}`)}`);
  }
}

export async function setDocumentStatus(id: string, formData: FormData) {
  const user = await requireUser();
  const status = String(formData.get("status") ?? "");
  if (!(STATUSES as readonly string[]).includes(status)) return;

  // Factuur mag niet verstuurd/betaald gemarkeerd worden bij incomplete klant.
  if (status === "sent" || status === "paid") await assertInvoiceClientComplete(id);
  // Vooruit mag (geaccepteerd → betaald/vervallen), terug naar concept niet:
  // een ondertekende overeenkomst is geen concept meer.
  if (status === "draft" || status === "rejected") await assertNotLocked(id, `terugzetten naar "${status}"`);

  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { totalEur: true, kind: true, dealId: true, holdedId: true, sentAt: true, projectId: true, docNumber: true, isAdvance: true, stockAppliedAt: true },
  });
  if (!doc) return;

  const patch: { status: (typeof STATUSES)[number]; paidEur?: string; sentAt?: Date } = {
    status: status as (typeof STATUSES)[number],
  };
  if (status === "paid") patch.paidEur = doc.totalEur;
  if (status === "draft" || status === "sent" || status === "rejected" || status === "void") {
    patch.paidEur = "0";
  }
  // Handmatig op "verstuurd" zetten (bv. factuur persoonlijk/per app afgegeven):
  // stempel ook de verzenddatum, zodat het systeem 'm echt als verstuurd kent —
  // net als de "Versturen"-knop. Bestaande datum niet overschrijven.
  if (status === "sent" && !doc.sentAt) patch.sentAt = new Date();

  await db.update(documents).set(patch).where(eq(documents.id, id));

  // Akkoord op een gecalculeerde verbouwings-offerte → project inrichten
  // (aanneemsom, contractdatum, budgetregels). Best-effort: een fout hier mag
  // de statuswijziging zelf niet blokkeren.
  if (status === "accepted" && doc.kind === "estimate") {
    try {
      await richtProjectInNaAkkoord(id, user?.id ?? null);
    } catch (e) {
      console.error("[setDocumentStatus] project inrichten na akkoord mislukt:", e);
    }
  }

  // Betaling doorzetten naar Holded — alleen verkoopfacturen, best-effort.
  // NOOIT dubbel: lees eerst de betaalstand in Holded en registreer enkel het
  // nog openstaande bedrag; sla over als Holded 'm al (volledig) betaald heeft
  // (bv. automatisch afgeboekt via bankkoppeling).
  // Staat standaard uit (zie lib/holded/auto-push.ts): afboeken doen we in Holded zelf.
  if (status === "paid" && doc.kind === "invoice" && doc.holdedId && holdedAutoPushEnabled()) {
    try {
      const h = await holded.documents.get("invoice", doc.holdedId);
      const alreadyPaid = Number(h.paymentsTotal ?? 0);
      const holdedTotal = Number(h.total ?? doc.totalEur ?? 0);
      const open = Math.round((holdedTotal - alreadyPaid) * 100) / 100;
      if (h.status !== 1 && open > 0.01) {
        await holded.documents.pay("invoice", doc.holdedId, {
          date: Math.floor(Date.now() / 1000),
          amount: open,
          desc: "Betaald via Habitat CRM",
        });
      }
    } catch (e) {
      console.error("[setDocumentStatus] Holded pay-push failed:", e);
    }
  }
  await syncDealFromDocument(doc.dealId, { kind: doc.kind, status, totalEur: doc.totalEur });

  // Betaalde factuur, creditnota of voorschot → ontvangst op het project, zodat
  // "Ontvangen van klant" klopt zonder dat iemand het nog een keer intikt.
  // Gold eerst alleen voor voorschotten; een gewone betaalde factuur bleef
  // daardoor buiten de geldstroom van het project staan.
  if (doc.projectId) {
    await syncProjectReceiptFromDocument(id);
    // Een voorschotregel van vóór de documentkoppeling heeft geen document_id;
    // die verdwijnt dus niet automatisch als de betaling wordt teruggedraaid.
    if (status !== "paid" && status !== "partially_paid") {
      await db
        .delete(projectPayments)
        .where(
          and(
            eq(projectPayments.projectId, doc.projectId),
            isNull(projectPayments.documentId),
            eq(projectPayments.description, `Voorschot ${doc.docNumber ?? id.slice(0, 8)}`),
          ),
        );
    }
    revalidatePath(`/projects/${doc.projectId}`);
  }

  // Voorraad sluitend: een factuur boekt de voorraad automatisch af zodra hij
  // verzonden of betaald is. Idempotent + per-deal-bescherming zit in de helper,
  // dus dubbel aanroepen (sent → later paid) is veilig.
  if (boektVoorraadAf(doc.kind) && (status === "sent" || status === "paid")) {
    await bookStockOutInternal(id, user.id, { auto: true });
  } else if (doc.kind === "creditnote" && (status === "sent" || status === "paid")) {
    // Creditnota = retour → voorraad weer bijboeken (idempotent).
    await bookStockInForCreditNote(id, user.id, { auto: true });
  } else if ((status === "void" || status === "draft") && doc.stockAppliedAt) {
    // Geannuleerd of terug naar concept terwijl de voorraad al geboekt was →
    // boeking richting-bewust terugdraaien; anders blijft de voorraad scheef
    // staan (en blokkeert de achtergebleven marker de keten-guard voorgoed).
    await reverseStockOutFromDocument(id);
  }

  revalidateAround(doc.kind as DocKind, id);
}

/**
 * Markeer een factuur/creditnota handmatig als **verstuurd** — zonder mail.
 * Voor wanneer je 'm persoonlijk of per app hebt afgegeven: het systeem weet dan
 * dat 'ie de deur uit is (status → verstuurd + verzenddatum) en de voorraad wordt
 * sluitend afgeboekt (factuur) of teruggeboekt (creditnota). Idempotent.
 *
 * Dit is het bewezen-betrouwbare pad (vaste knop, geen dropdown-veld dat kan
 * wegvallen) en spiegelt `markDocumentSent`, alleen zonder e-mail/PDF.
 */
export async function markDocumentSentNoEmail(id: string) {
  const user = await requireUser();
  await assertInvoiceClientComplete(id);
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { kind: true, status: true, sentAt: true, dealId: true, totalEur: true },
  });
  if (!doc) return;
  if (doc.kind !== "invoice" && doc.kind !== "creditnote" && doc.kind !== "fondos") return;

  await db
    .update(documents)
    .set({
      // Een al-betaalde/geannuleerde status niet terugzetten naar 'sent'.
      status: doc.status === "draft" || doc.status === "void" ? "sent" : doc.status,
      sentAt: doc.sentAt ?? new Date(),
      updatedAt: new Date(),
    })
    .where(eq(documents.id, id));

  if (boektVoorraadAf(doc.kind)) {
    await bookStockOutInternal(id, user.id, { auto: true });
  } else if (doc.kind === "creditnote") {
    await bookStockInForCreditNote(id, user.id, { auto: true });
  }

  await syncDealFromDocument(doc.dealId, { kind: doc.kind, status: "sent", totalEur: doc.totalEur });
  revalidateAround(doc.kind as DocKind, id);
}

/**
 * Offerte-producten alvast (de)reserveren — zet/wist `reservedAt`. Gereserveerde
 * offertes tellen mee als gereserveerde voorraad (lib/stock), zodat je op het
 * dashboard ziet wat er besteld moet worden, ook vóór acceptatie.
 */
export async function toggleReserveEstimate(id: string) {
  await requireUser();
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { id: true, kind: true, reservedAt: true, projectId: true },
  });
  if (!doc || doc.kind !== "estimate") return;
  await db
    .update(documents)
    .set({ reservedAt: doc.reservedAt ? null : new Date(), updatedAt: new Date() })
    .where(eq(documents.id, id));
  revalidatePath(`/documents/${id}`);
  revalidatePath("/");
  revalidatePath("/products");
  if (doc.projectId) revalidatePath(`/projects/${doc.projectId}`);
}

/**
 * Getekende overeenkomst = op slot.
 *
 * De handtekening verwijst naar een bevroren kopie van de offerte, dus het
 * bewijs overleeft een wijziging sowieso. Maar een document dat je nog kunt
 * bewerken nádat de klant getekend heeft nodigt uit tot precies de verwarring
 * die we willen voorkomen. Ontgrendelen kan, met een reden die wordt vastgelegd.
 */
async function assertNotLocked(id: string, wat: string): Promise<void> {
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { lockedAt: true, unlockedAt: true, docNumber: true },
  });
  if (doc?.lockedAt && !doc.unlockedAt) {
    throw new Error(
      `Offerte ${doc.docNumber ?? ""} is ondertekend door de klant en staat op slot; ${wat} kan niet. Ontgrendel hem eerst met een reden.`.trim(),
    );
  }
}

/**
 * Zet "contract vereist" aan of uit. Standaard aan voor offertes uit de
 * calculator (daar ontstaat een volledige verbouwing); handmatig voor de rest.
 */
export async function toggleContractRequired(id: string) {
  await requireUser();
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { id: true, kind: true, requiresContract: true, signature: true },
  });
  if (!doc || doc.kind !== "estimate") return;
  // Na ondertekening is het geen keuze meer.
  if (doc.signature) return;
  await db
    .update(documents)
    .set({ requiresContract: !doc.requiresContract, updatedAt: new Date() })
    .where(eq(documents.id, id));
  revalidatePath(`/documents/${id}`);
}

/** Ontgrendel een ondertekende offerte — alleen met reden, en die wordt gelogd. */
export async function unlockDocument(id: string, formData: FormData) {
  const user = await requireUser();
  const reden = String(formData.get("reason") ?? "").trim().slice(0, 500);
  if (!reden) redirect(`/documents/${id}?fout=reden-verplicht`);
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { id: true, docNumber: true, dealId: true, contactId: true, lockedAt: true },
  });
  if (!doc?.lockedAt) return;
  await db
    .update(documents)
    .set({ unlockedAt: new Date(), unlockedBy: user.id, updatedAt: new Date() })
    .where(eq(documents.id, id));
  await db.insert(activities).values({
    type: "note",
    subject: `Ondertekende offerte ${doc.docNumber ?? ""} ontgrendeld`.trim(),
    body: `Reden: ${reden}`,
    documentId: doc.id,
    dealId: doc.dealId,
    contactId: doc.contactId,
    authorId: user.id,
  });
  revalidatePath(`/documents/${id}`);
}

export async function deleteDocument(id: string) {
  await requireUser();
  await assertNotLocked(id, "verwijderen");
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { kind: true, status: true, stockAppliedAt: true },
  });
  if (!doc) redirect("/quotes");
  // Veilig verwijderen: offertes mogen altijd weg; facturen e.d. alleen zolang
  // ze nog concept zijn. Verstuurde/betaalde facturen blijven beschermd.
  const deletable = doc.kind === "estimate" || doc.status === "draft";
  if (!deletable) {
    redirect(`/documents/${id}?verwijderen=beschermd`);
  }
  // Hangt er nog een voorraadboeking aan (bv. verstuurd geweest en terug naar
  // concept gezet)? Eerst terugdraaien — anders verdwijnt de afboeking spoorloos.
  if (doc.stockAppliedAt) {
    await reverseStockOutFromDocument(id);
  }
  // Holded-koppeling opruimen zodat het document niet terug-synct.
  await db
    .delete(holdedSyncMap)
    .where(and(eq(holdedSyncMap.entityType, "document"), eq(holdedSyncMap.localId, id)));
  await db.delete(documents).where(eq(documents.id, id));
  revalidateAround(doc.kind as DocKind);
  redirect(listPathFor(doc.kind as DocKind));
}

/** Mark a document as sent, generate (or reuse) the public accept link, e-mail the client. */
export async function sendDocument(id: string) {
  const user = await requireUser();
  // Een factuur mailen is hetzelfde moment als 'm op verstuurd zetten: zonder
  // volledige klantgegevens (naam, NIF/CIF, adres) is dat in Spanje geen geldige
  // factuur. Deze guard ontbrak hier, waardoor mailen de controle omzeilde.
  await assertInvoiceClientComplete(id);
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    with: {
      contact: {
        columns: {
          email: true,
          name: true,
          companyId: true,
          preferredLanguage: true,
          addressLine: true,
          postalCode: true,
          city: true,
          taxId: true,
        },
      },
    },
  });
  if (!doc) return;

  const token = doc.acceptToken ?? newToken();
  const url = `${await baseUrl()}/offerte/${token}`;
  const kindLabel =
    doc.kind === "invoice" ? "Factuur" : doc.kind === "fondos" ? "Provision-de-fondos" : doc.kind === "creditnote" ? "Creditnota" : "Offerte";

  await db
    .update(documents)
    .set({
      acceptToken: token,
      // De offerte is 30 dagen geldig; de link krijgt 45 zodat een verlopen link
      // een uitzondering is en geen dagelijks gedoe. Opnieuw versturen ververst.
      acceptTokenExpiresAt: new Date(Date.now() + 45 * 86_400_000),
      sentAt: new Date(),
      // Don't downgrade a paid invoice etc.
      status: doc.status === "draft" || doc.status === "void" ? "sent" : doc.status,
    })
    .where(eq(documents.id, id));

  // Voorraad sluitend: een verstuurde factuur boekt de voorraad af (idempotent
  // + per-deal-bescherming in de helper, dus veilig als 'ie al geboekt was).
  if (boektVoorraadAf(doc.kind)) {
    await bookStockOutInternal(id, user.id, { auto: true });
  } else if (doc.kind === "creditnote") {
    await bookStockInForCreditNote(id, user.id, { auto: true });
  }

  let emailNote = doc.contact?.email
    ? `naar ${doc.contact.email}`
    : "geen e-mailadres bij het contact";
  if (doc.contact?.email) {
    const mail = offerteEmail({
      lang: doc.contact.preferredLanguage,
      kind: doc.kind,
      docNumber: doc.docNumber ?? "",
      title: doc.title,
      contactName: doc.contact.name,
      url,
    });
    // Genereer de PDF en stuur 'm als bijlage mee (i.p.v. alleen een link).
    let attachments:
      | { filename: string; content: Uint8Array; contentType: string }[]
      | undefined;
    try {
      const cId = doc.companyId ?? doc.contact?.companyId ?? null;
      const company = cId
        ? await db.query.companies.findFirst({
            where: eq(companies.id, cId),
            columns: { name: true, vatNumber: true, addressLine: true, postalCode: true, city: true },
          })
        : null;
      const { line: addrLine, region: addrRegion } = billingAddressLines(company, doc.contact);
      const buf = await renderDocumentPdf({
        kind: doc.kind,
        docNumber: doc.docNumber,
        title: doc.title,
        issueDate: doc.issueDate,
        dueDate: doc.dueDate,
        subtotalEur: doc.subtotalEur,
        taxEur: doc.taxEur,
        totalEur: doc.totalEur,
        items: (await enrichDocItemsForPdf(doc.items)).items,
        notes: doc.notes,
        vatReverseCharge: doc.vatReverseCharge,
        contactName: doc.contact.name ?? null,
        contactAddressLine: addrLine,
        contactAddressRegion: addrRegion,
        companyName: company?.name ?? null,
        // Bedrijfsklant heeft het btw-nummer op de company, particulier op het
    // contact zelf. Zonder die tweede bron blijft CIF/NIF leeg op de PDF terwijl
    // de validatie het contact-NIF wél als geldig ziet — een factuur zonder
    // fiscaal nummer is in Spanje niet in orde.
    contactVat: company?.vatNumber ?? doc.contact?.taxId ?? null,
        locale: doc.contact.preferredLanguage ?? "es",
      });
      attachments = [
        {
          filename: `${kindLabel}-${doc.docNumber ?? doc.id.slice(0, 8)}.pdf`,
          content: new Uint8Array(buf),
          contentType: "application/pdf",
        },
      ];
    } catch (err) {
      console.warn("[habitat-crm] kon PDF niet genereren voor mail:", err);
    }
    // Bijlagen (bv. kozijn-tekeningen) meesturen naar de klant.
    for (const att of doc.attachments ?? []) {
      const f = await fetchDocumentFileBytes(att.path);
      if (!f) continue;
      attachments = attachments ?? [];
      attachments.push({ filename: att.name, content: f.bytes, contentType: att.contentType || f.contentType });
    }
    const res = await sendEmail({ to: doc.contact.email, ...mail, attachments });
    if (!res.sent) emailNote += " (mail nog niet ingesteld — link handmatig versturen)";
  }

  await db.insert(activities).values({
    type: "email",
    subject: `${kindLabel} ${doc.docNumber ?? ""} verstuurd`,
    body: `Klant-link: ${url}\nE-mail: ${emailNote}`,
    documentId: id,
    dealId: doc.dealId,
    contactId: doc.contactId,
    authorId: user.id,
  });

  await syncDealFromDocument(doc.dealId, { kind: doc.kind, status: "sent", totalEur: doc.totalEur });
  revalidateAround(doc.kind as DocKind, id);
}

/** Versturen vanuit het preview-scherm: aangepast onderwerp/bericht + extra bijlagen. */
export async function sendDocumentCustom(id: string, formData: FormData) {
  const user = await requireUser();
  await assertInvoiceClientComplete(id);
  const doc = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    with: {
      contact: {
        columns: {
          email: true,
          name: true,
          companyId: true,
          preferredLanguage: true,
          addressLine: true,
          postalCode: true,
          city: true,
          taxId: true,
        },
      },
    },
  });
  if (!doc) return;

  const to = String(formData.get("to") ?? "").trim() || doc.contact?.email || "";
  const subject = String(formData.get("subject") ?? "").trim();
  const message = String(formData.get("message") ?? "").trim();

  const token = doc.acceptToken ?? newToken();
  const url = `${await baseUrl()}/offerte/${token}`;
  const kindLabel =
    doc.kind === "invoice" ? "Factuur" : doc.kind === "fondos" ? "Provision-de-fondos" : doc.kind === "creditnote" ? "Creditnota" : "Offerte";

  await db
    .update(documents)
    .set({
      acceptToken: token,
      acceptTokenExpiresAt: new Date(Date.now() + 45 * 86_400_000),
      sentAt: new Date(),
      status: doc.status === "draft" || doc.status === "void" ? "sent" : doc.status,
    })
    .where(eq(documents.id, id));

  // Extra bijlagen NU uitlezen — in de achtergrondtaak is formData niet meer betrouwbaar.
  const extras: { filename: string; content: Uint8Array; contentType: string }[] = [];
  for (const f of formData.getAll("extra")) {
    if (f instanceof File && f.size > 0) {
      extras.push({
        filename: f.name,
        content: new Uint8Array(await f.arrayBuffer()),
        contentType: f.type || "application/octet-stream",
      });
    }
  }

  // Geen e-mailadres → niets te versturen; meteen afronden.
  if (!to) {
    await db.insert(activities).values({
      type: "email",
      subject: `${kindLabel} ${doc.docNumber ?? ""} verstuurd`,
      body: `Klant-link: ${url}\nE-mail: geen e-mailadres bij het contact`,
      documentId: id,
      dealId: doc.dealId,
      contactId: doc.contactId,
      authorId: user.id,
    });
    await syncDealFromDocument(doc.dealId, { kind: doc.kind, status: "sent", totalEur: doc.totalEur });
    revalidateAround(doc.kind as DocKind, id);
    redirect(`/documents/${id}?verzonden=geenadres`);
  }

  const cId = doc.companyId ?? doc.contact?.companyId ?? null;
  const company = cId
    ? await db.query.companies.findFirst({
        where: eq(companies.id, cId),
        columns: { name: true, vatNumber: true, addressLine: true, postalCode: true, city: true },
      })
    : null;
  const { line: addrLine, region: addrRegion } = billingAddressLines(company, doc.contact);

  // PDF genereren + mail versturen gebeurt ná de response (gebruiker keert meteen
  // terug). Voorkomt het "er gebeurt niks"-gevoel en dus dubbele verzendingen.
  after(async () => {
    const attachments: { filename: string; content: Uint8Array; contentType: string }[] = [];
    try {
      const buf = await renderDocumentPdf({
        kind: doc.kind,
        docNumber: doc.docNumber,
        title: doc.title,
        issueDate: doc.issueDate,
        dueDate: doc.dueDate,
        subtotalEur: doc.subtotalEur,
        taxEur: doc.taxEur,
        totalEur: doc.totalEur,
        items: (await enrichDocItemsForPdf(doc.items)).items,
        notes: doc.notes,
        vatReverseCharge: doc.vatReverseCharge,
        contactName: doc.contact?.name ?? null,
        contactAddressLine: addrLine,
        contactAddressRegion: addrRegion,
        companyName: company?.name ?? null,
        // Bedrijfsklant heeft het btw-nummer op de company, particulier op het
    // contact zelf. Zonder die tweede bron blijft CIF/NIF leeg op de PDF terwijl
    // de validatie het contact-NIF wél als geldig ziet — een factuur zonder
    // fiscaal nummer is in Spanje niet in orde.
    contactVat: company?.vatNumber ?? doc.contact?.taxId ?? null,
        locale: doc.contact?.preferredLanguage ?? "es",
      });
      attachments.push({
        filename: `${kindLabel}-${doc.docNumber ?? doc.id.slice(0, 8)}.pdf`,
        content: new Uint8Array(buf),
        contentType: "application/pdf",
      });
    } catch (err) {
      console.warn("[habitat-crm] kon PDF niet genereren voor mail:", err);
    }
    attachments.push(...extras);
    // Persistente bijlagen (kozijn-tekeningen) altijd meesturen.
    for (const att of doc.attachments ?? []) {
      const f = await fetchDocumentFileBytes(att.path);
      if (f) attachments.push({ filename: att.name, content: f.bytes, contentType: att.contentType || f.contentType });
    }

    const mail = offerteEmail({
      lang: doc.contact?.preferredLanguage,
      kind: doc.kind,
      docNumber: doc.docNumber ?? "",
      title: doc.title,
      contactName: doc.contact?.name,
      url,
      subject: subject || null,
      message: message || null,
    });

    let sent = false;
    try {
      const res = await sendEmail({ to, ...mail, attachments });
      sent = res.sent;
    } catch (err) {
      console.error("[habitat-crm] achtergrond-verzending mislukt:", err);
    }

    await db.insert(activities).values({
      type: "email",
      subject: `${kindLabel} ${doc.docNumber ?? ""} verstuurd`,
      body: `Klant-link: ${url}\nE-mail: ${sent ? `verzonden naar ${to}` : `mislukt of niet ingesteld (${to})`}`,
      documentId: id,
      dealId: doc.dealId,
      contactId: doc.contactId,
      authorId: user.id,
    });
  });

  await syncDealFromDocument(doc.dealId, { kind: doc.kind, status: "sent", totalEur: doc.totalEur });
  revalidateAround(doc.kind as DocKind, id);
  redirect(`/documents/${id}?verzonden=bezig`);
}

/** Create a draft invoice copied from an (accepted) estimate. */
export async function createInvoiceFromEstimate(estimateId: string, formData?: FormData) {
  await requireUser();
  const est = await db.query.documents.findFirst({ where: eq(documents.id, estimateId) });
  if (!est) return;

  // Twee manieren om (deels) te factureren:
  //  - per FASE: alle regels met die fase-sleutel, tegen volle prijs (`phase`-veld);
  //  - per PERCENTAGE: alle regels geschaald met X% (bv. 50% aanbetaling).
  const phaseKey = String(formData?.get("phase") ?? "").trim();
  const rawPct = Number(formData?.get("percentage") ?? 100);
  const pct = Number.isFinite(rawPct) && rawPct > 0 && rawPct <= 100 ? rawPct : 100;
  const factor = pct / 100;

  const baseItems = normalizeDocItems(est.items);

  let items = baseItems;
  let coveredPhase: string | null = null;
  let titleSuffix = "";
  if (phaseKey) {
    items = baseItems.filter((it) => (it.phase ?? "") === phaseKey);
    if (items.length === 0) {
      redirect(`/documents/${estimateId}?fase=leeg`);
    }
    coveredPhase = phaseKey;
    const phaseLabel =
      (Array.isArray(est.phases) ? est.phases.find((p) => p.key === phaseKey)?.label : undefined) ?? phaseKey;
    titleSuffix = ` — ${phaseLabel}`;
  } else if (pct !== 100) {
    items = baseItems.map((it) => ({ ...it, price: Math.round(Number(it.price) * factor * 100) / 100 }));
    titleSuffix = ` — ${pct}% van ${est.docNumber ?? "offerte"}`;
  }

  // Reeds betaalde, nog niet verrekende voorschotten verrekenen als negatieve
  // regels. Zelfde semantiek als de nieuwe-factuur-pagina: aftrek van het
  // NETTObedrag mét het btw-tarief van het voorschot (niet incl. btw als
  // 0%-regel — dat drukte de omzet en verhoogde de af te dragen btw), mét
  // `advanceRef` zodat het voorschot als verrekend gemarkeerd wordt, en met
  // filter op `advanceSettledAt` zodat een tweede deelfactuur het niet nóg
  // eens aftrekt. Naast proforma's tellen ook isAdvance-facturen en
  // fondos-documenten (die staan als isAdvance) mee.
  const paidVoorschotten = await db.query.documents.findMany({
    where: and(
      eq(documents.status, "paid"),
      isNull(documents.advanceSettledAt),
      or(eq(documents.kind, "proforma"), eq(documents.isAdvance, true)),
      est.projectId
        ? or(eq(documents.sourceDocumentId, estimateId), eq(documents.projectId, est.projectId))
        : eq(documents.sourceDocumentId, estimateId),
    ),
    columns: { id: true, docNumber: true, subtotalEur: true, taxEur: true, totalEur: true },
  });
  for (const v of paidVoorschotten) {
    const net = Number(v.subtotalEur ?? 0) || Number(v.totalEur ?? 0);
    if (net <= 0) continue;
    const rate =
      Number(v.subtotalEur ?? 0) > 0
        ? Math.round((Number(v.taxEur ?? 0) / Number(v.subtotalEur)) * 100)
        : 0;
    items = [
      ...items,
      {
        name: `Reeds betaald voorschot ${v.docNumber ?? ""}`.trim(),
        units: 1,
        price: -net,
        discount: 0,
        taxRate: rate,
        category: "materiaal",
        advanceRef: v.id,
      },
    ];
  }

  const totals = computeTotals(items);
  const round2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

  const today = new Date();
  const due = new Date(today);
  due.setDate(due.getDate() + 30);

  const { id } = await insertNumberedDocument("invoice", {
    kind: "invoice",
    status: "draft",
    sourceDocumentId: est.id, // koppeling factuur → bron-offerte
    coveredPhase,
    title: titleSuffix ? `${est.title ?? "Factuur"}${titleSuffix}` : est.title,
    contactId: est.contactId,
    companyId: est.companyId,
    dealId: est.dealId,
    propertyId: est.propertyId,
    projectId: est.projectId,
    issueDate: today.toISOString().slice(0, 10),
    dueDate: due.toISOString().slice(0, 10),
    currency: est.currency,
    subtotalEur: round2(totals.subtotal),
    taxEur: round2(totals.tax),
    totalEur: round2(totals.total),
    items,
    notes: est.notes,
  });

  // Verrekende voorschotten direct markeren (zelfde gedrag als createDocument),
  // zodat een tweede (deel)factuur ze niet nóg eens aftrekt.
  await settleReferencedAdvances(items);

  revalidateAround("invoice");
  revalidatePath(`/documents/${estimateId}`);
  redirect(`/documents/${id}/edit`);
}

/** Maak van een proforma-voorschot een echte (btw-)factuur — hier gaat de btw pas lopen. */
export async function createInvoiceFromProforma(proformaId: string) {
  await requireUser();
  const pro = await db.query.documents.findFirst({ where: eq(documents.id, proformaId) });
  if (!pro || pro.kind !== "proforma") return;

  const items = normalizeDocItems(pro.items);
  const totals = computeTotals(items);
  const round2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
  const today = new Date();
  const due = new Date(today);
  due.setDate(due.getDate() + 30);

  const { id } = await insertNumberedDocument("invoice", {
    kind: "invoice",
    status: "draft",
    // Liefst de bron-offerte (dan telt 'ie daar als gefactureerd); anders de proforma.
    sourceDocumentId: pro.sourceDocumentId ?? proformaId,
    title: pro.title ?? "Factuur",
    contactId: pro.contactId,
    companyId: pro.companyId,
    dealId: pro.dealId,
    propertyId: pro.propertyId,
    projectId: pro.projectId,
    issueDate: today.toISOString().slice(0, 10),
    dueDate: due.toISOString().slice(0, 10),
    currency: pro.currency,
    subtotalEur: round2(totals.subtotal),
    taxEur: round2(totals.tax),
    totalEur: round2(totals.total),
    items,
    notes: pro.notes,
  });

  revalidateAround("invoice");
  revalidatePath(`/documents/${proformaId}`);
  redirect(`/documents/${id}/edit`);
}

/**
 * Maak een creditnota die hoort bij een factuur. Het nummer is afgeleid van het
 * factuurnummer (FAC-2026-0011 → CN-2026-0011), zodat je altijd ziet bij welke
 * factuur de creditnota hoort. Gekoppeld via source_document_id. De regels worden
 * gekopieerd (volledige creditering) — je kunt op de volgende pagina regels
 * aanpassen of verwijderen voor een deel-creditnota.
 */
export async function createCreditNoteFromInvoice(invoiceId: string) {
  await requireUser();
  const inv = await db.query.documents.findFirst({ where: eq(documents.id, invoiceId) });
  if (!inv || inv.kind !== "invoice") return;

  // Nummer afleiden van de factuur: FAC-2026-0011 → CN-2026-0011; anders CN-<nr>.
  const invNr = (inv.docNumber ?? "").trim();
  const facMatch = invNr.match(/^FAC[-_ ]?(.+)$/i);
  const base = invNr ? `CN-${facMatch ? facMatch[1] : invNr}` : "CN";
  // Uniek houden (meerdere creditnota's bij dezelfde factuur → -2, -3, …).
  let docNumber = base;
  for (let i = 2; ; i++) {
    const exists = await db.query.documents.findFirst({
      where: eq(documents.docNumber, docNumber),
      columns: { id: true },
    });
    if (!exists) break;
    docNumber = `${base}-${i}`;
  }

  const today = new Date().toISOString().slice(0, 10);
  const [row] = await db
    .insert(documents)
    .values({
      kind: "creditnote",
      status: "draft",
      docNumber,
      sourceDocumentId: inv.id, // koppeling creditnota → factuur
      title: `Creditnota bij ${invNr || "factuur"}`,
      contactId: inv.contactId,
      companyId: inv.companyId,
      dealId: inv.dealId,
      propertyId: inv.propertyId,
      projectId: inv.projectId,
      issueDate: today,
      currency: inv.currency,
      subtotalEur: inv.subtotalEur,
      taxEur: inv.taxEur,
      totalEur: inv.totalEur,
      items: normalizeDocItems(inv.items),
      notes: inv.notes,
    })
    .returning({ id: documents.id });

  revalidateAround("creditnote");
  revalidatePath(`/documents/${invoiceId}`);
  redirect(`/documents/${row.id}/edit`);
}

/**
 * Deels gecrediteerde factuur → aangepaste factuur, kloppend voor de boekhouding.
 *
 * Waarom niet gewoon een nieuwe factuur met de creditnota als minregel: de
 * originele factuur blijft dan in Holded openstaan en het klantsaldo telt het
 * restant dubbel. Daarom maakt deze actie in één klik twee CONCEPTEN (er gaat
 * niets vanzelf de deur uit):
 *  1. een aanvullende creditnota die het RESTANT crediteert — de originele
 *     regels plus een tegenboeking van wat al gecrediteerd is, zodat het netto
 *     precies het restant is mét de juiste btw per regel, en de originele
 *     factuur (ook in Holded) volledig verrekend raakt;
 *  2. een aangepaste conceptfactuur met alle originele regels, om bij te werken
 *     naar de juiste inhoud en daarna te versturen.
 */
export async function createAdjustedInvoiceForRemainder(invoiceId: string) {
  await requireUser();
  const inv = await db.query.documents.findFirst({ where: eq(documents.id, invoiceId) });
  if (!inv || inv.kind !== "invoice") return;

  // Alleen zinvol bij een échte deelcreditering: er is al iets gecrediteerd
  // (concepten tellen niet — die zijn nooit naar de klant gegaan) én er staat
  // nog iets open.
  const credits = await db.query.documents.findMany({
    where: and(
      eq(documents.sourceDocumentId, invoiceId),
      eq(documents.kind, "creditnote"),
      notInArray(documents.status, ["void", "draft", "rejected"]),
    ),
  });
  const som = (veld: "totalEur" | "subtotalEur" | "taxEur") =>
    credits.reduce((s, c) => s + Number(c[veld] ?? 0), 0);
  const restIncl = Number(inv.totalEur ?? 0) - som("totalEur");
  if (som("totalEur") <= 0.01 || restIncl <= 0.01) return;

  // Dubbelklik-rem: bestaat er al een aangepaste factuur bij dit origineel,
  // dan niets nieuws aanmaken maar daarheen sturen.
  const alVervangen = await db.query.documents.findFirst({
    where: and(
      eq(documents.sourceDocumentId, invoiceId),
      eq(documents.kind, "invoice"),
      ne(documents.status, "void"),
    ),
    columns: { id: true },
  });
  if (alVervangen) redirect(`/documents/${alVervangen.id}/edit`);

  const invNr = (inv.docNumber ?? "").trim();
  const today = new Date().toISOString().slice(0, 10);

  // Nummer in dezelfde reeks als de eerste creditnota (CN-… met -2/-3-suffix).
  const facMatch = invNr.match(/^FAC[-_ ]?(.+)$/i);
  const basis = invNr ? `CN-${facMatch ? facMatch[1] : invNr}` : "CN";
  let cnNummer = basis;
  for (let i = 2; ; i++) {
    const bestaat = await db.query.documents.findFirst({
      where: eq(documents.docNumber, cnNummer),
      columns: { id: true },
    });
    if (!bestaat) break;
    cnNummer = `${basis}-${i}`;
  }

  // Regels van de restant-creditnota: alle originele regels + de eerdere
  // crediteringen als tegenboeking (negatieve aantallen). Zo blijft de
  // btw-uitsplitsing per regel exact kloppen.
  const restItems: DocumentLineItem[] = [
    ...normalizeDocItems(inv.items),
    ...credits.flatMap((cn) =>
      normalizeDocItems(cn.items).map((it) => ({
        ...it,
        units: -(Number(it.units) || 0),
        name: `Reeds gecrediteerd via ${cn.docNumber ?? "creditnota"}: ${it.name}`,
      })),
    ),
  ];

  const [restCn] = await db
    .insert(documents)
    .values({
      kind: "creditnote",
      status: "draft",
      docNumber: cnNummer,
      sourceDocumentId: inv.id,
      title: `Creditnota restant ${invNr || "factuur"} — vervangen door aangepaste factuur`,
      contactId: inv.contactId,
      companyId: inv.companyId,
      dealId: inv.dealId,
      propertyId: inv.propertyId,
      projectId: inv.projectId,
      issueDate: today,
      currency: inv.currency,
      subtotalEur: (Number(inv.subtotalEur ?? 0) - som("subtotalEur")).toFixed(2),
      taxEur: (Number(inv.taxEur ?? 0) - som("taxEur")).toFixed(2),
      totalEur: restIncl.toFixed(2),
      items: restItems,
      notes: `Restant-creditering van factuur ${invNr}; er volgt een aangepaste factuur.`,
    })
    .returning({ id: documents.id, docNumber: documents.docNumber });

  // De aangepaste factuur: alle originele regels, klaar om bij te werken.
  // Nummer in de gewone FAC-reeks; koppeling naar het origineel via
  // source_document_id zodat beide kanten elkaar tonen.
  const cnLijst = [...credits.map((c) => c.docNumber).filter(Boolean), restCn.docNumber].join(", ");
  const nieuw = await insertNumberedDocument("invoice", {
    kind: "invoice",
    status: "draft",
    sourceDocumentId: inv.id,
    title: `Aangepaste factuur — vervangt ${invNr || "factuur"}`,
    contactId: inv.contactId,
    companyId: inv.companyId,
    dealId: inv.dealId,
    propertyId: inv.propertyId,
    projectId: inv.projectId,
    issueDate: today,
    currency: inv.currency,
    subtotalEur: inv.subtotalEur,
    taxEur: inv.taxEur,
    totalEur: inv.totalEur,
    items: normalizeDocItems(inv.items),
    notes: [
      inv.notes?.trim(),
      `Vervangt factuur ${invNr}; die is volledig gecrediteerd via ${cnLijst}.`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  });

  revalidateAround("creditnote");
  revalidateAround("invoice");
  revalidatePath(`/documents/${invoiceId}`);
  redirect(`/documents/${nieuw.id}/edit`);
}

/**
 * Vanuit het projectscherm: keur een offerte goed → markeer 'accepted' én maak
 * direct een (concept) factuur met dezelfde regels, gekoppeld aan hetzelfde
 * project. De gereserveerde producten gaan zo van "gereserveerd" naar "verkocht".
 * Landt op de nieuwe factuur zodat die meteen verstuurd kan worden.
 */
export async function approveEstimateToInvoice(estimateId: string) {
  await requireUser();
  const est = await db.query.documents.findFirst({ where: eq(documents.id, estimateId) });
  if (!est || est.kind !== "estimate") return;

  // 1. Offerte goedkeuren.
  await db
    .update(documents)
    .set({ status: "accepted", acceptedAt: new Date(), updatedAt: new Date() })
    .where(eq(documents.id, estimateId));

  // 2. Factuur aanmaken met dezelfde regels + projectkoppeling.
  const items = normalizeDocItems(est.items);
  const totals = computeTotals(items);
  const round2 = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
  const today = new Date();
  const due = new Date(today);
  due.setDate(due.getDate() + 30);

  const { id } = await insertNumberedDocument("invoice", {
    kind: "invoice",
    status: "draft",
    sourceDocumentId: est.id, // koppeling factuur → bron-offerte
    title: est.title,
    contactId: est.contactId,
    companyId: est.companyId,
    dealId: est.dealId,
    propertyId: est.propertyId,
    projectId: est.projectId,
    issueDate: today.toISOString().slice(0, 10),
    dueDate: due.toISOString().slice(0, 10),
    currency: est.currency,
    subtotalEur: round2(totals.subtotal),
    taxEur: round2(totals.tax),
    totalEur: round2(totals.total),
    items,
    notes: est.notes,
  });

  revalidateAround("invoice");
  if (est.projectId) revalidatePath(`/projects/${est.projectId}`);
  redirect(`/documents/${id}/edit`);
}

/** Create a draft delivery note (pakbon) copied from another document's lines. */
/** Internal: clone a document as a pakbon and return the new id (no redirect). */
export async function createDeliveryNoteInternal(sourceId: string): Promise<string | null> {
  // Ook al is dit een "interne" helper: elke export in een "use server"-bestand
  // is van buitenaf aanroepbaar, dus zelf authenticeren.
  await requireUser();
  const src = await db.query.documents.findFirst({ where: eq(documents.id, sourceId) });
  if (!src) return null;

  // Idempotent: hergebruik een bestaande pakbon van dezelfde bron-factuur i.p.v.
  // een tweede aan te maken (voorkomt dubbele pakbonnen).
  const existingNote = await db.query.documents.findFirst({
    where: and(
      eq(documents.kind, "deliverynote"),
      eq(documents.sourceDocumentId, sourceId),
      ne(documents.status, "void"),
    ),
    columns: { id: true },
  });
  if (existingNote) {
    revalidatePath(`/documents/${sourceId}`);
    return existingNote.id;
  }

  const { id } = await insertNumberedDocument("deliverynote", {
    kind: "deliverynote",
    status: "draft",
    title: src.title,
    contactId: src.contactId,
    companyId: src.companyId,
    dealId: src.dealId,
    propertyId: src.propertyId,
    // Project meenemen zodat de pakbon-PDF "Project: …" toont (net als de factuur)
    // en de pakbon onder het project verschijnt.
    projectId: src.projectId,
    // Koppel de pakbon aan z'n bron (de factuur), zodat "afgeleverd" ook op de
    // factuur te zien is.
    sourceDocumentId: src.id,
    issueDate: new Date().toISOString().slice(0, 10),
    currency: src.currency,
    subtotalEur: src.subtotalEur,
    taxEur: src.taxEur,
    totalEur: src.totalEur,
    items: src.items,
    notes: src.notes,
  });

  revalidateAround("deliverynote");
  revalidatePath(`/documents/${sourceId}`);
  return id;
}

export async function createDeliveryNoteFromDocument(sourceId: string) {
  await requireUser();
  const id = await createDeliveryNoteInternal(sourceId);
  if (id) redirect(`/documents/${sourceId}?pakbon=${id}`);
}

type StockOutResult =
  | { ok: true; applied: number; negatives: string[] }
  | {
      ok: false;
      reason: "not-found" | "wrong-kind" | "no-products" | "already-booked" | "deal-already-booked";
      otherDoc?: string | null;
    };

/**
 * Voorraad **afboeken** voor een verkoopdocument (factuur óf pakbon). Idempotent
 * op twee niveaus:
 *   1. per document — atomaire claim op stockAppliedAt (geen dubbele klik),
 *   2. per deal — een aanbetalings- + restfactuur op dezelfde deal boekt samen
 *      maar één keer af (anders zou je dubbel afboeken).
 * Kit/sets worden op componentniveau afgeboekt. Negatieve voorraad wordt niet
 * geblokkeerd (backorders bestaan), maar wél gesignaleerd in de activiteit en
 * het data-gezondheidsrapport.
 */
/** Welke documenten de voorraad afboeken: facturen en provisión de fondos. */
function boektVoorraadAf(kind: string): boolean {
  return kind === "invoice" || kind === "fondos";
}

/**
 * De regels zoals ze de voorraad raken. Een factuur die een provisión de fondos
 * verrekent (regel met advanceRef) bevat vaak dezelfde producten nog eens; wat
 * die fondos al afboekte gaat er hier af, anders gaan de stuks twee keer van de
 * voorraad. Afboeken, terugdraaien en bewerken gebruiken allemaal deze functie,
 * zodat ze elkaar precies opheffen.
 */
async function voorraadRegels(items: unknown, kind: string): Promise<DocumentLineItem[]> {
  const regels = normalizeDocItems(items);
  if (kind !== "invoice") return regels;
  const refs = [...new Set(regels.map((it) => it.advanceRef).filter((r): r is string => !!r))];
  if (refs.length === 0) return regels;
  const fondos = await db.query.documents.findMany({
    where: and(inArray(documents.id, refs), eq(documents.kind, "fondos"), isNotNull(documents.stockAppliedAt)),
    columns: { items: true },
  });
  const al = new Map<string, number>();
  for (const f of fondos) for (const it of normalizeDocItems(f.items)) {
    if (it.productId && it.units) al.set(it.productId, (al.get(it.productId) ?? 0) + Number(it.units));
  }
  if (al.size === 0) return regels;
  return regels.map((it) => {
    if (!it.productId || !it.units || !al.get(it.productId)) return it;
    const af = Math.min(Number(it.units), al.get(it.productId)!);
    al.set(it.productId, al.get(it.productId)! - af);
    return { ...it, units: Number(it.units) - af };
  });
}

async function bookStockOutInternal(
  docId: string,
  userId: string,
  opts: { auto?: boolean } = {},
): Promise<StockOutResult> {
  const doc = await db.query.documents.findFirst({ where: eq(documents.id, docId) });
  if (!doc) return { ok: false, reason: "not-found" };
  // Facturen en provisión de fondos boeken de voorraad af (Nick 05-12: "bij
  // provisión de fondos ook graag de materialen afboeken" — de goederen gaan
  // dan de deur uit). Offertes reserveren (apart), pakbonnen zijn een leverdocument.
  if (!boektVoorraadAf(doc.kind)) return { ok: false, reason: "wrong-kind" };

  const lines = (await voorraadRegels(doc.items, doc.kind)).filter((it) => it.productId && it.units);
  if (lines.length === 0) return { ok: false, reason: "no-products" };

  // Dubbel-boeking-bescherming per LOGISCHE VERKOOP (offerte-keten). Een offerte →
  // factuur(en) → pakbon(nen) horen bij elkaar (zelfde "wortel") en mogen de
  // voorraad samen maar ÉÉN keer afboeken — ook bij deelfacturen, want de goederen
  // gaan één keer de deur uit. Een aparte verkoop (eigen/andere offerte, of een
  // losse factuur) heeft een eigen wortel en boekt dus wél opnieuw af. De atomaire
  // claim verderop borgt bovendien dat één document nooit twee keer afboekt.
  const rootId = doc.sourceDocumentId ?? docId;
  // Keten-check + claim in één transactie achter een advisory-lock per keten:
  // twee documenten op dezelfde wortel (aanbetaling + restfactuur, twee tabs)
  // kunnen anders allebei de check passeren en samen dubbel afboeken.
  const claim = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`stock:${rootId}`}))`);
    const bookedInChain = await tx
      .select({ docNumber: documents.docNumber, items: documents.items })
      .from(documents)
      .where(
        and(
          or(eq(documents.id, rootId), eq(documents.sourceDocumentId, rootId)),
          isNotNull(documents.stockAppliedAt),
          ne(documents.id, docId),
          // Alleen facturen/fondos blokkeren: een creditnota in de keten boekte
          // juist terug en mag een (her)afboeking niet tegenhouden.
          inArray(documents.kind, ["invoice", "fondos"]),
        ),
      );
    // Fase-/deelfacturen met DISJUNCTE regels dekken andere goederen en mogen wél
    // boeken; alleen blokkeren als een al-geboekte factuur (deels) dezelfde
    // producten bevat (percentage-deelfacturen: zelfde producten → blokkeert).
    const myProductIds = new Set(lines.map((it) => it.productId!));
    const overlapping = bookedInChain.find((b) =>
      normalizeDocItems(b.items).some((it) => it.productId && myProductIds.has(it.productId)),
    );
    if (overlapping) return { blockedBy: overlapping.docNumber ?? null };
    const [claimed] = await tx
      .update(documents)
      .set({ stockAppliedAt: new Date() })
      .where(and(eq(documents.id, docId), isNull(documents.stockAppliedAt)))
      .returning({ id: documents.id });
    return { claimed: !!claimed };
  });
  if ("blockedBy" in claim) {
    return { ok: false, reason: "deal-already-booked", otherDoc: claim.blockedBy };
  }
  if (!claim.claimed) return { ok: false, reason: "already-booked" };

  let applied = 0;
  const negatives: string[] = [];
  for (const it of lines) {
    const prod = await db.query.products.findFirst({ where: eq(products.id, it.productId!) });
    // Set met uitvoeringen (varianten) wordt als één product afgeboekt — niet via
    // de losse onderdelen. Alleen een "pure kit" (componenten zonder varianten)
    // boekt op componentniveau af.
    const hasVariants =
      Array.isArray(prod?.additionalSizes) && (prod!.additionalSizes as unknown[]).length > 0;
    const kit = !hasVariants
      ? ((prod?.components as Array<{ sku: string; qty: number }> | null) ?? null)
      : null;
    if (kit && kit.length > 0) {
      for (const comp of kit) {
        const deductQty = Number(it.units) * Number(comp.qty);
        const [u] = await db
          .update(products)
          .set({
            stockQty: sql`coalesce(${products.stockQty}, 0) - ${String(deductQty)}`,
            updatedAt: new Date(),
          })
          .where(eq(products.sku, comp.sku))
          .returning({ sku: products.sku, stockQty: products.stockQty });
        if (u && Number(u.stockQty) < 0) negatives.push(u.sku ?? comp.sku);
      }
    } else {
      const [u] = await db
        .update(products)
        .set({
          stockQty: sql`coalesce(${products.stockQty}, 0) - ${String(it.units)}`,
          updatedAt: new Date(),
        })
        .where(eq(products.id, it.productId!))
        .returning({ sku: products.sku, stockQty: products.stockQty });
      if (u && Number(u.stockQty) < 0) negatives.push(u.sku ?? prod?.sku ?? "?");
    }
    applied++;
  }

  await db.insert(activities).values({
    type: "note",
    subject: `Voorraad afgeboekt — ${doc.kind === "invoice" ? "factuur" : doc.kind === "fondos" ? "provisión de fondos" : "pakbon"} ${doc.docNumber ?? ""}`.trim(),
    body:
      `${applied} productregel(s) van de voorraad afgehaald${opts.auto ? " (automatisch bij statuswijziging)" : ""}.` +
      (negatives.length ? ` ⚠ Voorraad nu negatief voor: ${negatives.join(", ")}.` : ""),
    documentId: docId,
    contactId: doc.contactId,
    authorId: userId,
  });

  revalidatePath(`/documents/${docId}`);
  revalidatePath("/products");
  revalidatePath("/pakbonnen");
  return { ok: true, applied, negatives };
}

/**
 * Boek de aantallen van een document-momentopname WEER BIJ op de voorraad
 * (kit-aware). Geen atomaire claim/log — bedoeld als bouwsteen voor het
 * her-synchroniseren bij een bewerking. Werkt op de meegegeven (oude) regels.
 */
async function addBackStockForItems(items: unknown): Promise<void> {
  for (const it of normalizeDocItems(items)) {
    if (!it.productId || !it.units) continue;
    const prod = await db.query.products.findFirst({ where: eq(products.id, it.productId) });
    const hasVariants =
      Array.isArray(prod?.additionalSizes) && (prod!.additionalSizes as unknown[]).length > 0;
    const kit = !hasVariants
      ? ((prod?.components as Array<{ sku: string; qty: number }> | null) ?? null)
      : null;
    if (kit && kit.length > 0) {
      for (const comp of kit) {
        await db
          .update(products)
          .set({
            stockQty: sql`coalesce(${products.stockQty}, 0) + ${String(Number(it.units) * Number(comp.qty))}`,
            updatedAt: new Date(),
          })
          .where(eq(products.sku, comp.sku));
      }
    } else {
      await db
        .update(products)
        .set({
          stockQty: sql`coalesce(${products.stockQty}, 0) + ${String(it.units)}`,
          updatedAt: new Date(),
        })
        .where(eq(products.id, it.productId));
    }
  }
}

/** Spiegelbeeld van addBackStockForItems: haal de aantallen er WEER AF (kit-aware). */
async function removeStockForItems(items: unknown): Promise<void> {
  for (const it of normalizeDocItems(items)) {
    if (!it.productId || !it.units) continue;
    const prod = await db.query.products.findFirst({ where: eq(products.id, it.productId) });
    const hasVariants =
      Array.isArray(prod?.additionalSizes) && (prod!.additionalSizes as unknown[]).length > 0;
    const kit = !hasVariants
      ? ((prod?.components as Array<{ sku: string; qty: number }> | null) ?? null)
      : null;
    if (kit && kit.length > 0) {
      for (const comp of kit) {
        await db
          .update(products)
          .set({
            stockQty: sql`coalesce(${products.stockQty}, 0) - ${String(Number(it.units) * Number(comp.qty))}`,
            updatedAt: new Date(),
          })
          .where(eq(products.sku, comp.sku));
      }
    } else {
      await db
        .update(products)
        .set({
          stockQty: sql`coalesce(${products.stockQty}, 0) - ${String(it.units)}`,
          updatedAt: new Date(),
        })
        .where(eq(products.id, it.productId));
    }
  }
}

/**
 * Voorraad **bijboeken** voor een creditnota (retour). Spiegelbeeld van
 * bookStockOutInternal: zet de gecrediteerde stuks weer op voorraad. Idempotent
 * via de atomaire claim op stockAppliedAt; set-/variant-aware.
 */
async function bookStockInForCreditNote(
  docId: string,
  userId: string,
  opts: { auto?: boolean } = {},
): Promise<StockOutResult> {
  const doc = await db.query.documents.findFirst({ where: eq(documents.id, docId) });
  if (!doc) return { ok: false, reason: "not-found" };
  if (doc.kind !== "creditnote") return { ok: false, reason: "wrong-kind" };

  const lines = normalizeDocItems(doc.items).filter((it) => it.productId && it.units);
  if (lines.length === 0) return { ok: false, reason: "no-products" };

  // Alleen terugboeken als de bronfactuur ooit is afgeboekt — een creditnota op
  // een concept-factuur zou anders voorraad bijboeken die nooit weg is geweest.
  if (doc.sourceDocumentId) {
    const src = await db.query.documents.findFirst({
      where: eq(documents.id, doc.sourceDocumentId),
      columns: { stockAppliedAt: true, kind: true },
    });
    if (src && src.kind === "invoice" && !src.stockAppliedAt) {
      return { ok: false, reason: "no-products" };
    }
  }

  // Atomair claimen: alleen de eerste boekt bij (geen dubbele klik / dubbele boeking).
  const [claimed] = await db
    .update(documents)
    .set({ stockAppliedAt: new Date() })
    .where(and(eq(documents.id, docId), isNull(documents.stockAppliedAt)))
    .returning({ id: documents.id });
  if (!claimed) return { ok: false, reason: "already-booked" };

  await addBackStockForItems(doc.items);

  await db.insert(activities).values({
    type: "note",
    subject: `Voorraad teruggeboekt — creditnota ${doc.docNumber ?? ""}`.trim(),
    body: `${lines.length} productregel(s) weer op voorraad gezet${opts.auto ? " (automatisch bij statuswijziging)" : ""}.`,
    documentId: docId,
    contactId: doc.contactId,
    authorId: userId,
  });

  revalidatePath(`/documents/${docId}`);
  revalidatePath("/products");
  return { ok: true, applied: lines.length, negatives: [] };
}

/** Push dit verkoopdocument naar Holded (maakt/koppelt de Holded-factuur). */
export async function pushDocumentToHoldedAction(id: string) {
  const user = await requireUser();
  // Ook naar de boekhouding niet zonder complete klantgegevens: daar is de fout
  // achteraf een stuk lastiger te herstellen dan hier.
  await assertInvoiceClientComplete(id);
  // Externe facturen (zusterbedrijven) horen niet in Habitats Holded.
  const target0 = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { isExternal: true },
  });
  if (target0?.isExternal) {
    redirect(`/documents/${id}?section=internal&holdedError=${encodeURIComponent("Externe factuur — hoort niet in Habitats Holded.")}`);
  }
  let target: string;
  try {
    const hid = await pushDocumentToHolded(id);
    // Push naar Holded = factuur is definitief in de boekhouding → status
    // 'verstuurd' (alleen vanuit concept) en voorraad afboeken (idempotent).
    const doc = await db.query.documents.findFirst({
      where: eq(documents.id, id),
      columns: { kind: true, status: true },
    });
    if (doc?.kind === "invoice" && doc.status === "draft") {
      await db
        .update(documents)
        .set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
        .where(and(eq(documents.id, id), eq(documents.status, "draft")));
      await bookStockOutInternal(id, user.id, { auto: true });
    } else if (doc?.kind === "creditnote" && doc.status === "draft") {
      await db
        .update(documents)
        .set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
        .where(and(eq(documents.id, id), eq(documents.status, "draft")));
      await bookStockInForCreditNote(id, user.id, { auto: true });
    }
    target = `/documents/${id}?section=internal&holded=ok&hid=${encodeURIComponent(hid)}`;
  } catch (err) {
    let msg = err instanceof Error ? err.message : "push naar Holded mislukt";
    // Holded-foutdetail (body) meesturen zodat de gebruiker de echte oorzaak ziet.
    const body = (err as { body?: unknown })?.body;
    if (body) {
      const detail = typeof body === "string" ? body : JSON.stringify(body);
      msg += ` — ${detail.slice(0, 300)}`;
    }
    target = `/documents/${id}?section=internal&holdedError=${encodeURIComponent(msg)}`;
  }
  revalidatePath(`/documents/${id}`);
  redirect(target);
}

/** Werk een al-gekoppelde Holded-factuur bij met de huidige CRM-versie. */
export async function updateDocumentInHoldedAction(id: string) {
  await requireUser();
  let target: string;
  try {
    await updateDocumentInHolded(id);
    target = `/documents/${id}?section=internal&holdedUpdate=ok`;
  } catch (err) {
    let msg = err instanceof Error ? err.message : "bijwerken in Holded mislukt";
    const body = (err as { body?: unknown })?.body;
    if (body) {
      const detail = typeof body === "string" ? body : JSON.stringify(body);
      msg += ` — ${detail.slice(0, 300)}`;
    }
    target = `/documents/${id}?section=internal&holdedError=${encodeURIComponent(msg)}`;
  }
  revalidatePath(`/documents/${id}`);
  redirect(target);
}

/** Handmatige knop "Voorraad afboeken" op een factuur of pakbon. */
export async function applyStockOutFromDocument(id: string) {
  const user = await requireUser();
  const which = await db.query.documents.findFirst({
    where: eq(documents.id, id),
    columns: { kind: true },
  });
  // Creditnota = voorraad terugboeken (i.p.v. afboeken).
  if (which?.kind === "creditnote") {
    await bookStockInForCreditNote(id, user.id);
    await db
      .update(documents)
      .set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
      .where(and(eq(documents.id, id), eq(documents.kind, "creditnote"), eq(documents.status, "draft")));
    revalidatePath(`/documents/${id}`);
    return;
  }
  const res = await bookStockOutInternal(id, user.id);
  if (!res.ok && res.reason === "deal-already-booked") {
    redirect(`/documents/${id}?voorraad=dubbel&doc=${encodeURIComponent(res.otherDoc ?? "")}`);
  }
  // Voorraad afgeboekt = de factuur is in de praktijk uitgegeven → uit 'concept'
  // halen zodat hij meetelt als gefactureerd/openstaand (alleen facturen).
  await db
    .update(documents)
    .set({ status: "sent", sentAt: new Date(), updatedAt: new Date() })
    .where(and(eq(documents.id, id), eq(documents.kind, "invoice"), eq(documents.status, "draft")));
  revalidatePath(`/documents/${id}`);
}

/** Voorraad-afboeken ongedaan maken (bv. pakbon terug-getrokken). */
export async function reverseStockOutFromDocument(id: string) {
  const user = await requireUser();
  const doc = await db.query.documents.findFirst({ where: eq(documents.id, id) });
  if (!doc) return;

  // Heeft een creditnota op deze factuur de voorraad al teruggeboekt? Dan zou
  // hier terugdraaien de retour DUBBEL binnenbrengen — overslaan. (Geldt voor
  // alle annuleer-paden: de annuleer-knop én de status-dropdown.)
  if (doc.kind === "invoice") {
    const bookedCredit = await db.query.documents.findFirst({
      where: and(
        eq(documents.sourceDocumentId, id),
        eq(documents.kind, "creditnote"),
        isNotNull(documents.stockAppliedAt),
      ),
      columns: { id: true },
    });
    if (bookedCredit) return;
  }

  // Atomair claimen: alleen één keer terugdraaien (voorkomt dubbel terugboeken).
  const [claimed] = await db
    .update(documents)
    .set({ stockAppliedAt: null })
    .where(and(eq(documents.id, id), isNotNull(documents.stockAppliedAt)))
    .returning({ id: documents.id });
  if (!claimed) return;

  // Een factuur/pakbon boekte AF → terugdraaien zet erbij (+). Een creditnota
  // boekte BIJ → terugdraaien haalt er weer af (−). Vandaar de richting.
  const dir = doc.kind === "creditnote" ? -1 : 1;
  for (const it of await voorraadRegels(doc.items, doc.kind)) {
    if (!it.productId || !it.units) continue;
    const prod = await db.query.products.findFirst({ where: eq(products.id, it.productId) });
    const hasVariants =
      Array.isArray(prod?.additionalSizes) && (prod!.additionalSizes as unknown[]).length > 0;
    const kit = !hasVariants
      ? ((prod?.components as Array<{ sku: string; qty: number }> | null) ?? null)
      : null;
    if (kit && kit.length > 0) {
      for (const comp of kit) {
        const addQty = dir * Number(it.units) * Number(comp.qty);
        await db
          .update(products)
          .set({
            stockQty: sql`coalesce(${products.stockQty}, 0) + ${String(addQty)}`,
            updatedAt: new Date(),
          })
          .where(eq(products.sku, comp.sku));
      }
    } else {
      await db
        .update(products)
        .set({
          stockQty: sql`coalesce(${products.stockQty}, 0) + ${String(dir * Number(it.units))}`,
          updatedAt: new Date(),
        })
        .where(eq(products.id, it.productId));
    }
  }
  await db.insert(activities).values({
    type: "note",
    subject: `Voorraad-afboeking teruggedraaid — ${doc.kind === "invoice" ? "factuur" : doc.kind === "fondos" ? "provisión de fondos" : "pakbon"} ${doc.docNumber ?? ""}`.trim(),
    documentId: id,
    contactId: doc.contactId,
    authorId: user.id,
  });
  revalidatePath(`/documents/${id}`);
  revalidatePath("/products");
}

/**
 * Annuleer een verkoop (factuur/pakbon): zet de status op `void` én boekt een
 * eventueel afgeboekte voorraad terug, zodat de stuks weer beschikbaar komen.
 * Gebruikt vanaf het projectscherm om een geannuleerde regel terug te draaien.
 */
export async function cancelSaleReturnStock(id: string) {
  const user = await requireUser();
  const doc = await db.query.documents.findFirst({ where: eq(documents.id, id) });
  if (!doc) return;

  // 1. Voorraad terugboeken als die was afgeboekt (idempotent via stockAppliedAt;
  //    de creditnota-guard zit in reverseStockOutFromDocument zelf).
  if (doc.stockAppliedAt) await reverseStockOutFromDocument(id);

  // 2. Document op 'void' zetten (geannuleerd).
  await db
    .update(documents)
    .set({ status: "void", updatedAt: new Date() })
    .where(eq(documents.id, id));

  await db.insert(activities).values({
    type: "note",
    subject: `Verkoop geannuleerd — ${doc.kind === "invoice" ? "factuur" : "pakbon"} ${doc.docNumber ?? doc.title ?? ""}`.trim(),
    body: doc.stockAppliedAt ? "Voorraad is teruggeboekt." : undefined,
    documentId: id,
    contactId: doc.contactId,
    authorId: user.id,
  });

  revalidatePath(`/documents/${id}`);
  revalidatePath("/products");
}
