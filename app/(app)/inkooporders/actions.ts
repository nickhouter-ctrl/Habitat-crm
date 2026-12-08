"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, asc, eq, ilike, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { requireModule } from "@/lib/auth/guards";

import { auth } from "@/auth";
import { db } from "@/lib/db";
import { workerWeekSheets, activities, emailInbox, mailAttachments, products, projectCosts, purchaseOrders, timeEntries, workers } from "@/lib/db/schema";
import type { PurchaseOrderAttachment } from "@/lib/db/schema";
import { isBtwKeuze, schaalVerdeling, splitsBtw } from "@/lib/inkoop-btw";
import { urenUitTarief } from "@/lib/labor-hours";
import { verdeelBedragen } from "@/lib/verdeel-bedragen";
import { nextSequentialSku } from "@/lib/products";
import { matchWorkerByName, normalizePoAttachments, parsePoLineItems, poExVatAssumingSpanishVat, poTotal, PO_STATUSES } from "@/lib/purchase-orders";
import { copyMailAttachmentToPoBucket, deletePurchaseOrderFile, downloadMailAttachmentBuffer, downloadPurchaseOrderBuffer } from "@/lib/storage";
import { buildInvoicePdfAttachment, isExcelAttachment, pdfNameFor } from "@/lib/excel-to-pdf";
import { buildPurchaseReference } from "@/lib/auto-purchase-invoice";
import { extractInvoiceFieldsWithAI } from "@/lib/ai-invoice-extract";

/** Financiële categorieën die een (te-betalen) inkoopfactuur kunnen zijn. */
const FINANCIAL_CATEGORIES = ["supplier-invoice", "freight-invoice", "agent-fee-china", "agent-fee-spain", "opex"];
const isProforma = (f: string) => /\bproforma\b|\bquotation\b|\bquote\b|^PI[\s._-]|\bPI\s+for\b/i.test(f);

const schema = z.object({
  supplier: z.string().trim().min(1, "Leverancier is verplicht"),
  reference: z.string().trim().optional(),
  status: z.enum(PO_STATUSES).default("ordered"),
  // "order" = bestelling met productregels; "invoice" = binnengekomen factuur/bon
  // met alleen een bedrag (werknemer/materialen), geen voorraadregels.
  kind: z.enum(["order", "invoice"]).default("order"),
  currency: z.string().trim().min(1).max(3).default("EUR"),
  orderDate: z.string().trim().optional(),
  expectedDate: z.string().trim().optional(),
  notes: z.string().trim().optional(),
  items: z.string().optional(),
  // Alleen bij kind=invoice: bedragen die de gebruiker direct invult (NL-komma toegestaan).
  amountTotal: z.string().trim().optional(),
  amountSubtotal: z.string().trim().optional(),
  attachments: z.string().optional(),
  // Meteen op een werf boeken vanaf het toevoegscherm. Kon eerst alleen achteraf
  // op de detailpagina, waardoor een werknemersfactuur er los in belandde en de
  // uren nooit onder zijn naam kwamen te staan.
  linkProjectId: z.string().trim().optional(),
  linkKind: z.enum(["material", "labor"]).optional(),
  linkWorkerId: z.string().trim().optional(),
  linkHours: z.string().trim().optional(),
});

/** Bedrag-string (NL-komma of punt) → number; leeg/ongeldig → null. */
function amountOrNull(v?: string): number | null {
  const s = (v ?? "").trim().replace(/\s/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

/** Bereken de bedragen voor een PO uit het formulier: bij een factuur uit de
 *  ingevulde totaal/subtotaal, bij een bestelling uit de productregels. */
function computePoAmounts(d: z.infer<typeof schema>) {
  const items = parsePoLineItems(d.items);
  if (d.kind === "invoice") {
    const total = amountOrNull(d.amountTotal) ?? 0;
    const subtotal = amountOrNull(d.amountSubtotal) ?? total;
    const tax = Math.round((total - subtotal) * 100) / 100;
    return { items: [] as typeof items, total, subtotal, tax: tax > 0 ? tax : 0 };
  }
  const total = poTotal(items);
  return { items, total, subtotal: null as number | null, tax: null as number | null };
}

function parseAttachments(raw: unknown): PurchaseOrderAttachment[] {
  let arr: unknown = raw;
  if (typeof raw === "string") {
    try {
      arr = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(arr)) return [];
  const out: PurchaseOrderAttachment[] = [];
  for (const r of arr) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const name = String(o.name ?? "").trim();
    const path = String(o.path ?? "").trim();
    if (!path) continue;
    out.push({
      name: name || path,
      path,
      size: typeof o.size === "number" ? o.size : undefined,
      uploadedAt: o.uploadedAt ? String(o.uploadedAt) : undefined,
    });
  }
  return out;
}

function dateOrNull(v?: string) {
  return v && v.length ? v : null;
}

async function requireUser() {
  // Centrale guard: ingelogd én geen alleen-lezen (viewer) account.
  return requireModule("inkoop");
}

async function assertNotApprovedPortalInvoice(id: string) {
  const [sheet] = await db.select({id: workerWeekSheets.id}).from(workerWeekSheets).where(eq(workerWeekSheets.purchaseOrderId, id));
  if (sheet) throw new Error("Deze factuur komt uit een goedgekeurde weekstaat. De factuur, uren en projectkoppeling staan vast; verwerk correcties als een afzonderlijk document.");
}

export async function createPurchaseOrder(formData: FormData) {
  const user = await requireUser();
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((i) => i.message).join(", "));
  }
  const d = parsed.data;
  const { items, total, subtotal, tax } = computePoAmounts(d);
  const attachments = parseAttachments(d.attachments);

  const [row] = await db
    .insert(purchaseOrders)
    .values({
      supplier: d.supplier,
      reference: d.reference || null,
      kind: d.kind,
      status: d.status,
      currency: d.currency.toUpperCase(),
      orderDate: dateOrNull(d.orderDate),
      expectedDate: dateOrNull(d.expectedDate),
      notes: d.notes || null,
      items,
      attachments,
      total: String(total),
      subtotal: subtotal != null ? String(subtotal) : null,
      tax: tax != null ? String(tax) : null,
      receivedAt: d.status === "received" ? new Date() : null,
    })
    .returning({ id: purchaseOrders.id });

  // Een factuur/bon zonder productregels raakt geen voorraad — alleen echte
  // bestellingen boeken bij ontvangst voorraad in.
  if (d.status === "received" && d.kind === "order") await applyStock(row.id, user.id);

  // Direct aan een werf gehangen? Dan meteen boeken, langs dezelfde weg als de
  // koppelkaart op de detailpagina — anders lopen de twee routes uiteen.
  const linkProject = (d.linkProjectId ?? "").trim();
  if (linkProject.length === 36) {
    if (d.linkKind === "labor") {
      const w = (d.linkWorkerId ?? "").trim();
      await koppelAlsUren(row.id, {
        projectId: linkProject,
        workerId: w.length === 36 ? w : null,
        hours: Number((d.linkHours ?? "").replace(",", ".")),
        alreadyLogged: false,
      });
    } else {
      await db
        .update(purchaseOrders)
        .set({ projectId: linkProject, countAsLabor: false, updatedAt: new Date() })
        .where(eq(purchaseOrders.id, row.id));
    }
    revalidatePath(`/projects/${linkProject}`);
  }

  revalidatePath("/inkooporders");
  revalidatePath("/");
  redirect(`/inkooporders/${row.id}`);
}

export async function updatePurchaseOrder(id: string, formData: FormData) {
  const user = await requireUser();
  await assertNotApprovedPortalInvoice(id);
  const parsed = schema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((i) => i.message).join(", "));
  }
  const d = parsed.data;
  const { items, total, subtotal, tax } = computePoAmounts(d);
  const attachments = parseAttachments(d.attachments);

  const existing = await db.query.purchaseOrders.findFirst({
    where: eq(purchaseOrders.id, id),
  });
  if (!existing) throw new Error("Bestelling niet gevonden");

  // Delete storage files that were removed from the attachment list.
  const keptPaths = new Set(attachments.map((a) => a.path));
  for (const a of normalizePoAttachments(existing.attachments)) {
    if (!keptPaths.has(a.path)) await deletePurchaseOrderFile(a.path);
  }

  await db
    .update(purchaseOrders)
    .set({
      supplier: d.supplier,
      reference: d.reference || null,
      kind: d.kind,
      status: d.status,
      currency: d.currency.toUpperCase(),
      orderDate: dateOrNull(d.orderDate),
      expectedDate: dateOrNull(d.expectedDate),
      notes: d.notes || null,
      items,
      attachments,
      total: String(total),
      subtotal: subtotal != null ? String(subtotal) : d.kind === "order" ? existing.subtotal : null,
      tax: tax != null ? String(tax) : d.kind === "order" ? existing.tax : null,
      receivedAt:
        d.status === "received" ? existing.receivedAt ?? new Date() : existing.receivedAt,
    })
    .where(eq(purchaseOrders.id, id));

  if (d.status === "received" && d.kind === "order" && !existing.stockAppliedAt) {
    await applyStock(id, user.id);
  } else if (d.status !== "received" && existing.stockAppliedAt) {
    // Via het bewerkformulier terug van "ontvangen" → bijgeboekte voorraad eraf.
    await reverseAppliedStock(id, user.id);
  }

  revalidatePath("/inkooporders");
  revalidatePath(`/inkooporders/${id}`);
  revalidatePath("/");
  redirect(`/inkooporders/${id}`);
}

/** Koppel deze inkooporder aan een project (of ontkoppel met lege waarde). */
export async function setPurchaseOrderProject(id: string, formData: FormData) {
  await requireUser();
  await assertNotApprovedPortalInvoice(id);
  const raw = String(formData.get("projectId") ?? "").trim();
  const projectId = raw.length === 36 ? raw : null;
  // Als materiaal koppelen: eventuele arbeid-markering, de bijhorende uren-regel
  // én een eerdere verdeling over werven opruimen (idempotent, zodat wisselen
  // materiaal↔uren↔verdeeld klopt). Portaal-uren (selfLoggedAt) blijven staan:
  // die heeft de bouwer zelf ingevuld, alleen hun factuur-koppeling vervalt.
  await db
    .update(timeEntries)
    .set({ purchaseOrderId: null, updatedAt: new Date() })
    .where(and(eq(timeEntries.purchaseOrderId, id), isNotNull(timeEntries.selfLoggedAt)));
  await db.delete(timeEntries).where(eq(timeEntries.purchaseOrderId, id));
  await db.delete(projectCosts).where(eq(projectCosts.purchaseOrderId, id));
  await db
    .update(purchaseOrders)
    .set({ projectId, countAsLabor: false, updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id));
  revalidatePath(`/inkooporders/${id}`);
  revalidatePath("/inkooporders");
  if (projectId) revalidatePath(`/projects/${projectId}`);
}

/** Koppel een inkooporder aan een project ALS UREN/ARBEID (bv. een bouwer-factuur):
 *  maakt een uren-regel (arbeidskost) en telt de inkoop niet als materiaal. */
export async function linkPurchaseOrderAsHours(id: string, formData: FormData) {
  await requireUser();
  await assertNotApprovedPortalInvoice(id);
  const raw = String(formData.get("projectId") ?? "").trim();
  const projectId = raw.length === 36 ? raw : null;
  if (!projectId) {
    revalidatePath(`/inkooporders/${id}`);
    return;
  }
  const gekozenWorker = String(formData.get("workerId") ?? "").trim();
  await koppelAlsUren(id, {
    projectId,
    workerId: gekozenWorker.length === 36 ? gekozenWorker : null,
    hours: Number(String(formData.get("hours") ?? "").replace(",", ".")),
    alreadyLogged: formData.get("alreadyLogged") === "on",
  });

  revalidatePath(`/inkooporders/${id}`);
  revalidatePath("/inkooporders");
  revalidatePath(`/projects/${projectId}`);
}

/**
 * De koppeling zelf, los van het formulier: ook het toevoegscherm boekt een
 * werknemersfactuur meteen op een werf, en die mocht dit niet overschrijven.
 */
async function koppelAlsUren(
  id: string,
  args: { projectId: string; workerId: string | null; hours: number; alreadyLogged: boolean },
) {
  const { projectId } = args;
  const po = await db.query.purchaseOrders.findFirst({ where: eq(purchaseOrders.id, id) });
  if (!po) return;

  // Arbeidskost is ALTIJD ex. btw — nooit het incl.-btw-totaal als arbeidskost
  // boeken (dat gaf 21% te hoge projectkosten). Een uren-/arbeidsfactuur komt hier
  // altijd van een lokale (Spaanse) partij, dus zonder uitgelezen btw is 21%
  // aannemen juister dan het totaal; dat wordt op de regel vermeld.
  const { amount, vatAssumed } = poExVatAssumingSpanishVat(po);

  // Wie heeft die uren gemaakt? Expliciet gekozen wint; anders zoeken we hem op
  // naam. Zonder arbeider blijft de regel losse tekst en telt hij nergens onder
  // zijn eigen naam mee.
  const allWorkers = await db.query.workers.findMany({
    columns: { id: true, name: true, hourlyCostEur: true },
  });
  const worker =
    (args.workerId ? allWorkers.find((w) => w.id === args.workerId) : undefined) ??
    matchWorkerByName(po.supplier, allWorkers);

  const hoursRaw = args.hours;
  // Geen uren ingevuld? Dan uit het uurtarief van de arbeider afleiden. De oude
  // terugval — één post van het hele bedrag "à 1 uur" — klopte financieel wel,
  // maar zette de urenstand van het project op 1 uur voor een factuur van
  // duizenden euro's. Zonder tarief blijft die terugval staan.
  const tarief = Number(worker?.hourlyCostEur ?? 0);
  const hours = hoursRaw > 0 ? hoursRaw : (urenUitTarief(amount, tarief) ?? 1);
  const rate = amount > 0 ? amount / hours : 0;
  // "Uren staan al geregistreerd" (bv. via het urenportaal ingevuld): wel als
  // arbeid koppelen, maar GEEN nieuwe uren-regel maken — anders telt het dubbel.
  const alreadyLogged = args.alreadyLogged;

  // Idempotent: eerder DOOR DEZE KOPPELING gegenereerde regel vervangen — maar
  // NOOIT portaal-uren (selfLoggedAt) verwijderen die aan deze PO hangen.
  await db
    .delete(timeEntries)
    .where(and(eq(timeEntries.purchaseOrderId, id), isNull(timeEntries.selfLoggedAt)));
  // Ook een eerdere materiaal-verdeling over werven vervalt: die zou anders
  // dubbel tellen naast de nieuwe arbeidsregel.
  await db.delete(projectCosts).where(eq(projectCosts.purchaseOrderId, id));
  if (alreadyLogged) {
    // Weekfactuur van een bouwer wiens uren al via het portaal binnenkwamen:
    // koppel de nog niet-gefactureerde portaal-uren van deze leverancier op dit
    // project aan deze inkooporder. Zo is zichtbaar welke uren de factuur dekt
    // en telt niets dubbel.
    // De arbeider is hierboven bepaald: gekozen in het formulier, of op naam
    // gevonden (bij twijfel niets — liever handmatig dan verkeerd).
    if (!worker) {
      console.warn(`[inkooporder] geen arbeider gevonden bij leverancier "${po.supplier}" — portaal-uren niet automatisch gekoppeld`);
    }
    if (worker) {
      const linked = await db
        .update(timeEntries)
        .set({ purchaseOrderId: id, updatedAt: new Date() })
        .where(
          and(
            eq(timeEntries.projectId, projectId),
            eq(timeEntries.workerId, worker.id),
            isNotNull(timeEntries.selfLoggedAt),
            isNull(timeEntries.purchaseOrderId),
            isNull(timeEntries.weekSheetId),
            po.orderDate ? sql`${timeEntries.date} <= ${po.orderDate}` : undefined,
          ),
        )
        .returning({ id: timeEntries.id });
      console.log(`[inkooporder] ${linked.length} portaal-urenregels gekoppeld aan ${po.reference ?? id}`);
    }
  }
  if (!alreadyLogged) {
    await db.insert(timeEntries).values({
      projectId,
      workerId: worker?.id ?? null,
      workerName: worker?.name ?? po.supplier,
      date: po.orderDate ?? new Date().toISOString().slice(0, 10),
      hours: String(hours),
      hourlyCostEur: String(rate),
      paymentMethod: "invoice",
      purchaseOrderId: id,
      note:
        `Uren via inkooporder${po.reference ? ` ${po.reference}` : ""}` +
        (hoursRaw > 0 ? "" : tarief > 0 ? ` — uren afgeleid uit het tarief van ${worker!.name} (${tarief}/u)` : "") +
        (vatAssumed ? " — ex. btw afgeleid van het totaal (21% aangenomen; controleer de factuur)" : ""),
    });
  }
  // Inkooporder aan het project koppelen maar als arbeid markeren (niet als materiaal).
  await db
    .update(purchaseOrders)
    .set({ projectId, countAsLabor: true, updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id));
}

/**
 * Verdeel een inkoopfactuur over meerdere werven — hetzelfde als de verdeling
 * bij het goedkeuren (lib/purchase-invoice-intake.ts), maar dan achteraf vanaf
 * de detailpagina. De inkooporder blijft zelf ongekoppeld (projectId null):
 * de koppeling zit in de uren- of kostenregels per werf, anders telt het
 * bedrag dubbel. Een eerdere koppeling of verdeling wordt vervangen;
 * portaal-uren (selfLoggedAt) blijven altijd staan.
 */
export async function verdeelPurchaseOrder(id: string, formData: FormData) {
  await requireModule("inkoop");
  await assertNotApprovedPortalInvoice(id);
  const po = await db.query.purchaseOrders.findFirst({ where: eq(purchaseOrders.id, id) });
  if (!po) return;

  const kind = formData.get("kind") === "labor" ? "labor" : "material";
  const num = (v: FormDataEntryValue | null) => {
    const n = Number(String(v ?? "").trim().replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  // Regel-index → project + uren + bedrag; een regel telt zodra er een project
  // op staat (zelfde afspraak als het goedkeur-scherm).
  const delen: { projectId: string; hours: number | null; amount: number | null }[] = [];
  for (const [key, value] of formData.entries()) {
    const m = key.match(/^split_(\d+)_projectId$/);
    if (!m) continue;
    const projectId = String(value).trim();
    if (projectId.length !== 36) continue;
    delen.push({
      projectId,
      hours: num(formData.get(`split_${m[1]}_hours`)),
      amount: num(formData.get(`split_${m[1]}_amount`)),
    });
  }
  if (delen.length === 0) {
    revalidatePath(`/inkooporders/${id}`);
    return;
  }

  const gekozenWorker = String(formData.get("workerId") ?? "").trim();

  // Eén werf is geen verdeling: dan gewoon de bestaande één-project-koppeling,
  // zodat de inkooporder zichtbaar aan die werf hangt.
  if (delen.length === 1) {
    if (kind === "labor") {
      await koppelAlsUren(id, {
        projectId: delen[0].projectId,
        workerId: gekozenWorker.length === 36 ? gekozenWorker : null,
        hours: delen[0].hours ?? 0,
        alreadyLogged: false,
      });
    } else {
      await db
        .delete(timeEntries)
        .where(and(eq(timeEntries.purchaseOrderId, id), isNull(timeEntries.selfLoggedAt)));
      await db.delete(projectCosts).where(eq(projectCosts.purchaseOrderId, id));
      await db
        .update(purchaseOrders)
        .set({ projectId: delen[0].projectId, countAsLabor: false, updatedAt: new Date() })
        .where(eq(purchaseOrders.id, id));
    }
    revalidatePath(`/inkooporders/${id}`);
    revalidatePath("/inkooporders");
    revalidatePath(`/projects/${delen[0].projectId}`);
    redirect(`/inkooporders/${id}`);
  }

  // Arbeidskost is altijd ex. btw; zonder uitgelezen btw is 21% de aanname.
  const { amount, vatAssumed } = poExVatAssumingSpanishVat(po);
  const allWorkers =
    kind === "labor"
      ? await db.query.workers.findMany({
          columns: { id: true, name: true, hourlyCostEur: true, defaultPaymentMethod: true },
        })
      : [];
  const worker =
    kind === "labor"
      ? ((gekozenWorker.length === 36 ? allWorkers.find((w) => w.id === gekozenWorker) : undefined) ??
        matchWorkerByName(po.supplier, allWorkers))
      : null;

  // Ontbrekende bedragen aanvullen en het geheel binnen de factuur ex btw
  // houden — zie lib/verdeel-bedragen.ts voor de regel en de tests.
  const verdelingen = verdeelBedragen(
    delen,
    amount,
    worker?.hourlyCostEur != null ? Number(worker.hourlyCostEur) : null,
  );

  // Eerder door een koppeling of verdeling gemaakte regels vervangen
  // (idempotent); portaal-uren houden alleen hun factuur-koppeling niet.
  await db
    .update(timeEntries)
    .set({ purchaseOrderId: null, updatedAt: new Date() })
    .where(and(eq(timeEntries.purchaseOrderId, id), isNotNull(timeEntries.selfLoggedAt)));
  await db.delete(timeEntries).where(eq(timeEntries.purchaseOrderId, id));
  await db.delete(projectCosts).where(eq(projectCosts.purchaseOrderId, id));

  for (const deel of verdelingen) {
    if (kind === "labor") {
      const uren = deel.hours && deel.hours > 0 ? deel.hours : 1;
      await db.insert(timeEntries).values({
        projectId: deel.projectId,
        workerId: worker?.id ?? null,
        workerName: worker?.name ?? po.supplier,
        date: po.orderDate ?? new Date().toISOString().slice(0, 10),
        hours: String(uren),
        // Zes decimalen: de geboekte kost moet exact het deelbedrag zijn (zie
        // dezelfde regel in lib/purchase-invoice-intake.ts).
        hourlyCostEur: (deel.amount / uren).toFixed(6),
        paymentMethod: worker?.defaultPaymentMethod ?? "invoice",
        purchaseOrderId: id,
        note:
          `Uren via inkoopfactuur${po.reference ? ` ${po.reference}` : ""} — verdeeld over werven` +
          (vatAssumed ? " — ex. btw afgeleid van het totaal (21% aangenomen; controleer de factuur)" : ""),
      });
    } else {
      await db.insert(projectCosts).values({
        projectId: deel.projectId,
        date: po.orderDate ?? new Date().toISOString().slice(0, 10),
        category: "material",
        description: `Inkoopfactuur ${po.reference ?? po.supplier} — verdeeld over werven`,
        supplier: po.supplier,
        purchaseOrderId: id,
        amountEur: deel.amount.toFixed(2),
      });
    }
  }

  await db
    .update(purchaseOrders)
    .set({ projectId: null, countAsLabor: kind === "labor", updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id));

  revalidatePath(`/inkooporders/${id}`);
  revalidatePath("/inkooporders");
  for (const deel of verdelingen) revalidatePath(`/projects/${deel.projectId}`);
  redirect(`/inkooporders/${id}`);
}

export async function setPurchaseOrderStatus(id: string, status: (typeof PO_STATUSES)[number]) {
  const user = await requireUser();
  await assertNotApprovedPortalInvoice(id);
  const existing = await db.query.purchaseOrders.findFirst({
    where: eq(purchaseOrders.id, id),
  });
  if (!existing) throw new Error("Bestelling niet gevonden");

  await db
    .update(purchaseOrders)
    .set({
      status,
      receivedAt: status === "received" ? existing.receivedAt ?? new Date() : existing.receivedAt,
    })
    .where(eq(purchaseOrders.id, id));

  if (status === "received" && !existing.stockAppliedAt) {
    await applyStock(id, user.id);
  } else if (status !== "received" && existing.status === "received" && existing.stockAppliedAt) {
    // Ontvangst teruggedraaid (bv. per ongeluk op "ontvangen" gezet) → de
    // bijgeboekte voorraad weer eraf, anders blijft die spoken.
    await reverseAppliedStock(id, user.id);
  }

  revalidatePath("/inkooporders");
  revalidatePath(`/inkooporders/${id}`);
  revalidatePath("/");
}

/** Betaalwijze van een inkoopfactuur: contant of per factuur. */
export async function setPurchaseOrderPaymentMethod(id: string, method: "cash" | "invoice") {
  await requireUser();
  const [po] = await db
    .update(purchaseOrders)
    .set({ paymentMethod: method, updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id))
    .returning({ projectId: purchaseOrders.projectId });
  revalidatePath(`/inkooporders/${id}`);
  if (po?.projectId) revalidatePath(`/projects/${po.projectId}`);
}

/** Keur een proforma goed: van concept ('draft') naar bevestigde inkooporder ('ordered'). */
export async function approveProforma(id: string) {
  const user = await requireUser();
  await assertNotApprovedPortalInvoice(id);
  const po = await db.query.purchaseOrders.findFirst({ where: eq(purchaseOrders.id, id) });
  if (!po) throw new Error("Inkooporder niet gevonden");
  if (po.status !== "draft") return; // al goedgekeurd / niet van toepassing

  await db
    .update(purchaseOrders)
    .set({ status: "ordered", updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id));

  await db.insert(activities).values({
    type: "note",
    subject: `Proforma goedgekeurd: ${po.supplier} ${po.reference ?? ""}`.trim(),
    body: "Bevestigd als inkooporder.",
    authorId: user.id,
  });

  revalidatePath("/");
  revalidatePath("/inkooporders");
  revalidatePath(`/inkooporders/${id}`);
}

/**
 * Maak een nieuw product aan op basis van een regel uit deze inkooporder en
 * koppel de regel meteen aan dat product. SKU = volgende oplopende code voor
 * de gegeven prefix (default "MS" — onze Magic Stone-reeks).
 */
export async function createProductFromPoLine(
  poId: string,
  lineIndex: number,
  formData?: FormData,
) {
  await requireUser();
  const prefixArg = formData?.get("prefix");
  const prefix = (typeof prefixArg === "string" && prefixArg.trim()) || "MS";

  const po = await db.query.purchaseOrders.findFirst({
    where: eq(purchaseOrders.id, poId),
  });
  if (!po) throw new Error("Bestelling niet gevonden.");
  const items = parsePoLineItems(po.items);
  const line = items[lineIndex];
  if (!line) throw new Error("Regel niet gevonden in deze bestelling.");
  if (line.productId) throw new Error("Deze regel is al aan een product gekoppeld.");

  // Volgende SKU bepalen op basis van bestaande producten met deze prefix.
  const existing = await db
    .select({ sku: products.sku })
    .from(products)
    .where(and(isNotNull(products.sku), ilike(products.sku, `${prefix}%`)));
  const sku = nextSequentialSku(prefix, existing.map((r) => r.sku));

  // Collectie voorinvullen op basis van prefix-conventie.
  const collection = prefix.toUpperCase() === "MS" ? "Wandpanelen" : null;

  const [created] = await db
    .insert(products)
    .values({
      name: line.name || `(nieuw ${sku})`,
      sku,
      collection,
      unit: "stuk",
      costEur: line.unitPrice ? String(line.unitPrice) : null,
      currency: po.currency ?? "EUR",
      isActive: true,
    })
    .returning({ id: products.id });

  // PO-regel terugkoppelen naar het nieuwe product.
  const nextItems = items.map((it, i) =>
    i === lineIndex ? { ...it, productId: created.id, sku } : it,
  );
  await db
    .update(purchaseOrders)
    .set({ items: nextItems, updatedAt: new Date() })
    .where(eq(purchaseOrders.id, poId));

  revalidatePath("/inkooporders");
  revalidatePath(`/inkooporders/${poId}`);
  revalidatePath("/products");
}

export async function deletePurchaseOrder(id: string) {
  const user = await requireUser();
  await assertNotApprovedPortalInvoice(id);
  const existing = await db.query.purchaseOrders.findFirst({
    where: eq(purchaseOrders.id, id),
    columns: { attachments: true, stockAppliedAt: true },
  });
  // Bijgeboekte ontvangst eerst terugdraaien — anders blijft de voorraad
  // verhoogd zonder spoor van de bron.
  if (existing?.stockAppliedAt) await reverseAppliedStock(id, user.id);
  for (const a of normalizePoAttachments(existing?.attachments)) await deletePurchaseOrderFile(a.path);
  await db.delete(purchaseOrders).where(eq(purchaseOrders.id, id));
  revalidatePath("/inkooporders");
  revalidatePath("/");
  redirect("/inkooporders");
}

/** Draai een eerder bijgeboekte PO-ontvangst terug; idempotent via stockAppliedAt. */
async function reverseAppliedStock(poId: string, userId?: string) {
  // Atomair claimen: alleen terugdraaien wat echt bijgeboekt is.
  const [claimed] = await db
    .update(purchaseOrders)
    .set({ stockAppliedAt: null })
    .where(and(eq(purchaseOrders.id, poId), isNotNull(purchaseOrders.stockAppliedAt)))
    .returning({ id: purchaseOrders.id });
  if (!claimed) return;
  const po = await db.query.purchaseOrders.findFirst({ where: eq(purchaseOrders.id, poId) });
  if (!po) return;
  let reversed = 0;
  for (const it of parsePoLineItems(po.items)) {
    if (!it.productId || !it.units) continue;
    // Spiegel van applyStock: kits op componentniveau terugdraaien.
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
    reversed++;
  }
  if (reversed > 0) {
    await db.insert(activities).values({
      type: "note",
      subject: `Voorraad-ontvangst teruggedraaid — inkooporder ${po.reference ?? po.supplier}`,
      body: `${reversed} productregel(s) weer uit de voorraad gehaald.`,
      authorId: userId ?? null,
    });
  }
}

/** Add each line's `units` to the linked product's stock; idempotent per PO. */
async function applyStock(poId: string, userId?: string) {
  const po = await db.query.purchaseOrders.findFirst({
    where: eq(purchaseOrders.id, poId),
  });
  if (!po) return;

  // Atomair claimen: voorkomt dubbel-bijboeken bij dubbel-klikken op "Ontvangen".
  const [claimed] = await db
    .update(purchaseOrders)
    .set({ stockAppliedAt: new Date() })
    .where(and(eq(purchaseOrders.id, poId), isNull(purchaseOrders.stockAppliedAt)))
    .returning({ id: purchaseOrders.id });
  if (!claimed) return;

  let applied = 0;
  for (const it of parsePoLineItems(po.items)) {
    if (!it.productId || !it.units) continue;
    // Zelfde kit-logica als het verkooppad: een pure kit (componenten, geen
    // varianten) wordt op COMPONENTniveau ontvangen — de set-voorraad wordt
    // immers ook uit de componenten berekend en verkoop boekt daar af.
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
    applied++;
  }

  await db.insert(activities).values({
    type: "note",
    subject: `Voorraad bijgewerkt — inkooporder ${po.reference ?? po.supplier}`,
    body: `${applied} productregel(s) toegevoegd aan de voorraad.`,
    authorId: userId ?? null,
  });
}

/**
 * (Her)genereer leesbare PDF's van alle Excel-bijlagen op een inkooporder.
 * Bestaande gegenereerde PDF's (zelfde naam) worden vervangen.
 */
export async function regeneratePurchaseOrderPdfs(id: string) {
  const session = await auth();
  if (!session?.user) redirect("/login");

  const po = await db.query.purchaseOrders.findFirst({
    where: eq(purchaseOrders.id, id),
    columns: { attachments: true },
  });
  if (!po) return;

  const current = normalizePoAttachments(po.attachments);
  const excels = current.filter((a) => isExcelAttachment(a.name));
  if (!excels.length) return;

  // Oude gegenereerde PDF's (zelfde basisnaam) opruimen zodat we ze vervangen.
  const generatedNames = new Set(excels.map((a) => pdfNameFor(a.name)));
  const stale = current.filter((a) => generatedNames.has(a.name));
  for (const s of stale) await deletePurchaseOrderFile(s.path);
  const kept = current.filter((a) => !generatedNames.has(a.name));

  const added: PurchaseOrderAttachment[] = [];
  for (const x of excels) {
    try {
      const buf = await downloadPurchaseOrderBuffer(x.path);
      const pdf = buf ? await buildInvoicePdfAttachment(buf, x.name) : null;
      if (pdf) added.push(pdf);
    } catch (e) {
      console.error("Excel→PDF (knop) mislukt:", e instanceof Error ? e.message : e);
    }
  }

  await db
    .update(purchaseOrders)
    .set({ attachments: [...kept, ...added], updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id));

  revalidatePath(`/inkooporders/${id}`);
}

/**
 * Maak een concept-inkooporder voor alle lage-voorraad-producten in één
 * groep (collectie/categorie). Voorgesteld aantal = drempel − huidige voorraad.
 */
export async function createReorderPurchaseOrder(group: string) {
  await requireUser();
  const lowStock = await db.query.products.findMany({
    where: and(
      eq(products.isActive, true),
      isNotNull(products.stockMin),
      sql`coalesce(${products.stockQty}, 0) < ${products.stockMin}`,
      group === "__overig__"
        ? sql`coalesce(nullif(trim(${products.collection}), ''), nullif(trim(${products.category}), '')) is null`
        : sql`coalesce(nullif(trim(${products.collection}), ''), nullif(trim(${products.category}), '')) = ${group}`,
    ),
    columns: {
      id: true,
      name: true,
      sku: true,
      stockQty: true,
      stockMin: true,
      costEur: true,
      purchaseCostEur: true,
    },
    orderBy: asc(products.name),
  });
  if (!lowStock.length) redirect("/inkooporders/bestellen");

  const items = lowStock.map((p) => ({
    name: p.name,
    sku: p.sku ?? undefined,
    productId: p.id,
    units: Math.max(1, Math.ceil(Number(p.stockMin) - Number(p.stockQty ?? 0))),
    unitPrice: Number(p.purchaseCostEur ?? p.costEur ?? 0),
    note: `Bijbestellen — voorraad ${Number(p.stockQty ?? 0)} onder drempel ${Number(p.stockMin)}`,
  }));

  const [row] = await db
    .insert(purchaseOrders)
    .values({
      supplier: group === "__overig__" ? "" : group,
      status: "draft",
      currency: "EUR",
      orderDate: new Date().toISOString().slice(0, 10),
      items,
      total: String(poTotal(items)),
      notes: "Automatisch voorgesteld op basis van lage voorraad — controleer aantallen en leverancier.",
    })
    .returning({ id: purchaseOrders.id });

  revalidatePath("/inkooporders");
  redirect(`/inkooporders/${row.id}`);
}

/* ───────────────── Te verwerken: mail → inkooporder ───────────────── */

/**
 * Maak één inkooporder uit een (nog niet gekoppelde) e-mail in de review-lijst.
 * Model: één PO per factuur (bij Allpack incl. handling). We pakken de financiële
 * bijlage met het hoogste bedrag als hoofdfactuur, kopiëren álle bijlagen mee,
 * en koppelen de mail. Daarna kun je op de PO-pagina het bedrag/leverancier nog
 * bijstellen.
 */
export async function createPoFromEmail(emailId: string) {
  const user = await requireUser();
  const mail = await db.query.emailInbox.findFirst({ where: eq(emailInbox.id, emailId) });
  if (!mail) return;
  if (mail.linkedPurchaseOrderId) redirect(`/inkooporders/${mail.linkedPurchaseOrderId}`);

  const atts = await db.select().from(mailAttachments).where(eq(mailAttachments.emailId, emailId));
  // Financiële bijlagen (geen proforma); val terug op alle bijlagen als er geen financiële zijn.
  const fin = atts.filter((a) => FINANCIAL_CATEGORIES.includes(a.category) && !isProforma(a.filename));
  const pool = fin.length > 0 ? fin : atts;
  // Hoofdfactuur = grootste bedrag, anders de eerste.
  const primary = [...pool].sort((a, b) => Number(b.amountEur ?? 0) - Number(a.amountEur ?? 0))[0];

  const supplier = (primary?.supplierTag || mail.fromName || mail.fromEmail || "Onbekende leverancier").trim();
  const reference = primary ? buildPurchaseReference(mail.subject, primary.filename) : (mail.subject ?? "").slice(0, 80);
  const total = Number(primary?.amountEur ?? 0);

  // Bijlagen kopiëren naar de PO-bucket (incl. Excel→PDF).
  const poAttachments: PurchaseOrderAttachment[] = [];
  for (const a of pool) {
    const copied = await copyMailAttachmentToPoBucket({ mailStoragePath: a.storagePath, filename: a.filename });
    if (copied) poAttachments.push({ name: copied.name, path: copied.path, size: copied.size, uploadedAt: new Date().toISOString() });
    if (isExcelAttachment(a.filename, a.contentType)) {
      try {
        const xbuf = await downloadMailAttachmentBuffer(a.storagePath);
        const pdfAtt = xbuf ? await buildInvoicePdfAttachment(xbuf, a.filename) : null;
        if (pdfAtt) poAttachments.push(pdfAtt);
      } catch {
        /* PDF-generatie best-effort */
      }
    }
  }

  // Btw uitlezen uit de bronfactuur — zonder subtotaal zou deze inkoop als
  // kost met het INCL.-btw-totaal in de projectcijfers landen. Dezelfde
  // uitlezing als de automatische route; faalt 'ie, dan blijft subtotaal leeg
  // en markeert de UI de regel met "btw?".
  let subtotal: number | null = null;
  if (primary && total > 0) {
    try {
      const ai = await extractInvoiceFieldsWithAI({
        storagePath: primary.storagePath,
        filename: primary.filename,
        contentType: primary.contentType ?? "application/pdf",
      });
      // De AI kan een ander bedrag als "totaal" aanwijzen dan wij; reken daarom
      // met de VERHOUDING en toets die op plausibiliteit (0% t/m 26% btw).
      if (ai?.subtotal != null && ai.subtotal > 0 && ai.total != null && ai.total > 0) {
        const ratio = ai.subtotal / ai.total;
        if (ratio > 0.79 && ratio <= 1.001) subtotal = Math.round(total * ratio * 100) / 100;
      }
    } catch (e) {
      console.warn("[inkooporder uit mail] btw-uitlezing mislukt:", e instanceof Error ? e.message : e);
    }
  }

  const orderDate = (mail.receivedAt ?? new Date()).toISOString().slice(0, 10);
  const [po] = await db
    .insert(purchaseOrders)
    .values({
      supplier,
      reference: reference || null,
      status: "received",
      currency: "EUR",
      orderDate,
      receivedAt: mail.receivedAt ?? new Date(),
      total: total.toFixed(2),
      subtotal: subtotal != null ? subtotal.toFixed(2) : null,
      tax: subtotal != null ? (Math.round((total - subtotal) * 100) / 100).toFixed(2) : null,
      items: [{ name: mail.subject ?? `Factuur ${reference}`, units: 1, unitPrice: total, note: primary ? `Bron: ${primary.filename}` : undefined }],
      attachments: poAttachments,
      notes: `Handmatig uit mail "${mail.subject ?? ""}" (${mail.fromEmail ?? ""}).`,
      stockAppliedAt: new Date(), // geen voorraadmutatie
    })
    .returning({ id: purchaseOrders.id });

  await db.update(emailInbox).set({ linkedPurchaseOrderId: po.id, status: "linked", updatedAt: new Date() }).where(eq(emailInbox.id, emailId));
  await db.insert(activities).values({
    type: "note",
    subject: `Inkoopfactuur uit mail: ${supplier}${reference ? ` · ${reference}` : ""}`,
    body:
      `Bedrag: €${total.toFixed(2)}` +
      (subtotal != null
        ? ` (ex. btw €${subtotal.toFixed(2)})`
        : " · btw niet uitgelezen — vul het subtotaal in") +
      " · controleer en stel zo nodig bij. Nog niet naar Holded gesynced.",
    authorId: user.id,
  });

  revalidatePath("/inkooporders");
  revalidatePath("/inkooporders/te-verwerken");
  redirect(`/inkooporders/${po.id}`);
}

/** Markeer een mail als 'geen inkoopfactuur' → verdwijnt uit de review-lijst. */
export async function dismissEmailFromQueue(emailId: string) {
  await requireUser();
  await db.update(emailInbox).set({ status: "archived", updatedAt: new Date() }).where(eq(emailInbox.id, emailId));
  revalidatePath("/inkooporders/te-verwerken");
}

/**
 * De btw van een inkoopfactuur of bon vastleggen — en de werfregels meenemen.
 *
 * Waarom dit nodig is: staat er geen btw-uitsplitsing op een bon, dan neemt het
 * CRM bij arbeid 21% aan. Dat is voor een weekfactuur van een ploeg juister dan
 * het totaal als kost boeken, maar een contant betaalde bon van een
 * zelfstandige draagt vaak géén btw. Dan staat de kost 21% te laag op de werf,
 * en elke correctie werd bij de volgende herberekening teruggedraaid: "ik pas
 * het bedrag aan en het verandert meteen".
 *
 * Eén keuze zet het recht. De al geboekte werfregels schalen mee, zodat de
 * verdeling exact het nieuwe bedrag ex. btw blijft.
 */
export async function zetInkoopBtw(id: string, formData: FormData) {
  await requireModule("inkoop");
  await assertNotApprovedPortalInvoice(id);
  const keuze = String(formData.get("btw") ?? "").trim();
  if (!isBtwKeuze(keuze)) throw new Error("Onbekend btw-tarief.");

  const po = await db.query.purchaseOrders.findFirst({ where: eq(purchaseOrders.id, id) });
  if (!po) throw new Error("Inkooporder niet gevonden.");

  const { subtotal, tax } = splitsBtw(po.total, keuze);
  await db
    .update(purchaseOrders)
    .set({ subtotal: String(subtotal), tax: String(tax), updatedAt: new Date() })
    .where(eq(purchaseOrders.id, id));

  // De verdeling over werven is op het oude bedrag gemaakt; die moet mee.
  const kosten = await db.query.projectCosts.findMany({
    where: eq(projectCosts.purchaseOrderId, id),
    columns: { id: true, amountEur: true, projectId: true },
  });
  if (kosten.length) {
    const nieuw = schaalVerdeling(kosten.map((k) => Number(k.amountEur) || 0), subtotal);
    for (const [i, k] of kosten.entries()) {
      await db
        .update(projectCosts)
        .set({ amountEur: nieuw[i].toFixed(2), updatedAt: new Date() })
        .where(eq(projectCosts.id, k.id));
      revalidatePath(`/projects/${k.projectId}`);
    }
  }

  // Uren-regels dragen het bedrag in hun tarief; uren blijven staan, het tarief
  // volgt het nieuwe bedrag. Portaal-uren laten we met rust: die komen van de
  // arbeiders zelf.
  const uren = await db.query.timeEntries.findMany({
    where: and(eq(timeEntries.purchaseOrderId, id), isNull(timeEntries.selfLoggedAt)),
    columns: { id: true, hours: true, hourlyCostEur: true, projectId: true },
  });
  if (uren.length) {
    const huidig = uren.map((u) => (Number(u.hours) || 0) * (Number(u.hourlyCostEur) || 0));
    const nieuw = schaalVerdeling(huidig, subtotal);
    for (const [i, u] of uren.entries()) {
      const h = Number(u.hours) || 0;
      if (h <= 0) continue;
      await db
        .update(timeEntries)
        .set({ hourlyCostEur: (nieuw[i] / h).toFixed(6), updatedAt: new Date() })
        .where(eq(timeEntries.id, u.id));
      revalidatePath(`/projects/${u.projectId}`);
    }
  }

  revalidatePath(`/inkooporders/${id}`);
  revalidatePath("/inkooporders");
}
