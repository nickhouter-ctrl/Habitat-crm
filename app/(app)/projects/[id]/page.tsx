import { WorkerWeekReviews } from "@/components/worker-week-reviews";
import { WorkerLumpInvoiceReviews } from "@/components/worker-lump-invoice-reviews";
import { loadCatalogLineCost } from "@/lib/catalog-costs";
import { FinancialDetailsProvider, FinancialInspect, FinancialTable, type FinancialDetail, type FinancialSection } from "@/components/project-financial-details";
import { projectAdvanceLedger } from "@/lib/project-advance-ledger";
import { ActionDialog } from "@/components/action-dialog";
import { ProjectSnapshot } from "@/components/project-snapshot";
import { ProjectFundingSummary } from "@/components/project-funding-summary";
import { loadProjectAdvanceRequests } from "@/lib/project-advance-requests";
import { projectProgress } from "@/lib/project-progress";
import { datumTaal } from "@/lib/i18n/server";
import { tekst as uiTranslation } from '@/lib/i18n/server';
import { loadProjectFunding } from "@/lib/project-funding";
import { projectCostStreams, splitPurchaseCost, splitLooseCost } from "@/lib/project-cost-streams";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ConfirmSubmit } from "@/components/confirm-submit";
import { CopyLinkButton } from "@/components/copy-link-button";
import { SubmitButton } from "@/components/submit-button";

import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  Input,
  LinkButton,
  PageHeader,
  Select,
  StatTile,
  TBody,
  Table,
  Td,
  Th,
  THead,
  Tr,
  Textarea,
} from "@/components/ui";
import { Combobox, type ComboOption } from "@/components/combobox";
import { TimeEntryForm } from "@/components/time-entry-form";
import { TabsRoot, TabsBar, TabPanel } from "@/components/tabs";
import { LayoutDashboard, Wallet, Clock, FileText, Settings, Check, ArrowLeft, RotateCcw, Printer, Send } from "lucide-react";
import { db } from "@/lib/db";
import { holdedProjecten } from "@/lib/holded/sync";
import {
  contacts,
  documents,
  products,
  projectBudgetLines,
  projectCosts,
  projectExtras,
  projectPayments,
  projectPhases,
  projects,
  properties,
  purchaseOrders,
  timeEntries,
  users,
  workerPortalLinks,
  workerWeekSheets,
  workers,
} from "@/lib/db/schema";
import { isOwnProductLine, ownProductGroup, lineNet, docProductMargin, lineCostEur, lineMaterialCostEur, normalizeDocItems } from "@/lib/documents";
import { deliveryTotals } from "@/lib/project-delivery";
import { gecrediteerdeParen } from "@/lib/credit-pairs";
import { poExVat, poExVatAmount, poExVatAssumingSpanishVat } from "@/lib/purchase-orders";
import { DEFAULT_LABOR_MARGIN_PCT, DEFAULT_PURCHASE_MARGIN_PCT, deriveAdvanceCover, deriveProjectMargins, projectWorkProfit } from "@/lib/project-financials";
import { defaultReceiptVatRate, receiptExVat as exBtwVanOntvangst, splitReceipt, splitProjectReceipts } from "@/lib/receipts";
import { moneyForInput } from "@/lib/parse-money";
import { formatEUR } from "@/lib/utils";
import {
  addProjectCost,
  addProjectPayment,
  addTimeEntry,
  approveAllPendingTimeEntries,
  approveTimeEntry,
  attachDocumentToProject,
  createFinalSettlement,
  createWorkerPortalLink,
  deleteProject,
  deleteProjectCost,
  deleteProjectPayment,
  deleteTimeEntry,
  deleteWorkerPortalLink,
  updateTimeEntry,
  linkPurchaseOrderToProject,
  sendBudgetToClient,
  setPhaseProgress,
  setProjectStatus,
  unlinkPurchaseOrder,
  updateProject,
  addProjectAlias,
  deleteProjectAlias,
} from "../actions";
import { AdvanceRequestCard } from "./advance-request-card";
import { ProjectDeliveriesCard } from "./deliveries-card";
import { ProjectExtrasCard } from "./extras-card";
import {
  applyStockOutFromDocument,
  approveEstimateToInvoice,
  cancelSaleReturnStock,
  reverseStockOutFromDocument,
  toggleReserveEstimate,
} from "../../documents/actions";
import { stuurKlantportaalUitnodiging } from "@/app/klant/actions";
import { aliassenVanProject } from "@/lib/project-aliases";
import { requireModuleRead } from "@/lib/auth/guards";

export async function generateMetadata() {
  const uiT = await uiTranslation();
  return { title: uiT("Project") };
}

export default async function ProjectDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    edit?: string;
    // Voorschot opvragen: bedrag/termijn/datum staan in de URL, zodat het
    // concept server-side opgebouwd wordt zonder verborgen toestand.
    vbedrag?: string;
    vtermijn?: string;
    vdatum?: string;
    vmail?: string;
    vstand?: string;
    vrestant?: string;
    lev?: string;
    /** Filter op betaalwijze in de urenlijst: "contant" | "bank". */
    uren?: string;
    /** Idem voor de lijst met losse kosten. */
    kosten?: string;
  }>;
}) {
  await requireModuleRead("projects");
  const uiDateLocale = await datumTaal();
  const uiT = await uiTranslation();
  const { id } = await params;
  const { edit: editEntryId, uren: urenFilterRaw, kosten: kostenFilterRaw, ...voorschotParams } = await searchParams;
  /**
   * Filteren op betaalwijze. Bewust alleen een kijkfilter op de LIJST: de
   * kaarten bovenaan blijven het hele project tonen, want een overzicht dat
   * meebeweegt met een filter is geen overzicht meer.
   */
  const betaalFilter = (v: string | undefined): "contant" | "bank" | "" =>
    v === "contant" || v === "bank" ? v : "";
  const urenFilter = betaalFilter(urenFilterRaw);
  const kostenFilter = betaalFilter(kostenFilterRaw);
  /** Link naar dezelfde pagina met één filter aan/uit, en spring naar de lijst. */
  const filterHref = (welke: "uren" | "kosten", waarde: "" | "contant" | "bank") => {
    const q = new URLSearchParams();
    if (welke === "uren" ? kostenFilter : urenFilter) {
      q.set(welke === "uren" ? "kosten" : "uren", welke === "uren" ? kostenFilter : urenFilter);
    }
    if (waarde) q.set(welke, waarde);
    // Terugkomen in dezelfde sub-lijst, niet bovenaan bij de uren.
    q.set("lijst", welke);
    const qs = q.toString();
    // Altijd #uren: beide lijsten staan in die tab, en de tab-component opent
    // alleen een tab waarvan de hash een geldige tab-id is ("kosten" is een
    // anker binnen die tab, geen tab).
    return `/projects/${id}${qs ? `?${qs}` : ""}#uren`;
  };
  const project = await db.query.projects.findFirst({ where: eq(projects.id, id) });
  if (!project) notFound();

  // Holded-projecten voor de koppeling; Holded onbereikbaar = keuzelijst weg, pagina blijft werken.
  const holdedProjectLijst = await holdedProjecten().catch(() => null);
  const [contactOpts, ownerOpts, propertyOpts, linkedDocs, unlinkedDocs, aliassen] = await Promise.all([
    db.select({ id: contacts.id, name: contacts.name }).from(contacts).orderBy(asc(contacts.name)),
    db.select({ id: users.id, name: users.name, email: users.email }).from(users).orderBy(asc(users.email)),
    db.select({ id: properties.id, title: properties.title }).from(properties).orderBy(asc(properties.title)),
    db
      .select({
        id: documents.id,
        kind: documents.kind,
        status: documents.status,
        docNumber: documents.docNumber,
        title: documents.title,
        totalEur: documents.totalEur,
        subtotalEur: documents.subtotalEur,
        issueDate: documents.issueDate,
        isExternal: documents.isExternal,
        stockAppliedAt: documents.stockAppliedAt,
        reservedAt: documents.reservedAt,
        deliveredAt: documents.deliveredAt,
      })
      .from(documents)
      .where(eq(documents.projectId, id))
      // Oplopend: de offerte bovenaan en de termijnen in volgorde (1 → 10),
      // in plaats van nieuwste-eerst waardoor termijn 10 bovenaan stond.
      .orderBy(asc(documents.issueDate), asc(documents.createdAt)),
    // Documenten die nog niet aan een project hangen — om hier te koppelen.
    db
      .select({
        id: documents.id,
        kind: documents.kind,
        docNumber: documents.docNumber,
        title: documents.title,
        totalEur: documents.totalEur,
      })
      .from(documents)
      .where(and(isNull(documents.projectId), inArray(documents.kind, ["invoice", "estimate", "creditnote"])))
      .orderBy(desc(documents.issueDate), desc(documents.createdAt))
      .limit(500),
    aliassenVanProject(id),
  ]);

  // Marge per project (intern): omzet − kostprijs van regels. We halen ook de
  // OFFERTE (estimate) op, zodat de prognose de productkostprijs op de offerte
  // meeneemt — ook vóór er gefactureerd is (anders lijkt de marge 100%).
  const marginDocs = await db
    .select({ id: documents.id, kind: documents.kind, status: documents.status, docNumber: documents.docNumber, subtotalEur: documents.subtotalEur, totalEur: documents.totalEur, paidEur: documents.paidEur, items: documents.items })
    .from(documents)
    .where(and(eq(documents.projectId, id), inArray(documents.kind, ["estimate", "invoice", "creditnote"])));
  // Factuur + creditnota die elkaar volledig opheffen: netto nul, dus weg uit de
  // lijsten en niet "openstaand". De totalen veranderen er niet door.
  const gecrediteerd = gecrediteerdeParen(marginDocs.map(d => ({ ...d, amount: d.subtotalEur })));
  // Aanbetalingen/voorschotten (proforma of als voorschot gemarkeerde factuur).
  const advanceDocs = await db
    .select({
      id: documents.id,
      kind: documents.kind,
      docNumber: documents.docNumber,
      status: documents.status,
      totalEur: documents.totalEur,
      subtotalEur: documents.subtotalEur,
      vatReverseCharge: documents.vatReverseCharge,
      settledAt: documents.advanceSettledAt,
      items: documents.items,
      issueDate: documents.issueDate,
      isAdvance: documents.isAdvance,
      sourceDocumentId: documents.sourceDocumentId,
    })
    .from(documents)
    .where(
      and(
        eq(documents.projectId, id),
        inArray(documents.kind, ["invoice", "proforma", "fondos"]),
      ),
    )
    .orderBy(desc(documents.createdAt));
  const productCostOf = await loadCatalogLineCost();
  // Marge per document: regel-kostprijs > regel-marge% > catalogus-kostprijs.
  const docMarginCost = (items: unknown) => {
    let cost = 0;
    for (const it of normalizeDocItems(items)) {
      const c = lineCostEur(it, productCostOf);
      if (c != null) cost += c;
    }
    return cost;
  };
  // Materiaal-/productkostprijs voor het projecttotaal (arbeid-regels niet — die
  // zitten al in de uren; geen marge%-afleiding).
  const docMaterialCost = (items: unknown) => {
    let cost = 0;
    for (const it of normalizeDocItems(items)) cost += lineMaterialCostEur(it, productCostOf);
    return cost;
  };
  let projRevenue = 0;
  let projCost = 0; // materiaal-/productkostprijs op facturen (gerealiseerd) — arbeid komt uit de uren
  // Eigen producten apart: verkoop én kostprijs per regel, zodat we de ECHTE
  // marge op wat we zelf leveren kunnen tonen (arbeidregels blijven erbuiten).
  let ownRevenue = 0;
  let ownCost = 0;
  let ownUncostedRevenue = 0;
  const marginByDoc = new Map<string, { margin: number; pct: number | null }>();
  for (const d of marginDocs) {
    const rev = Number(d.subtotalEur ?? 0);
    if (d.kind === "estimate") continue;
    const marginCost = docMarginCost(d.items);
    marginByDoc.set(d.id, { margin: rev - marginCost, pct: rev > 0 ? Math.round(((rev - marginCost) / rev) * 100) : null });
    // Concepten en geannuleerde documenten tellen niet als omzet (zelfde filter
    // als de projectenlijst) — de marge-badge hierboven blijft wel zichtbaar.
    if (d.status === "draft" || d.status === "void") continue;
    const sign = d.kind === "creditnote" ? -1 : 1;
    projRevenue += sign * rev;
    projCost += sign * docMaterialCost(d.items);
    const pm = docProductMargin(d.items, productCostOf);
    ownRevenue += sign * pm.revenue;
    ownCost += sign * pm.cost;
    ownUncostedRevenue += sign * pm.uncostedRevenue;
  }
  // Producten die op het project zijn geleverd zonder losse factuur: de kostprijs
  // hoort bij de kosten en de VERKOOPPRIJS bij wat we doorbelasten. Zonder dit
  // zou zo'n levering een kale kostenpost zijn en leek de marge te laag.
  const leveringen = await deliveryTotals(id);
  ownRevenue += leveringen.price;
  ownCost += leveringen.cost;
  projCost += leveringen.cost;

  // Meerwerk staat BUITEN de aanneemsom maar moet wél doorbelast worden; de
  // kostprijs (als die is ingevuld) hoort bij de kosten.
  const [meerwerkTotaal] = await db
    .select({
      bedrag: sql<number>`coalesce(sum(${projectExtras.amountEur}), 0)::float8`,
      kost: sql<number>`coalesce(sum(${projectExtras.costEur}), 0)::float8`,
      n: sql<number>`count(*)::int`,
    })
    .from(projectExtras)
    // Meerwerk dat al in het afgeboekte werk zit telt niet nog eens mee.
    .where(and(eq(projectExtras.projectId, id), eq(projectExtras.includedInWork, false)));
  const meerwerkBedrag = Number(meerwerkTotaal?.bedrag ?? 0);
  // Ter info: meerwerk dat al in het afgeboekte werk zit (telt hierboven niet mee).
  const [meerwerkInWerk] = await db
    .select({ bedrag: sql<number>`coalesce(sum(${projectExtras.amountEur}), 0)::float8` })
    .from(projectExtras)
    .where(and(eq(projectExtras.projectId, id), eq(projectExtras.includedInWork, true)));
  const meerwerkInWerkBedrag = Number(meerwerkInWerk?.bedrag ?? 0);
  ownRevenue += meerwerkBedrag;
  ownCost += Number(meerwerkTotaal?.kost ?? 0);
  projCost += Number(meerwerkTotaal?.kost ?? 0);

  // invoiceDocs = alleen facturen/creditnota's (voor de gefactureerd-lijst onderaan).
  const invoiceDocs = marginDocs.filter((d) => d.kind !== "estimate");
  // Openstaand (ex. btw): onbetaalde facturen, subtotaal × onbetaalde fractie.
  let openOutstanding = 0;
  for (const d of marginDocs) {
    if (d.kind !== "invoice") continue;
    if (d.status === "draft" || d.status === "void" || d.status === "paid" || gecrediteerd.has(d.id)) continue;
    const total = Number(d.totalEur ?? 0);
    const paid = Number(d.paidEur ?? 0);
    if (total <= paid) continue;
    openOutstanding += total > 0 ? Number(d.subtotalEur ?? 0) * ((total - paid) / total) : 0;
  }
  // Let op: géén projRevenue − projCost meer als "marge". Dat telde regels zonder
  // kostprijs (bv. de aanbetaling FAC-2026-0028) als 100% marge. De marge op eigen
  // producten wordt gemeten met docProductMargin — zie `margins` verderop.

  // Producten in dit project: gereserveerd (uit gemarkeerd-gereserveerde offertes) vs.
  // verkocht (uit facturen − creditnota's). Geeft inzicht in wat er naar de klus
  // gaat én wat er voor het project is gereserveerd.
  const projDocItems = await db
    .select({
      kind: documents.kind,
      status: documents.status,
      reservedAt: documents.reservedAt,
      items: documents.items,
    })
    .from(documents)
    .where(and(eq(documents.projectId, id), inArray(documents.kind, ["estimate", "invoice", "creditnote"])));
  type Agg = {
    name: string;
    productId: string | null;
    reserved: number;
    sold: number;
    reservedAmt: number;
    soldAmt: number;
  };
  const prodAgg = new Map<string, Agg>();
  for (const d of projDocItems) {
    for (const it of normalizeDocItems(d.items)) {
      // Alleen échte catalogusproducten (met productkoppeling) tellen als
      // gereserveerd/verkocht — werk-regels uit het prijzenboek (stucwerk,
      // containers, …) zijn geen voorraad.
      const key = it.productId;
      if (!key || !it.units) continue;
      const entry =
        prodAgg.get(key) ??
        ({
          name: (it.name || it.description || "—").trim(),
          productId: it.productId ?? null,
          reserved: 0,
          sold: 0,
          reservedAmt: 0,
          soldAmt: 0,
        } satisfies Agg);
      const u = Number(it.units) || 0;
      const amt = (Number(it.price) || 0) * u;
      // Gereserveerd = geaccepteerde offertes én offertes die handmatig op
      // 'gereserveerd' zijn gezet (reservedAt). Wat al verkocht (gefactureerd) is
      // wordt hieronder via 'sold' weer afgetrokken (reservedNet).
      if (d.kind === "estimate" && (d.status === "accepted" || d.reservedAt)) {
        entry.reserved += u;
        entry.reservedAmt += amt;
      } else if (d.kind === "invoice") {
        entry.sold += u;
        entry.soldAmt += amt;
      } else if (d.kind === "creditnote") {
        entry.sold -= u;
        entry.soldAmt -= amt;
      }
      prodAgg.set(key, entry);
    }
  }
  // Foto's ophalen voor de gekoppelde producten.
  const aggPids = [...prodAgg.values()].map((p) => p.productId).filter((x): x is string => !!x);
  const imgRows = aggPids.length
    ? await db
        .select({ id: products.id, imageUrl: products.imageUrl })
        .from(products)
        .where(inArray(products.id, aggPids))
    : [];
  const imgById = new Map(imgRows.map((r) => [r.id, r.imageUrl]));
  // Gereserveerd telt alleen wat nog niet verkocht is (reservering − verkocht).
  const aggList = [...prodAgg.values()].map((p) => ({
    ...p,
    image: p.productId ? (imgById.get(p.productId) ?? null) : null,
    reservedNet: Math.max(0, p.reserved - p.sold),
    reservedNetAmt: p.reserved > 0 ? Math.max(0, p.reserved - p.sold) * (p.reservedAmt / p.reserved) : 0,
  }));
  const reservedProducts = aggList
    .filter((p) => p.reservedNet > 0)
    .sort((a, b) => b.reservedNet - a.reservedNet);
  const soldProducts = aggList.filter((p) => p.sold !== 0).sort((a, b) => b.sold - a.sold);

  // Een offerte die al tot een factuur (zelfde bedrag) heeft geleid telt niet
  // meer als reservering — toon 'm dan als "Gefactureerd" zonder omzet-knop.
  const invoiceTotalsForConv = linkedDocs
    .filter((d) => d.kind === "invoice" && d.status !== "void")
    .map((d) => Number(d.totalEur ?? 0));
  const isEstimateConverted = (total: number) =>
    invoiceTotalsForConv.some((t) => Math.abs(t - total) <= 0.02);

  // ─────────── Job-costing: uren (arbeid), kosten/inkoop, begroting, doel ───────────
  const [timeRows, costRows, paymentRows, budgetRows, linkedPOs, workerRows, unlinkedPOs, estTotals, phaseRows] =
    await Promise.all([
      db.select().from(timeEntries).where(eq(timeEntries.projectId, id)).orderBy(desc(timeEntries.date)),
      db.select().from(projectCosts).where(eq(projectCosts.projectId, id)).orderBy(desc(projectCosts.date)),
      // Ontvangsten mét het document waar ze uit voortkomen, zodat je ziet welke
      // regels automatisch uit een betaalde factuur komen.
      db
        .select({
          id: projectPayments.id,
          date: projectPayments.date,
          amountEur: projectPayments.amountEur,
          method: projectPayments.method,
          description: projectPayments.description,
          note: projectPayments.note,
          documentId: projectPayments.documentId,
          advanceRequestId: projectPayments.advanceRequestId,
          vatRate: projectPayments.vatRate,
          vatAmountEur: projectPayments.vatAmountEur,
          docNumber: documents.docNumber,
          docSubtotal: documents.subtotalEur,
          docTotal: documents.totalEur,
        })
        .from(projectPayments)
        .leftJoin(documents, eq(documents.id, projectPayments.documentId))
        .where(eq(projectPayments.projectId, id))
        .orderBy(desc(projectPayments.date)),
      db
        .select()
        .from(projectBudgetLines)
        .where(eq(projectBudgetLines.projectId, id))
        .orderBy(asc(projectBudgetLines.sortOrder), asc(projectBudgetLines.createdAt)),
      db.select().from(purchaseOrders).where(eq(purchaseOrders.projectId, id)).orderBy(desc(purchaseOrders.orderDate)),
      db.select().from(workers).where(eq(workers.active, true)).orderBy(asc(workers.name)),
      db
        .select({
          id: purchaseOrders.id,
          supplier: purchaseOrders.supplier,
          reference: purchaseOrders.reference,
          total: purchaseOrders.total,
          subtotal: purchaseOrders.subtotal,
          tax: purchaseOrders.tax,
          items: purchaseOrders.items,
          status: purchaseOrders.status,
        })
        .from(purchaseOrders)
        .where(
          and(
            isNull(purchaseOrders.projectId),
            eq(purchaseOrders.currency, "EUR"),
            // Al over werven verdeeld (uren-/kostenregels met deze order als
            // bron)? Dan hoort hij hier niet meer tussen — nogmaals koppelen
            // zou het bedrag dubbel tellen.
            sql`not exists (select 1 from ${timeEntries} te where te.purchase_order_id = ${purchaseOrders.id})`,
            sql`not exists (select 1 from ${projectCosts} pc where pc.purchase_order_id = ${purchaseOrders.id})`,
          ),
        )
        .orderBy(desc(purchaseOrders.orderDate))
        .limit(200),
      db
        .select({ subtotalEur: documents.subtotalEur })
        .from(documents)
        .where(and(eq(documents.projectId, id), eq(documents.kind, "estimate"))),
      db.select().from(projectPhases).where(eq(projectPhases.projectId, id)).orderBy(asc(projectPhases.sortOrder)),
    ]);

  // Portaal-uren tellen pas mee na goedkeuring (kantoor controleert eerst).
  const isPendingEntry = (t: (typeof timeRows)[number]) => t.selfLoggedAt != null && t.approvedAt == null;
  const approvedTimeRows = timeRows.filter((t) => !isPendingEntry(t));
  const pendingTimeRows = timeRows.filter(isPendingEntry);
  const pendingHours = pendingTimeRows.reduce((s, t) => s + Number(t.hours ?? 0), 0);
  const laborHours = approvedTimeRows.reduce((s, t) => s + Number(t.hours ?? 0), 0);
  const laborCost = approvedTimeRows.reduce((s, t) => s + Number(t.hours ?? 0) * Number(t.hourlyCostEur ?? 0), 0);
  // Intern: wat we de jongens ÉCHT betalen. Contante uren gaan soms tegen € 28
  // naar de klant terwijl we € 20 betalen; het verschil is extra winst voor ons
  // en mag nergens in het voorschot of het klantoverzicht opduiken.
  const werkelijkUurtarief = (t: (typeof timeRows)[number]) =>
    t.actualHourlyCostEur != null ? Number(t.actualHourlyCostEur) : Number(t.hourlyCostEur ?? 0);
  const laborCostActual = approvedTimeRows.reduce((s, t) => s + Number(t.hours ?? 0) * werkelijkUurtarief(t), 0);
  const laborRateGain = Math.round((laborCost - laborCostActual) * 100) / 100;
  const laborRateGainHours = approvedTimeRows
    .filter((t) => t.actualHourlyCostEur != null)
    .reduce((s, t) => s + Number(t.hours ?? 0), 0);
  // Als uren gekoppelde inkooporders tellen NIET als materiaal (ze zitten al als
  // arbeidskost in de uren via een uren-regel) — anders dubbel.
  const materialPOs = linkedPOs.filter((p) => !p.countAsLabor);
  // Welke gekoppelde inkooporders zijn écht al als uren- of kostenregel geboekt?
  // Een arbeidsfactuur wordt hierboven uit de inkoop gelaten omdat hij via een
  // urenregel binnenkomt. Ontbreekt die regel, dan telt de factuur NERGENS mee —
  // dat is op deze pagina niet te zien, en zo bleef € 1.095 van Hoogendijk 260055
  // buiten drie werven. Daarom halen we hier op wat er echt geboekt is.
  const poIds = linkedPOs.map((p) => p.id);
  const [urenBronnen, kostenBronnen] = poIds.length
    ? await Promise.all([
        db
          .select({ poId: timeEntries.purchaseOrderId })
          .from(timeEntries)
          .where(inArray(timeEntries.purchaseOrderId, poIds)),
        db
          .select({ poId: projectCosts.purchaseOrderId })
          .from(projectCosts)
          .where(inArray(projectCosts.purchaseOrderId, poIds)),
      ])
    : [[], []];
  const poGeboekt = new Set(
    [...urenBronnen, ...kostenBronnen].map((r) => r.poId).filter((v): v is string => !!v),
  );
  const arbeidPOs = linkedPOs.filter((p) => p.countAsLabor);
  /** Arbeidsfacturen die als urenregel in `laborCost` zitten. */
  const arbeidPoCost = arbeidPOs
    .filter((p) => poGeboekt.has(p.id))
    .reduce((sum, p) => sum + poExVatAssumingSpanishVat(p).amount, 0);
  /** Arbeidsfacturen zonder urenregel: die tellen nergens mee. */
  const arbeidZonderUren = arbeidPOs.filter((p) => !poGeboekt.has(p.id));
  const arbeidZonderUrenCost = arbeidZonderUren.reduce(
    (sum, p) => sum + poExVatAssumingSpanishVat(p).amount,
    0,
  );

  /**
   * Contant versus per factuur. De bedragen komen van de regels die ÉCHT
   * meetellen (portaal-uren pas na goedkeuring), zodat "samen" gelijk is aan de
   * kostprijs in de kaart hierboven. Het filter hieronder verbergt alleen
   * regels; aan deze totalen verandert het niets.
   */
  const urenPer = (wijze: "cash" | "invoice") => {
    const rijen = approvedTimeRows.filter((t) => t.paymentMethod === wijze);
    return {
      uren: rijen.reduce((sum, t) => sum + Number(t.hours ?? 0), 0),
      kost: rijen.reduce((sum, t) => sum + Number(t.hours ?? 0) * Number(t.hourlyCostEur ?? 0), 0),
    };
  };
  const urenContant = urenPer("cash");
  const urenFactuur = urenPer("invoice");
  const zichtbareTimeRows = urenFilter
    ? timeRows.filter((t) => (t.paymentMethod === "cash") === (urenFilter === "contant"))
    : timeRows;
  // Uren uit één weekstaat staan als één regel: periode, bouwer, factuur. Per
  // dag uitklappen; de losse dagregels maakten de lijst onleesbaar lang.
  const weekSheetIds = [...new Set(zichtbareTimeRows.flatMap((t) => (t.weekSheetId ? [t.weekSheetId] : [])))];
  const weekSheetInfo = new Map(
    (weekSheetIds.length
      ? await db
          .select({ id: workerWeekSheets.id, weekStart: workerWeekSheets.weekStart, days: workerWeekSheets.days, worker: workers.name,
            invoiceNumber: sql<string | null>`${workerWeekSheets.invoice}->>'number'`, invoiceStatus: workerWeekSheets.invoiceStatus })
          .from(workerWeekSheets)
          .innerJoin(workers, eq(workers.id, workerWeekSheets.workerId))
          .where(inArray(workerWeekSheets.id, weekSheetIds))
      : []
    ).map((w) => [w.id, w]),
  );
  type UrenRegel = (typeof zichtbareTimeRows)[number];
  const urenGroepen: ({ week: null; t: UrenRegel } | { week: string; rows: UrenRegel[] })[] = [];
  for (const t of zichtbareTimeRows) {
    if (!t.weekSheetId || !weekSheetInfo.has(t.weekSheetId)) { urenGroepen.push({ week: null, t }); continue; }
    const groep = urenGroepen.find((g) => g.week === t.weekSheetId);
    if (groep && groep.week) groep.rows.push(t);
    else urenGroepen.push({ week: t.weekSheetId, rows: [t] });
  }

  // Losse kosten én inkoopfacturen (niet de uren-facturen: die staan bij de uren).
  const kostenPer = (wijze: "cash" | "invoice") =>
    costRows.filter((c) => c.paymentMethod === wijze).reduce((sum, c) => sum + Number(c.amountEur ?? 0), 0) +
    materialPOs.filter((p) => p.paymentMethod === wijze).reduce((sum, p) => sum + poExVat(p).amount, 0);
  const kostenContant = kostenPer("cash");
  const kostenFactuur = kostenPer("invoice");
  const zichtbareCostRows = kostenFilter
    ? costRows.filter((c) => (c.paymentMethod === "cash") === (kostenFilter === "contant"))
    : costRows;
  /** Wat er in de getoonde selectie staat — de regel onder de lijst. */
  const zichtbareUrenKost = zichtbareTimeRows
    .filter((t) => !isPendingEntry(t))
    .reduce((sum, t) => sum + Number(t.hours ?? 0) * Number(t.hourlyCostEur ?? 0), 0);
  const zichtbareKostenSom = zichtbareCostRows.reduce((sum, c) => sum + Number(c.amountEur ?? 0), 0);

  /** Filterknopjes + de totalen per betaalwijze, gedeeld door beide lijsten. */
  const renderPaymentFilter = ({
    welke,
    actief,
    contant,
    factuur,
    contantExtra,
    factuurExtra,
  }: {
    welke: "uren" | "kosten";
    actief: "" | "contant" | "bank";
    contant: number;
    factuur: number;
    contantExtra?: string;
    factuurExtra?: string;
  }) => (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-background px-3 py-2 text-xs">
      <span className="font-medium">{uiT("Betaald")}</span>
      {([
        ["", "Alles", contant + factuur, undefined],
        ["contant", "Contant", contant, contantExtra],
        ["bank", "Per factuur", factuur, factuurExtra],
      ] as const).map(([waarde, label, bedrag, extra]) => (
        <Link
          key={waarde}
          href={filterHref(welke, waarde)}
          className={`rounded-md border px-2.5 py-1 tabular-nums transition-colors ${
            actief === waarde
              ? "border-accent bg-accent/10 font-medium text-accent"
              : "border-transparent text-muted hover:bg-background-soft"
          }`}
        >
          {uiT(label)} {formatEUR(bedrag)}
          {extra ? <span className="ml-1 opacity-70">{extra}</span> : null}
        </Link>
      ))}
      {actief ? (
        <span className="text-muted">{uiT("— je ziet nu alleen")} {actief === "contant" ? uiT("contante") : uiT("per factuur betaalde")} {uiT("regels; de kaarten bovenaan blijven het hele project tonen.")}</span>
      ) : null}
    </div>
  );

  const funding = await loadProjectFunding(id);
  const projectFunding = funding.get(id);
  const costStreams = projectFunding?.costs ?? projectCostStreams(materialPOs,costRows);
  const poCost = materialPOs.reduce((s, p) => s + poExVatAmount(p), 0);
  const looseCost = costRows.reduce((s, c) => s + Number(c.amountEur ?? 0), 0);
  const materialCost = costStreams.material + costStreams.other;

  // Ontvangen betalingen van de klant (incl. btw) — informatief, los van de
  // factuurgebaseerde omzet/marge hierboven.
  // Voorschotverzoeken waar nog iets op openstaat — om een (deel)betaling aan
  // te kunnen hangen. Een klant maakt op een verzoek van € 50.000 soms eerst
  // € 30.000 over; zonder deze koppeling zie je nergens wat er nog moet komen.
  const advanceRequestRows = await loadProjectAdvanceRequests(id, null);
  const openAdvanceRequests = advanceRequestRows
    .map((v) => {
      const gevraagd = v.amountEur != null ? Number(v.amountEur) : 0;
      const open = Math.round((gevraagd - Number(v.ontvangen)) * 100) / 100;
      const termijn = (v.subject ?? "").replace(/^Voorschot:\s*/, "").match(/\d{2}-\d{2}-\d{4}\s+(.*)$/)?.[1];
      return { id: v.id, open, label: `${termijn ?? "voorschot"} — nog ${formatEUR(open)} van ${formatEUR(gevraagd)}` };
    })
    .filter((v) => v.open > 0.01);

  const receivedTotal = paymentRows.reduce((s, p) => s + Number(p.amountEur ?? 0), 0);
  // Betalingen worden incl. btw geboekt; de samenvattingen rekenen ex. btw.
  // De omrekening per ontvangst (contant, factuurverhouding, 21%-aanname)
  // staat in lib/receipts.ts en wordt gedeeld met de projectenlijst.
  const advanceLedger = projectAdvanceLedger(advanceDocs, paymentRows);
  const receivedTotalEx = paymentRows.reduce((s, p) => s + exBtwVanOntvangst(p), 0);

  /**
   * Voorschotten: geld dat binnen is zonder dat er een eigen factuur tegenover
   * staat. Dat moet op de eindafrekening verrekend worden, anders betaalt de
   * klant twee keer. Ontvangsten die WEL aan een factuur hangen zitten al in
   * "gefactureerd" en tellen hier dus niet mee.
   */
  /**
   * Al gefactureerd maar nog niet betaald. Een verstuurde factuur is geen geld:
   * bij Silvestre staan F260012 en F260013 (samen € 25.056,45 ex. btw) al maanden
   * open. Die horen dus niet bij "al ontvangen".
   */


  const voorschottenOnverrekendEx = paymentRows
    .filter((p) => !p.documentId)
    .reduce((s, p) => s + exBtwVanOntvangst(p), 0);

  // Eigen-productkost: gerealiseerd = op facturen; verwacht = het meest complete
  // beeld (offerte als die hoger is dan wat al gefactureerd is). Voorkomt zowel
  // "100% marge" (offerte nog niet gefactureerd) als dubbeltelling.
  const ownProductCostRealized = projectFunding?.own.bookedCost ?? projCost;
  const realizedCost = laborCost + materialCost + ownProductCostRealized; // kosten tot nu toe

  // Ontvangen klantgeld minus het geboekte werk tegen klantprijs.
  // De gedeelde berekening houdt projectenlijst en detail gelijk.
  const ownShareByDoc = funding.get(id)?.ownShareByDoc ?? new Map<string, number>();
  const receiptSplit = splitProjectReceipts(paymentRows, ownShareByDoc);
  const cover = funding.get(id)?.cover ?? deriveAdvanceCover({ laborCost, purchaseCost: materialCost,
    coverReceivedEx: receiptSplit.liquidReceived,
    ownProductReceivedEx: receiptSplit.ownProductReceived,
    requiredRevenue: laborCost * (1 + Number(project.laborMarginPct ?? 15) / 100)
      + materialCost * (1 + Number(project.purchaseMarginPct ?? 15) / 100),
  });

  // Begroting: targetprijzen (verkoop) + geraamde kosten per onderdeel.
  const budgetTargetBase = budgetRows.reduce((s, b) => s + Number(b.amountEur ?? 0), 0);
  const budgetCostTotal = budgetRows.reduce((s, b) => s + Number(b.estimatedCostEur ?? 0), 0);
  const contingencyPct = project.contingencyPct != null ? Number(project.contingencyPct) : 0;
  const contingencyAmt = contingencyPct > 0 ? Math.round(budgetTargetBase * (contingencyPct / 100) * 100) / 100 : 0;
  const budgetTargetTotal = budgetTargetBase + contingencyAmt;

  // Doel/omzetbaseline: aanneemprijs > begroting-targettotaal > offertetotaal.
  // Is er geen expliciet doel maar wél al gefactureerd, dan is het doel minstens
  // wat er gefactureerd is (anders zou het doel 0 zijn naast 40k omzet).
  const estimateSubtotal = estTotals.reduce((s, e) => s + Number(e.subtotalEur ?? 0), 0);
  const contractPrice = project.contractPriceEur != null ? Number(project.contractPriceEur) : null;
  const explicitTarget =
    contractPrice ?? (budgetTargetTotal > 0 ? budgetTargetTotal : estimateSubtotal > 0 ? estimateSubtotal : null);
  const targetRevenue = explicitTarget != null ? Math.max(explicitTarget, projRevenue) : projRevenue;
  const targetIsImplicit = explicitTarget == null;
  // Wat de klant al heeft betaald (ontvangsten) telt — net als wat al formeel is
  // gefactureerd — mee als "afgehandeld" richting de aanneemprijs. Zo beweegt
  // "nog te factureren" mee zodra er een ontvangst wordt geboekt.
  // Ontvangsten uit een betaald voorschot-FACTUUR zitten al in projRevenue
  // (gefactureerd) — die niet nogmaals aftrekken richting de aanneemprijs.
  const notInvoicedAdvancesEx = voorschottenOnverrekendEx;
  const settledToTarget = projRevenue + notInvoicedAdvancesEx;
  const toInvoice = Math.max(0, targetRevenue - settledToTarget);

  // Resultaat TOT NU TOE = doel − werkelijke (gerealiseerde) kosten tot nu toe.
  // Norm: minimaal 15% marge → kosten mogen max. 85% van het doel zijn (kostenplafond).
  const MIN_MARGIN_PCT = 100 * 15 / 115;
  /** Leesbaar op het scherm: 13,0% i.p.v. 13.043478260869565%. */
  const pct1 = (v: number) => v.toFixed(1).replace(".", ",");
  const MIN_MARGIN_LABEL = pct1(MIN_MARGIN_PCT);
  const resultToDate = targetRevenue - realizedCost;
  const resultMarginPct = targetRevenue > 0 ? Math.round((resultToDate / targetRevenue) * 100) : null;
  const costRatio = targetRevenue > 0 ? realizedCost / targetRevenue : null;
  const maxCost = targetRevenue * (1 - MIN_MARGIN_PCT / 100); // kostenplafond voor 15% marge
  const costHeadroom = maxCost - realizedCost; // + = ruimte over, − = boven plafond
  const resultTone =
    resultMarginPct == null
      ? "neutral"
      : resultMarginPct < 0
        ? "danger"
        : resultMarginPct < MIN_MARGIN_PCT
          ? "warning"
          : "success";

  // Marge per stroom: uren tegen een norm, eigen producten echt gemeten, inkoop
  // derden puur als kost (die zit in de aanneemprijs, niet in een eigen marge).
  const margins = projectFunding?.margins ?? deriveProjectMargins({
    laborCost,
    laborMarginPct: project.laborMarginPct != null ? Number(project.laborMarginPct) : null,
    productRevenue: ownRevenue,
    productCost: ownCost,
    uncostedProductRevenue: ownUncostedRevenue,
    purchaseCost: materialCost,
    purchaseMarginPct: project.purchaseMarginPct != null ? Number(project.purchaseMarginPct) : null,
  });
  const ownProductRevenue = projectFunding?.own.totalRevenue ?? margins.productRevenue + margins.uncostedProductRevenue;

  /* ── Eigen kosten: wat zijn WIJ echt kwijt? ──────────────────────────────
     Alles hierboven (voorschot, brutowinst, klantoverzicht) rekent met het
     doorberekende uurtarief. Hier staat wat er werkelijk de deur uit ging:
     uren tegen wat de arbeider echt kreeg, plus inkoop en eigen producten
     tegen kostprijs. Alleen voor intern gebruik. */
  const ownCostLabor = Math.round(laborCostActual * 100) / 100;
  const ownCostOther = Math.round((realizedCost - laborCost - ownProductCostRealized) * 100) / 100;
  const ownCostProducts = Math.round(ownProductCostRealized * 100) / 100;
  const ownCostTotal = Math.round((ownCostLabor + ownCostOther + ownCostProducts) * 100) / 100;
  const ownCashPosition = Math.round((receivedTotalEx - ownCostTotal) * 100) / 100;
  const bookedGrossProfit = Math.round((projectWorkProfit(cover) + margins.productMargin) * 100) / 100;
  const realGrossProfit = Math.round((bookedGrossProfit + laborRateGain) * 100) / 100;
  const realExpectedResult = Math.round((targetRevenue - ownCostTotal) * 100) / 100;
  const eigenKostenCard = (
    <Card id="eigen-kosten" data-own-costs className="mb-5 scroll-mt-24">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle>{uiT("Eigen kosten — wat zijn wij echt kwijt?")}</CardTitle>
            <span className="text-xs text-muted">{uiT("intern · niet zichtbaar voor de klant · alle bedragen ex. btw")}</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <LinkButton href={`/projects/${id}/stand-intern/pdf`} target="_blank" variant="secondary">
              <Printer className="size-4" /> {uiT("Interne stand (PDF)")}
            </LinkButton>
            <LinkButton href={`/projects/${id}/kostenoverzicht-intern/pdf`} target="_blank" variant="secondary">
              <Printer className="size-4" /> {uiT("Kostenoverzicht intern (PDF)")}
            </LinkButton>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid gap-5 lg:grid-cols-2">
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt>
                {uiT("Uren — werkelijk betaald")}
                <span className="block text-xs text-muted">
                  {uiT("{v0} uur", { v0: laborHours.toLocaleString(uiDateLocale) })}
                  {laborRateGain !== 0 ? ` · ${uiT("doorberekend als {v0}", { v0: formatEUR(laborCost) })}` : ""}
                </span>
              </dt>
              <dd className="tabular-nums">{formatEUR(ownCostLabor)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>{uiT("Bouwmaterialen, inkoop derden en overige kosten")}</dt>
              <dd className="tabular-nums">{formatEUR(ownCostOther)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>{uiT("Kostprijs eigen producten")}</dt>
              <dd className="tabular-nums">{formatEUR(ownCostProducts)}</dd>
            </div>
            <div className="flex justify-between gap-2 border-t pt-2 font-semibold">
              <dt>{uiT("Totaal echt kwijt")}</dt>
              <dd data-own-cost-total data-amount={ownCostTotal} className="tabular-nums">{formatEUR(ownCostTotal)}</dd>
            </div>
          </dl>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt>{uiT("Ontvangen van de klant")}</dt>
              <dd className="tabular-nums">{formatEUR(receivedTotalEx)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>{uiT("Ontvangen min echt kwijt")}<span className="block text-xs text-muted">{uiT("wat er nu netto in de kas zit voor dit project")}</span></dt>
              <dd className={`tabular-nums font-medium ${ownCashPosition < 0 ? "text-danger" : "text-success"}`}>{formatEUR(ownCashPosition)}</dd>
            </div>
            <div className="flex justify-between gap-2 border-t pt-2">
              <dt>{uiT("Brutowinst volgens projectstand")}</dt>
              <dd className="tabular-nums">{formatEUR(bookedGrossProfit)}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>
                {uiT("+ verschil doorberekend en betaald uurtarief")}
                {laborRateGainHours > 0 && <span className="block text-xs text-muted">{uiT("over {v0} uur met een lager werkelijk tarief", { v0: laborRateGainHours.toLocaleString(uiDateLocale) })}</span>}
              </dt>
              <dd className="tabular-nums">{formatEUR(laborRateGain)}</dd>
            </div>
            <div className="flex justify-between gap-2 font-semibold">
              <dt>{uiT("Echte brutowinst tot nu toe")}</dt>
              <dd data-real-gross-profit data-amount={realGrossProfit} className={`tabular-nums ${realGrossProfit < 0 ? "text-danger" : "text-success"}`}>{formatEUR(realGrossProfit)}</dd>
            </div>
            {!targetIsImplicit && (
              <div className="flex justify-between gap-2 text-muted">
                <dt>{uiT("Verwacht resultaat op echte kosten")}<span className="block text-xs">{uiT("{v0} min echt kwijt", { v0: contractPrice != null ? uiT("aanneemprijs") : uiT("doel") })}</span></dt>
                <dd className="tabular-nums">{formatEUR(realExpectedResult)}</dd>
              </div>
            )}
          </dl>
        </div>
        <p className="mt-4 text-xs leading-relaxed text-muted">{uiT("Uren tellen hier tegen wat de arbeider echt kreeg. Staat bij een urenregel geen 'werkelijk betaald', dan geldt het gewone tarief. Algemene bedrijfskosten zijn niet afgetrokken.")}</p>
      </CardContent>
    </Card>
  );

  const PAY_LABEL = { cash: "Contant", invoice: "Per factuur" } as const;
  const RECEIVED_METHOD_LABEL: Record<string, string> = {
    cash: "Contant",
    bank: "Bankoverschrijving",
    invoice: "Via factuur",
    advance: "Voorschot",
    other: "Overig",
  };
  const BUDGET_CAT_LABEL: Record<string, string> = {
    labor: "Arbeid",
    material: "Materiaal",
    subcontractor: "Onderaanneming",
    equipment: "Materieel",
    other: "Overig",
  };
  // Begroting-samenvatting voor de compacte kaart (de builder zit op /begroting).
  const budgetLineCount = budgetRows.length;
  const hasBudgetContent = budgetLineCount > 0 || phaseRows.length > 0;
  const progress = projectProgress(phaseRows, budgetRows);
  const begrootMarge = budgetTargetBase - budgetCostTotal;
  const begrootMargePct = budgetTargetBase > 0 ? Math.round((begrootMarge / budgetTargetBase) * 100) : null;
  // Urenportaal-links van dit project (arbeider → persoonlijke invul-link).
  const portalLinkRows = await db
    .select({
      id: workerPortalLinks.id,
      token: workerPortalLinks.token,
      workerId: workerPortalLinks.workerId,
      workerName: workers.name,
    })
    .from(workerPortalLinks)
    .innerJoin(workers, eq(workers.id, workerPortalLinks.workerId))
    .where(eq(workerPortalLinks.projectId, id))
    .orderBy(asc(workers.name));
  const h = await headers();
  const host = h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto") ?? (host.includes("localhost") ? "http" : "https");
  const portalBase = `${proto}://${host}/uren`;
  const linkedWorkerIds = new Set(portalLinkRows.map((l) => l.workerId));
  const unlinkedWorkers = workerRows.filter((w) => !linkedWorkerIds.has(w.id));

  const workerOptions = workerRows.map((w) => ({
    value: w.id,
    label: w.name + (w.role ? ` · ${w.role}` : ""),
    rate: Number(w.hourlyCostEur ?? 0),
    hourlyCostEur: w.hourlyCostEur != null ? Number(w.hourlyCostEur) : null,
    hourlyCostCashEur: w.hourlyCostCashEur != null ? Number(w.hourlyCostCashEur) : null,
    defaultPaymentMethod: w.defaultPaymentMethod,
  }));

  const contactOptions: ComboOption[] = contactOpts.map((c) => ({ value: c.id, label: c.name }));
  const ownerOptions: ComboOption[] = ownerOpts.map((u) => ({ value: u.id, label: u.name ?? u.email }));
  const propertyOptions: ComboOption[] = propertyOpts.map((p) => ({ value: p.id, label: p.title }));

  const docMeta = new Map(linkedDocs.map(d => [d.id, d]));
  const docLabel = (id: string) => { const d = docMeta.get(id); return `${d?.docNumber ?? id}${d?.isExternal ? ` · ${d.title?.includes("Creadores") ? "Creadores" : uiT("Extern")}` : ""}`; };
  const receiptSection: FinancialSection = {
    title: uiT("Ontvangen betalingen"), columns: [uiT("Bron"), uiT("Datum"), uiT("Ontvangen ex. btw"), uiT("Eigen producten"), uiT("Werkgeld")],
    note: uiT("Gemengde facturen worden naar verhouding verdeeld. Verrekende voorschotten volgen de product- en werkverdeling van de factuur waarop ze zijn verrekend."),
    rows: paymentRows.map(p => { const split = splitReceipt(p, ownShareByDoc); return {
      cells: [p.docNumber ?? p.description ?? uiT("Voorschot"), p.date ?? "—", formatEUR(split.totalReceived), formatEUR(split.ownProductReceived), formatEUR(split.liquidReceived)],
      href: p.documentId ? `/documents/${p.documentId}` : "#ontvangen",
    }; }),
  };
  const productSection: FinancialSection = {
    title: uiT("Eigen producten op facturen en creditnota’s"),
    columns: [uiT("Factuur"), uiT("Product"), uiT("Aantal"), uiT("Verkoop"), uiT("Kostprijs"), uiT("Kostprijsbron")],
    note: uiT("Creditnota’s worden afgetrokken. Onbekende kostprijzen tellen niet als winst. Voor productgroepen zonder regelkostprijs wordt beschikbare geboekte leveranciersinkoop gebruikt; die staat hieronder apart."),
    rows: marginDocs.filter(d => ["invoice","creditnote"].includes(d.kind) && !["draft","void"].includes(d.status) && !gecrediteerd.has(d.id)).flatMap(d => {
      const sign = d.kind === "creditnote" ? -1 : 1;
      return normalizeDocItems(d.items).filter(it => isOwnProductLine(it, productCostOf)).map(it => {
        const cost = lineMaterialCostEur(it, productCostOf);
        const supplierCost = projectFunding?.own.supplierCostGroups.get(ownProductGroup(it));
        return {href: `/documents/${d.id}`, cells: [docLabel(d.id), `${d.kind === "creditnote" ? `${uiT("Creditnota")} · ` : ""}${it.name}`, String(sign * it.units), formatEUR(sign * lineNet(it)), cost ? formatEUR(sign * cost) : supplierCost ? uiT("Zie inkoop eigen producten") : uiT("Nog te koppelen"), cost ? uiT(it.costEur ? "Factuurregel" : "Productcatalogus") : supplierCost ? `${uiT("Geboekte inkoop voor deze productgroep")}: ${formatEUR(supplierCost)}` : uiT("Geen gekoppelde regelkostprijs")]};
      });
    }),
  };
  const uncostedSection: FinancialSection = {
    title: uiT("Omzet zonder gekoppelde kostprijs"), columns: productSection.columns,
    note: uiT("Deze verkoopbedragen blijven volledig gereserveerd voor producten. Er wordt pas brutowinst berekend zodra de inkoopkostprijs is vastgelegd en gekoppeld."),
    rows: productSection.rows.filter(row => row.cells[4] === uiT("Nog te koppelen")),
  };
  const workersById = new Map(workerRows.map(w => [w.id,w.name]));
  const laborSection: FinancialSection = {
    title: uiT("Uren — arbeid"), columns: [uiT("Bron"),uiT("Datum"),uiT("Omschrijving"),uiT("Uren"),uiT("Kostprijs per uur"),uiT("Kosten")],
    rows: approvedTimeRows.map(r => ({href:r.purchaseOrderId ? `/inkooporders/${r.purchaseOrderId}` : "#uren", cells:[workersById.get(r.workerId ?? "") ?? r.workerName ?? uiT("Uren"),r.date ?? "—",r.note ?? "—",String(Number(r.hours)),formatEUR(Number(r.hourlyCostEur)),formatEUR(Number(r.hours)*Number(r.hourlyCostEur))]})),
  };
  const purchaseById = new Map(linkedPOs.map(p => [p.id,p]));
  const sourceCosts = [
    ...materialPOs.map(p => ({label:`${p.supplier} · ${p.reference ?? ""}`,href:`/inkooporders/${p.id}`,split:splitPurchaseCost(p)})),
    ...costRows.map(c => ({label:c.description,href:c.purchaseOrderId ? `/inkooporders/${c.purchaseOrderId}` : "#kosten",split:splitLooseCost({...c,source:c.purchaseOrderId ? purchaseById.get(c.purchaseOrderId) : undefined})})),
  ];
  // Architect, landmeting en vergunning zitten in `other` (split.permits is een
  // deel daarvan) maar gaan tegen kostprijs door: apart tonen, anders klopt de
  // opslagberekening boven de lijst niet.
  const streamValue = (s: (typeof sourceCosts)[number], stream: "material" | "other" | "own" | "permits") =>
    Math.round((stream === "other" ? s.split.other - s.split.permits : s.split[stream]) * 100) / 100;
  const costsSection = (stream: "material" | "other" | "own" | "permits", title: string): FinancialSection => ({title,columns:[uiT("Bron"),uiT("Kosten")],rows:sourceCosts.filter(s=>streamValue(s,stream) !== 0).map(s=>({href:s.href,cells:[s.label,formatEUR(streamValue(s,stream))]}))});
  const materialSection = costsSection("material",uiT("Bouwmaterialen van derden"));
  const otherSection = costsSection("other",uiT("Overige projectkosten (met opslag)"));
  const permitSection = costsSection("permits",uiT("Architect, landmeting en vergunning (tegen kostprijs, geen opslag)"));
  const otherCostExPermits = Math.round((margins.otherCost - margins.permitCost) * 100) / 100;
  const ownCostSection = costsSection("own",uiT("Geboekte inkoop eigen producten"));
  const invoiceSection: FinancialSection = {title:uiT("Facturen en creditnota’s"),columns:[uiT("Bron"),uiT("Omschrijving"),uiT("Bedrag ex. btw")],rows:marginDocs.filter(d=>["invoice","creditnote"].includes(d.kind)&&!["draft","void"].includes(d.status)&&!gecrediteerd.has(d.id)).map(d=>({href:`/documents/${d.id}`,cells:[docLabel(d.id),docMeta.get(d.id)?.title ?? uiT(d.kind === "creditnote" ? "Creditnota" : "Factuur"),formatEUR(Number(d.subtotalEur)*(d.kind === "creditnote" ? -1 : 1))]}))};
  const targetSection: FinancialSection = {title:uiT("Doel en begroting"),columns:[uiT("Bron"),uiT("Bedrag")],rows:[{cells:[uiT("Aanneemprijs"),contractPrice == null ? "—" : formatEUR(contractPrice)]},...budgetRows.map(b=>({cells:[b.description,formatEUR(Number(b.amountEur))]})),{cells:[uiT("Offertes totaal"),formatEUR(estimateSubtotal)]}],note:uiT("De aanneemprijs heeft voorrang, daarna de begroting, daarna de offerte. Het doel is minimaal de al gefactureerde omzet.")};
  const profitSection: FinancialSection = {title:uiT("Brutowinst"),columns:[uiT("Onderdeel"),uiT("Verkoop / doorbelasting"),uiT("Kostprijs"),uiT("Brutowinst")],rows:[
    {cells:[uiT("Uren — arbeid"),formatEUR(margins.laborRevenue),formatEUR(margins.laborCost),formatEUR(margins.laborMargin)]},
    {cells:[uiT("Bouwmaterialen van derden"),formatEUR(margins.purchaseRevenue),formatEUR(margins.purchaseCost),formatEUR(margins.purchaseMargin)]},
    {cells:[uiT("Overige projectkosten"),formatEUR(margins.otherRevenue),formatEUR(margins.otherCost),formatEUR(margins.otherMargin)]},
    {cells:[uiT("Eigen producten met bekende kostprijs"),formatEUR(margins.productRevenue),formatEUR(margins.productCost),formatEUR(margins.productMargin)]},
    {cells:[uiT("Eigen producten zonder gekoppelde kostprijs"),formatEUR(margins.uncostedProductRevenue),uiT("Nog te koppelen"),"—"]},
    // Totaal over alle onderdelen (Nick 20-12: "eigen producten en uren arbeid moet toch bij elkaar worden opgeteld").
    // Producten zonder kostprijs tellen mee in de verkoop, niet in kostprijs/brutowinst.
    {total:true,cells:[uiT("Totaal"),formatEUR(margins.totalRevenue + margins.uncostedProductRevenue),formatEUR(margins.costToDate),formatEUR(margins.totalMargin)]},
  ]};
  const additionalProductSection: FinancialSection = {title:uiT("Leveringen en meerwerk"),columns:[uiT("Bron"),uiT("Verkoop"),uiT("Kostprijs")],rows:[{cells:[uiT("Geboekte leveringen zonder factuur"),formatEUR(leveringen.price),formatEUR(leveringen.cost)],href:"#producten"},{cells:[uiT("Meerwerk"),formatEUR(meerwerkBedrag),formatEUR(Number(meerwerkTotaal?.kost ?? 0))],href:"#meerwerk"},...(meerwerkInWerkBedrag ? [{cells:[uiT("Meerwerk dat al in het afgeboekte werk zit (telt niet extra mee)"),formatEUR(meerwerkInWerkBedrag),"—"],href:"#meerwerk"}] : [])]};
  // Opbouw van "Geboekte kostprijs": per productgroep, zodat het bedrag op de kaart
  // te herleiden is. Telt exact op tot ownProductCostRealized.
  const groepNaam: Record<string,string> = {windows:uiT("Kozijnen / ramen"),railings:uiT("Balustrades"),doors:uiT("Deuren"),bathroom:uiT("Badkamer"),lighting:uiT("Verlichting"),stone:"Magic stone",climate:uiT("Warmtepomp / klimaat"),plants:uiT("Beplanting")};
  const groepLabel = (b: { group: string; label: string | null }) => groepNaam[b.group] ?? b.label ?? uiT("Overig product");
  const kostGroepen = (projectFunding?.own.breakdown ?? []).filter(b => [b.revenue, b.lineCost, b.purchase, b.booked].some(v => Math.abs(v) >= 0.01));
  const meerwerkKost = Number(meerwerkTotaal?.kost ?? 0);
  const ownCostBuildSection: FinancialSection = {
    title: uiT("Opbouw geboekte kostprijs eigen producten"),
    columns: [uiT("Productgroep"), uiT("Verkoop"), uiT("Kostprijs op factuurregels"), uiT("Geboekte inkoop"), uiT("Telt mee")],
    note: uiT("Per productgroep telt de hoogste van de kostprijs op factuurregels en de geboekte inkoop. Inkoop zonder verkoop telt volledig mee als kosten; de verkoop staat dan nog op nul."),
    rows: [
      ...kostGroepen.map(b => ({ cells: [groepLabel(b), formatEUR(b.revenue), b.lineCost ? formatEUR(b.lineCost) : "—", b.purchase ? formatEUR(b.purchase) : "—", formatEUR(b.booked)] })),
      ...(meerwerkKost ? [{ cells: [uiT("Meerwerk"), formatEUR(meerwerkBedrag), formatEUR(meerwerkKost), "—", formatEUR(meerwerkKost)], href: "#meerwerk" }] : []),
      { cells: [uiT("Totaal geboekte kostprijs"), formatEUR(ownProductRevenue), "", "", formatEUR(ownProductCostRealized)] },
    ],
  };
  const workSections = [laborSection,materialSection,otherSection,...(margins.permitCost ? [permitSection] : [])];
  const goodsSections = [profitSection,ownCostBuildSection,productSection,ownCostSection,additionalProductSection];
  const ownCostTerms = [...kostGroepen.filter(b => b.booked !== 0).map(b => `${groepLabel(b)} ${formatEUR(b.booked)}`), ...(meerwerkKost ? [`${uiT("Meerwerk")} ${formatEUR(meerwerkKost)}`] : [])];
  const workProfit = Math.round((cover.requiredRevenue - cover.prefinanced)*100)/100;
  const financialDetails: Record<string,FinancialDetail> = {
    "uncosted-products":{title:uiT("Omzet zonder gekoppelde kostprijs"),formula:`${uiT("Verkoopbedrag waarvan de kostprijs nog niet is gekoppeld")}: ${formatEUR(margins.uncostedProductRevenue)}`,sections:[uncostedSection]},
    "total-received":{title:uiT("Totaal ontvangen"),formula:`${uiT("Som ontvangen betalingen ex. btw")}: ${formatEUR(cover.totalReceived)}`,sections:[receiptSection]},
    "own-products":{title:uiT("Ontvangen voor eigen producten"),formula:`${uiT("Som productdelen van ontvangen betalingen")}: ${formatEUR(cover.ownProductReceived)}`,sections:[receiptSection,productSection]},
    received:{title:uiT("Liquide ontvangen"),formula:`${formatEUR(cover.totalReceived)} − ${formatEUR(cover.ownProductReceived)} = ${formatEUR(cover.received)}`,sections:[receiptSection]},
    work:{title:uiT("Geboekte werkkosten"),formula:`${formatEUR(margins.laborCost)} + ${formatEUR(margins.purchaseCost)} + ${formatEUR(margins.otherCost)} = ${formatEUR(cover.prefinanced)}`,sections:workSections},
    "work-profit":{title:uiT("Brutowinst op uitgevoerd werk"),formula:`${formatEUR(margins.laborMargin)} + ${formatEUR(margins.purchaseMargin)} + ${formatEUR(margins.otherMargin)} = ${formatEUR(workProfit)}`,sections:[profitSection,...workSections]},
    "own-cost":{title:uiT("Geboekte kostprijs eigen producten"),formula:`${ownCostTerms.join(" + ") || "—"} = ${formatEUR(ownProductCostRealized)}`,sections:[ownCostBuildSection,ownCostSection,productSection]},
    "own-product-profit":{title:uiT("Brutowinst eigen producten"),formula:`${formatEUR(margins.productRevenue)} − ${formatEUR(margins.productCost)} = ${formatEUR(margins.productMargin)}`,sections:goodsSections},
    "total-gross-profit":{title:uiT("Totaal brutowinst"),formula:`${formatEUR(workProfit)} + ${formatEUR(margins.productMargin)} = ${formatEUR(margins.totalMargin)}`,sections:[profitSection,...workSections,...goodsSections.slice(1)]},
    "advance-remaining":{title:uiT("Resterende voorschotruimte"),formula:`${formatEUR(cover.totalReceived)} − ${formatEUR(cover.ownProductReceived)} − ${formatEUR(cover.prefinanced)} − ${formatEUR(workProfit)}${cover.ownProductPrefinanced ? ` − ${formatEUR(cover.ownProductPrefinanced)} ${uiT("eigen producten betaald, nog niet ontvangen")}` : ""}${cover.advanceCredit ? ` + ${formatEUR(cover.advanceCredit)} ${uiT("tegoed toegevoegd aan voorschotruimte")}` : ""} = ${formatEUR(cover.saldo)}`,sections:[receiptSection,profitSection,...workSections,...(cover.ownProductPrefinanced ? [ownCostBuildSection] : [])]},
    labor:{title:uiT("Uren — arbeid"),formula:`${formatEUR(margins.laborCost)} × ${margins.laborMarginPct}% = ${formatEUR(margins.laborMargin)}`,sections:[laborSection]},
    material:{title:uiT("Bouwmaterialen van derden"),formula:`${formatEUR(margins.purchaseCost)} × ${margins.purchaseMarginPct}% = ${formatEUR(margins.purchaseMargin)}`,sections:[materialSection]},
    other:{title:uiT("Overige projectkosten"),formula:margins.permitCost
      ? `(${formatEUR(margins.otherCost)} − ${formatEUR(margins.permitCost)} ${uiT("architect/vergunning")}) × ${margins.purchaseMarginPct}% = ${formatEUR(otherCostExPermits)} × ${margins.purchaseMarginPct}% = ${formatEUR(margins.otherMargin)}`
      : `${formatEUR(margins.otherCost)} × ${margins.purchaseMarginPct}% = ${formatEUR(margins.otherMargin)}`,sections:margins.permitCost ? [otherSection,permitSection] : [otherSection]},
    target:{title:uiT("Doel (omzet)"),formula:formatEUR(targetRevenue),sections:[targetSection]},
    invoiced:{title:uiT("Gefactureerd"),formula:`${uiT("Facturen minus creditnota’s")}: ${formatEUR(projRevenue)}`,sections:[invoiceSection]},
    costs:{title:uiT("Kosten tot nu toe"),formula:`${formatEUR(cover.prefinanced)} + ${formatEUR(ownProductCostRealized)} = ${formatEUR(realizedCost)}`,sections:[...workSections,...goodsSections]},
    result:{title:uiT("Verwacht resultaat"),formula:`${formatEUR(targetRevenue)} − ${formatEUR(realizedCost)} = ${formatEUR(resultToDate)}`,sections:[targetSection,...workSections,...goodsSections]},
    ceiling:{title:uiT("Kostenplafond"),formula:`${formatEUR(targetRevenue)} × ${(1-MIN_MARGIN_PCT/100)*100}% = ${formatEUR(maxCost)}`,sections:[targetSection]},
    headroom:{title:uiT("Ruimte tot plafond"),formula:`${formatEUR(maxCost)} − ${formatEUR(realizedCost)} = ${formatEUR(costHeadroom)}`,sections:[targetSection,...workSections,...goodsSections]},
  };

  const action = updateProject.bind(null, id);
  const remove = deleteProject.bind(null, id);

  return (
    <FinancialDetailsProvider details={financialDetails}>
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            <span
              aria-hidden
              className="inline-block size-3 shrink-0 rounded-full"
              style={{ background: project.color ?? "#9ca3af" }}
            />
            {project.name}
            {project.holdedProjectId ? (
              <span className="rounded-full bg-background px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted">
                {uiT("Holded")} </span>
            ) : null}
            <Badge
              tone={
                project.status === "active" ? "success" : project.status === "completed" ? "info" : "neutral"
              }
            >
              {project.status === "active" ? uiT("Actief") : project.status === "completed" ? uiT("Afgerond") : uiT("Gearchiveerd")}
            </Badge>
          </span>
        }
        actions={
          <div className="flex items-center gap-2">
            {project.status === "completed" ? (
              <form action={setProjectStatus.bind(null, id, "active")}>
                <SubmitButton variant="secondary" pendingLabel="…">
                  <RotateCcw className="size-4" /> {uiT("Heropenen")} </SubmitButton>
              </form>
            ) : (
              <form action={setProjectStatus.bind(null, id, "completed")}>
                <SubmitButton variant="secondary" pendingLabel={uiT("Afronden…")}>
                  <Check className="size-4" /> {uiT("Afronden")} </SubmitButton>
              </form>
            )}
            <LinkButton href="/projects" variant="ghost">
              <ArrowLeft className="size-4" /> {uiT("Overzicht")} </LinkButton>
          </div>
        }
      />

      <TabsRoot
        defaultTab="overzicht"
        ids={["overzicht", "betalingen", "resultaat", "planning", "uren", "documenten", "gegevens"]}
        className="flex flex-col"
      >
        <TabsBar
          className="order-2"
          tabs={[
            { id: "overzicht", label: uiT("Overzicht"), icon: <LayoutDashboard /> },
            { id: "betalingen", label: uiT("Voorschotten & betalingen"), icon: <Wallet /> },
            { id: "planning", label: uiT("Voortgang & begroting"), icon: <LayoutDashboard /> },
            { id: "resultaat", label: uiT("Marge & winst"), icon: <Wallet /> },
            { id: "uren", label: uiT("Uren & kosten"), icon: <Clock /> },
            { id: "documenten", label: uiT("Documenten"), icon: <FileText />, badge: linkedDocs.length },
            { id: "gegevens", label: uiT("Gegevens"), icon: <Settings /> },
          ]}
        />

        {/* ── Tab: Gegevens — projectinstellingen (bewerken) ── */}
        <TabPanel id="gegevens" className="order-3">
          <Card className="mb-5">
            <CardHeader>
              <CardTitle>{uiT("Projectgegevens")}</CardTitle>
              <span className="text-xs text-muted">{uiT("naam, klant, planning en projectinstellingen")}</span>
            </CardHeader>
            <CardContent className="p-5">
              <form action={action} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <Field label={uiT("Naam")} htmlFor="name">
                <Input id="name" name="name" required defaultValue={project.name} />
              </Field>
              <Field label={uiT("Code (optioneel)")} htmlFor="code" hint={uiT("korte projectcode, bv. VER")}>
                <Input id="code" name="code" defaultValue={project.code ?? ""} />
              </Field>
              <Field label={uiT("Status")} htmlFor="status">
                <Select id="status" name="status" defaultValue={project.status}>
                  <option value="active">{uiT("Actief")}</option>
                  <option value="completed">{uiT("Afgerond")}</option>
                  <option value="archived">{uiT("Gearchiveerd")}</option>
                </Select>
              </Field>
              <Field label={uiT("Soort project")} htmlFor="kind" hint={uiT("bouw toont uren, kosten & begroting")}>
                <Select id="kind" name="kind" defaultValue={project.kind}>
                  <option value="sales">{uiT("Verkoop (producten)")}</option>
                  <option value="construction">{uiT("Bouw / werkzaamheden")}</option>
                </Select>
              </Field>
              <Field label={uiT("Aanneemprijs (€, ex. BTW)")} htmlFor="contractPriceEur" hint={uiT("leeg = offertetotaal als doel")}>
                <Input
                  id="contractPriceEur"
                  name="contractPriceEur"
                  inputMode="decimal"
                  defaultValue={project.contractPriceEur ? String(project.contractPriceEur).replace(".", ",") : ""}
                />
                <label className="mt-1 flex items-start gap-2 text-xs text-muted">
                  <input type="checkbox" name="contractIsBudget" defaultChecked={project.contractIsBudget} />
                  <span>{uiT("Alleen begroting: afrekenen op werkelijke kosten (regie). De eindafrekening wordt dan wat er werkelijk is doorbelast, min voorschotten en facturen.")}</span>
                </label>
              </Field>
              <Field
                label={uiT("Werf / adres-alias")}
                htmlFor="siteAlias"
                hint={uiT("voor auto-herkenning van facturen (bv. Cap Negre) — komma-gescheiden")}
              >
                <Input id="siteAlias" name="siteAlias" defaultValue={project.siteAlias ?? ""} placeholder={uiT("bv. Cap Negre")} />
              </Field>
              <Field label={uiT("Begrote uren (optioneel)")} htmlFor="budgetHours">
                <Input
                  id="budgetHours"
                  name="budgetHours"
                  inputMode="decimal"
                  defaultValue={project.budgetHours ? String(project.budgetHours).replace(".", ",") : ""}
                />
              </Field>
              <Field
                label={uiT("Opslag op inkoop derden (%)")}
                htmlFor="purchaseMarginPct"
                hint={uiT("bovenop kostprijs — leeg = {v0}%", { v0: DEFAULT_PURCHASE_MARGIN_PCT })}
              >
                <Input
                  id="purchaseMarginPct"
                  name="purchaseMarginPct"
                  inputMode="decimal"
                  placeholder={String(DEFAULT_PURCHASE_MARGIN_PCT)}
                  defaultValue={project.purchaseMarginPct ? String(project.purchaseMarginPct).replace(".", ",") : ""}
                />
              </Field>
              <Field
                label={uiT("Opslag op uren (%)")}
                htmlFor="laborMarginPct"
                hint={uiT("bovenop kostprijs — leeg = {v0}%", { v0: DEFAULT_LABOR_MARGIN_PCT })}
              >
                <Input
                  id="laborMarginPct"
                  name="laborMarginPct"
                  inputMode="decimal"
                  placeholder={String(DEFAULT_LABOR_MARGIN_PCT)}
                  defaultValue={project.laborMarginPct ? String(project.laborMarginPct).replace(".", ",") : ""}
                />
              </Field>
              <Field label={uiT("Verantwoordelijke")} htmlFor="ownerId">
                <Combobox
                  name="ownerId"
                  options={ownerOptions}
                  defaultValue={project.ownerId ?? ""}
                  placeholder={uiT("— geen — / kies medewerker")}
                  clearable
                />
              </Field>
              <Field label={uiT("Klant")} htmlFor="contactId">
                <Combobox
                  name="contactId"
                  options={contactOptions}
                  defaultValue={project.contactId ?? ""}
                  placeholder={uiT("— geen — / zoek contact")}
                  clearable
                />
              </Field>
              <Field label={uiT("Pand (optioneel)")} htmlFor="propertyId">
                <Combobox
                  name="propertyId"
                  options={propertyOptions}
                  defaultValue={project.propertyId ?? ""}
                  placeholder={uiT("— geen — / zoek pand")}
                  clearable
                />
              </Field>
              {holdedProjectLijst && (
                <Field
                  label={uiT("Holded-project")}
                  htmlFor="holdedProjectId"
                  hint={uiT("facturen van dit project komen in Holded op dit project")}
                >
                  <Select id="holdedProjectId" name="holdedProjectId" defaultValue={project.holdedProjectId ?? ""}>
                    <option value="">{uiT("— niet gekoppeld —")}</option>
                    {holdedProjectLijst.map((h) => (
                      <option key={h.id} value={h.id}>{h.name}</option>
                    ))}
                  </Select>
                </Field>
              )}
              <Field label={uiT("Startdatum")} htmlFor="startDate">
                <Input id="startDate" name="startDate" type="date" defaultValue={project.startDate ?? ""} />
              </Field>
              <Field label={uiT("Einddatum (gepland)")} htmlFor="endDate">
                <Input id="endDate" name="endDate" type="date" defaultValue={project.endDate ?? ""} />
              </Field>
              <Field label={uiT("Overeenkomst")} htmlFor="contractDate" hint={uiT("datum van de aannemingsovereenkomst — komt in de voorschotbrief")}>
                <Input id="contractDate" name="contractDate" type="date" defaultValue={project.contractDate ?? ""} />
              </Field>
            </div>
            <Field label={uiT("Omschrijving")} htmlFor="description">
              <Textarea id="description" name="description" rows={3} defaultValue={project.description ?? ""} />
            </Field>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-4">
              <SubmitButton pendingLabel={uiT("Opslaan…")}>{uiT("Opslaan")}</SubmitButton>
              {!project.holdedProjectId && (
                <ConfirmSubmit
                  formAction={remove}
                  message={uiT("Dit project definitief verwijderen?")}
                  pendingLabel={uiT("Verwijderen…")}
                  className="rounded-md px-3 py-2 text-sm font-medium text-danger transition-colors hover:bg-danger/10"
                >
                  {uiT("Project verwijderen")} </ConfirmSubmit>
              )}
            </div>
              </form>
            </CardContent>
          </Card>
        </TabPanel>

        {/* Detailed project finances are kept in the margin and profit tab. */}


        {/* ── Tab: Overzicht — geldstroom, resultaat, begroting ── */}
        <TabPanel id="overzicht" className="order-3">
      <p className="mb-3 text-xs text-muted">{uiT("Klik op een financieel blok voor de berekening en onderliggende boekingen.")}</p>
      <ProjectSnapshot id={id} cover={cover} ownProducts={margins} ownProductSales={ownProductRevenue} progress={progress} status={project.status} requestedOpen={openAdvanceRequests.reduce((sum,r)=>sum+r.open,0)} outstandingInvoices={openOutstanding} startDate={project.startDate} endDate={project.endDate}/>
      <div className="mt-5">{eigenKostenCard}</div>

      {/* ─────────────── Resultaat (P&L) ─────────────── */}
      </TabPanel><TabPanel id="resultaat" className="order-3"><div className="order-1 mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <FinancialInspect detail="target" label={financialDetails["target"].title}><StatTile
            label={contractPrice != null ? uiT("Aanneemprijs") : targetIsImplicit ? uiT("Doel") : uiT("Offerte (doel)")}
            value={formatEUR(targetRevenue)}
            hint={uiT("ex. BTW")}
            tone="info"
          /></FinancialInspect>
          <FinancialInspect detail="invoiced" label={financialDetails["invoiced"].title}><StatTile label={uiT("Gefactureerd")} value={formatEUR(projRevenue)} hint={uiT("nog {v0} te doen", { v0: formatEUR(toInvoice) })} tone="neutral" /></FinancialInspect>
          <FinancialInspect detail="total-received" label={financialDetails["total-received"].title}><StatTile
            label={uiT("Ontvangen")}
            value={formatEUR(receivedTotalEx)}
            hint={uiT("{v0} {v1} · {v2} ontvangen{v3}", { v0: paymentRows.length, v1: paymentRows.length === 1 ? "betaling" : "betalingen", v2: formatEUR(receivedTotal), v3: receivedTotal - receivedTotalEx > 0.01 ? `, waarvan ${formatEUR(receivedTotal - receivedTotalEx)} btw` : " · geen btw" })}
            tone={receivedTotalEx > 0 ? "success" : "neutral"}
          /></FinancialInspect>
          <FinancialInspect detail="costs" label={financialDetails["costs"].title}><StatTile label={uiT("Kosten")} value={formatEUR(realizedCost)} hint={uiT("uren + inkoop derden + kostprijs eigen voorraad")} tone="neutral" /></FinancialInspect>
          {/* "Resultaat" las alsof het verdiend was, terwijl het een vooruitblik
              is: doel − kosten, dus alleen waar als de volle aanneemprijs ook
              echt gefactureerd wordt. Bij Silvestre is daarvan pas € 49.736,80
              gefactureerd, dus dat verschil moet je kunnen zien. */}
          <FinancialInspect detail="result" label={financialDetails["result"].title}><StatTile
            label={uiT("Verwacht resultaat")}
            value={`${formatEUR(resultToDate)}${resultMarginPct != null ? ` · ${resultMarginPct}%` : ""}`}
            hint={uiT("als de volle aanneemprijs gefactureerd wordt")}
            tone={resultTone}
          /></FinancialInspect>
        </div><Card id="resultaat" className="mb-5 scroll-mt-24">
        <CardHeader>
          <CardTitle>{uiT("Resultaat — zitten we goed?")}</CardTitle>
          <span className="text-xs text-muted">
            {uiT("norm: minimaal")} {MIN_MARGIN_LABEL}{uiT("% marge van de verkoopprijs (= kostprijs ÷")} {(1 - MIN_MARGIN_PCT / 100).toFixed(2).replace(".", ",")}{uiT(") · alle bedragen ex. BTW")} </span>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <FinancialInspect detail="target" label={financialDetails["target"].title}><div className="rounded-lg border bg-background p-3">
              <p className="text-xs text-muted">{uiT("Doel (omzet)")}</p>
              <p className="text-lg font-semibold tabular-nums">{formatEUR(targetRevenue)}</p>
            </div></FinancialInspect>
            <FinancialInspect detail="ceiling" label={financialDetails["ceiling"].title}><div className="rounded-lg border bg-background p-3">
              <p className="text-xs text-muted">{uiT("Max. kosten (")}{MIN_MARGIN_LABEL}{uiT("% marge)")}</p>
              <p className="text-lg font-semibold tabular-nums">{formatEUR(maxCost)}</p>
              <p className="text-xs text-muted">{uiT("kostenplafond")}</p>
            </div></FinancialInspect>
            <FinancialInspect detail="costs" label={financialDetails["costs"].title}><div className="rounded-lg border bg-background p-3">
              <p className="text-xs text-muted">{uiT("Kosten tot nu toe")}</p>
              <p className="text-lg font-semibold tabular-nums">
                {formatEUR(realizedCost)}
                {budgetCostTotal > 0 && (
                  <span className={`ml-2 text-xs font-normal ${realizedCost > budgetCostTotal ? "text-danger" : "text-success"}`}>
                    {realizedCost > budgetCostTotal ? uiT("▲ boven") : uiT("▼ onder")} {uiT("begroting")} </span>
                )}
              </p>
              {/* Anders dan de kas-/voorschotkant telt hier de voorraad WEL mee. */}
              <p className="text-xs text-muted">{uiT("incl. kostprijs producten uit eigen voorraad")}</p>
            </div></FinancialInspect>
            <FinancialInspect detail="headroom" label={financialDetails["headroom"].title}><div className="rounded-lg border bg-background p-3">
              <p className="text-xs text-muted">{uiT("Ruimte tot plafond")}</p>
              <p className={`text-lg font-semibold tabular-nums ${costHeadroom < 0 ? "text-danger" : "text-success"}`}>
                {costHeadroom < 0 ? `− ${formatEUR(Math.abs(costHeadroom))}` : formatEUR(costHeadroom)}
              </p>
              <p className="text-xs text-muted">{costHeadroom < 0 ? uiT("boven plafond") : uiT("kosten mogen er nog bij")}</p>
            </div></FinancialInspect>
          </div>
          <div className={`rounded-lg p-3 text-sm ${resultTone === "danger" ? "bg-danger/10 text-danger" : resultTone === "warning" ? "bg-warning/10 text-warning" : resultTone === "neutral" ? "bg-background text-muted" : "bg-success/10 text-success"}`}>
            <span className="font-semibold">
              {resultTone === "danger"
                ? uiT("⚠ Let op — verlies")
                : resultTone === "warning"
                  ? uiT("⚠ Onder de norm — minder dan {v0}% marge", { v0: MIN_MARGIN_LABEL })
                  : resultTone === "neutral"
                    ? uiT("Nog geen doel ingesteld")
                    : uiT("✓ Op koers — {v0}%+ marge", { v0: MIN_MARGIN_LABEL })}
            </span>{" "}
            {uiT("Resultaat tot nu toe")} {formatEUR(resultToDate)}
            {resultMarginPct != null ? uiT(" ({v0}% marge)", { v0: pct1(resultMarginPct) }) : ""} ·{" "}
            {uiT("kosten zijn")} {costRatio != null ? `${Math.round(costRatio * 100)}%` : "—"} {uiT("van het doel")} {costHeadroom < 0 ? uiT(" · {v0} boven het {v1}%-plafond", { v0: formatEUR(Math.abs(costHeadroom)), v1: MIN_MARGIN_PCT }) : uiT(" · nog {v0} ruimte tot het plafond", { v0: formatEUR(costHeadroom) })}.
          </div>

          {/* Drie stromen apart: uren (norm), eigen producten (gemeten), inkoop (kost). */}
          <div data-margin-streams className="grid gap-3 lg:grid-cols-2 xl:grid-cols-4">
            <FinancialInspect detail="labor" label={financialDetails["labor"].title}><div className="rounded-lg border bg-background p-3">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <p className="text-sm font-semibold">{uiT("Uren — arbeid")}</p>
                <span className="text-xs text-muted">{uiT("opslag")} {margins.laborMarginPct}%</span>
              </div>
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-muted">{uiT("Kostprijs")}</dt>
                  <dd className="tabular-nums">{formatEUR(margins.laborCost)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted">{uiT("Door te belasten")}</dt>
                  <dd className="tabular-nums">{formatEUR(margins.laborRevenue)}</dd>
                </div>
                <div className="flex justify-between gap-2 border-t pt-1 font-semibold">
                  <dt>{uiT("Marge op uren")}</dt>
                  <dd className="tabular-nums text-success">
                    {formatEUR(margins.laborMargin)}
                    <span className="ml-1 text-xs font-normal text-muted">{margins.laborMarginPct}%</span>
                  </dd>
                </div>
              </dl>
              <p className="mt-2 text-xs text-muted">
                {laborHours.toLocaleString(uiDateLocale)} {uiT("uur gewerkt")} {arbeidPoCost > 0
                  ? uiT(" · inclusief {v0} aan arbeidsfacturen van derden", { v0: formatEUR(arbeidPoCost) })
                  : ""}
              </p>
            </div></FinancialInspect>

            <FinancialInspect detail="own-product-profit" label={financialDetails["own-product-profit"].title}><div className="rounded-lg border bg-background p-3">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <p className="text-sm font-semibold">{uiT("Eigen producten")}</p>
                {margins.productMarginPct != null && (
                  <span className={`text-xs ${margins.productMarginPct < MIN_MARGIN_PCT ? "text-warning" : "text-muted"}`}>
                    {margins.productMarginPct.toFixed(1).replace(".", ",")}%
                  </span>
                )}
              </div>
              {ownProductRevenue !== 0 || ownProductCostRealized !== 0 ? (
                <>
                  <dl className="space-y-1 text-sm">
                    {/* Kostprijs bovenaan, net als bij Uren en Inkoop derden:
                        overal eerst wat het ons kost, daaronder wat het opbrengt. */}
                    <FinancialInspect detail="own-cost" label={uiT("Geboekte kostprijs eigen producten")} className="z-10"><div className="flex justify-between gap-2">
                      <dt className="text-muted">{uiT("Geboekte kostprijs")}</dt>
                      <dd data-margin-value="own-cost" data-amount={ownProductCostRealized} className="tabular-nums underline decoration-dotted underline-offset-2">{formatEUR(ownProductCostRealized)}</dd>
                    </div></FinancialInspect>
                    <div className="flex justify-between gap-2">
                      <dt className="text-muted">{uiT("Verkoop eigen producten")}</dt>
                      <dd data-margin-value="own-revenue" data-amount={ownProductRevenue} className="tabular-nums">{formatEUR(ownProductRevenue)}</dd>
                    </div>
                    <div className="flex justify-between gap-2 border-t pt-1 font-semibold">
                      <dt>{uiT("Brutowinst bij bekende kostprijzen")}</dt>
                      <dd data-margin-value="own-margin" data-amount={margins.productMargin} className={`tabular-nums ${margins.productMargin < 0 ? "text-danger" : "text-success"}`}>
                        {margins.productRevenue !== 0 ? formatEUR(margins.productMargin) : "—"}
                      </dd>
                    </div>
                  </dl>
                  <div className="mt-2 text-xs text-muted">
                    {uiT("Kostprijs uit factuurregels of geboekte inkoop van eigen producten.")} {margins.uncostedProductRevenue > 0 && <span className="relative z-10 block"><ActionDialog title={uiT("Omzet zonder gekoppelde kostprijs")} trigger={uiT(" {amount} omzet heeft nog geen gekoppelde kostprijs; hiervoor is geen brutowinst berekend.", { amount: formatEUR(margins.uncostedProductRevenue) })} className="min-h-0 border-0 bg-transparent p-0 text-left text-xs text-warning underline underline-offset-2" wide><FinancialTable section={uncostedSection}/></ActionDialog></span>}
                  </div>
                </>
              ) : (
                <p className="text-sm text-muted">
                  {uiT("Nog niets van onszelf gefactureerd op dit project.")} {margins.uncostedProductRevenue > 0
                    ? uiT(" {v0} gefactureerd zonder kostprijs — vul die op de regels in om de marge te zien.", { v0: formatEUR(margins.uncostedProductRevenue) })
                    : ""}
                </p>
              )}
            </div></FinancialInspect>

            <FinancialInspect detail="material" label={financialDetails["material"].title}><div className="rounded-lg border bg-background p-3">
              <div className="mb-2 flex items-baseline justify-between gap-2">
                <p className="text-sm font-semibold">{uiT("Bouwmaterialen van derden")}</p>
                <span className="text-xs text-muted">{uiT("opslag")} {margins.purchaseMarginPct}%</span>
              </div>
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-muted">{uiT("Kostprijs")}</dt>
                  <dd data-margin-value="material-cost" data-amount={margins.purchaseCost} className="tabular-nums">{formatEUR(margins.purchaseCost)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt className="text-muted">{uiT("Door te belasten")}</dt>
                  <dd className="tabular-nums">{formatEUR(margins.purchaseRevenue)}</dd>
                </div>
                <div className="flex justify-between gap-2 border-t pt-1 font-semibold">
                  <dt>{uiT("Brutowinst bouwmaterialen")}</dt>
                  <dd className="tabular-nums text-success">
                    {formatEUR(margins.purchaseMargin)}
                    <span className="ml-1 text-xs font-normal text-muted">{margins.purchaseMarginPct}%</span>
                  </dd>
                </div>
              </dl>
              <p className="mt-2 text-xs text-muted">
                {uiT("inkooporders")} {formatEUR(costStreams.materialPo)} {uiT("+ losse kosten")} {formatEUR(costStreams.materialLoose)}
                {/* Dezelfde euro's mogen niet twee keer meetellen: een factuur van
                    een bouwer zit als uren in de kaart hiernaast. Dat hier benoemen
                    scheelt het vermoeden dat het dubbel staat. */}
                {arbeidPoCost > 0
                  ? uiT(" · {v0} aan arbeidsfacturen telt bij Uren — arbeid, niet hier", { v0: formatEUR(arbeidPoCost) })
                  : ""}
              </p>
            </div></FinancialInspect>
            <FinancialInspect detail="other" label={financialDetails["other"].title}><div className="rounded-lg border bg-background p-3">
              <p className="mb-2 text-sm font-semibold">{uiT("Overige projectkosten")}</p>
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between gap-2"><dt>{uiT("Kostprijs")}</dt><dd data-margin-value="other-cost" data-amount={margins.otherCost} className="tabular-nums">{formatEUR(margins.otherCost)}</dd></div>
                {margins.permitCost ? <div className="flex justify-between gap-2 text-muted"><dt>{uiT("waarvan architect/vergunning (geen opslag)")}</dt><dd className="tabular-nums">{formatEUR(margins.permitCost)}</dd></div> : null}
                <div className="flex justify-between gap-2"><dt>{uiT("Door te belasten")}</dt><dd className="tabular-nums">{formatEUR(margins.otherRevenue)}</dd></div>
                <div className="flex justify-between gap-2 border-t pt-1 font-semibold"><dt>{uiT("Berekende brutowinst")}</dt><dd data-margin-value="other-margin" data-amount={margins.otherMargin} className="tabular-nums">{formatEUR(margins.otherMargin)}</dd></div>
              </dl>
              <p className="mt-2 text-xs text-muted">{uiT("Onderaannemers, huur en vervoer met de ingestelde opslag. Architect, landmeting en vergunning tegen kostprijs.")}</p>
            </div></FinancialInspect>
          </div>
          {/* Eén uitlegregel voor alle drie — beter dan drie keer jargon in de kaarten. */}
          <p className="text-xs text-muted">
            {uiT("Eigen producten zijn ons eigen assortiment, waaronder kozijnen, balustrades, deuren, badkamerproducten en verlichting. Lokaal gekochte bouwmaterialen blijven bij Inkoop derden. Brutowinst is verkoop minus bekende kostprijs; algemene bedrijfskosten zijn nog niet afgetrokken.")} </p>

          <div className="rounded-lg border border-accent/30 bg-accent/5 p-3 text-sm" data-margin-funding>
            <dl className="space-y-2">
              <FinancialInspect detail="total-gross-profit" label={financialDetails["total-gross-profit"].title}><div className="flex justify-between gap-2 border-b pb-3 font-semibold">
                <dt>{uiT("Totaal brutowinst")}</dt>
                <dd data-margin-value="total-gross-profit" data-amount={margins.totalMargin} className="tabular-nums">{formatEUR(margins.totalMargin)}</dd>
              </div></FinancialInspect>
              <FinancialInspect detail="total-received" label={financialDetails["total-received"].title}><div className="flex justify-between gap-2"><dt className="text-muted">{uiT("Totaal ontvangen")}</dt><dd className="tabular-nums">{formatEUR(cover.totalReceived)}</dd></div></FinancialInspect>
              <FinancialInspect detail="own-products" label={financialDetails["own-products"].title}><div className="flex justify-between gap-2"><dt className="text-muted">{uiT("Ontvangen voor eigen producten")}</dt><dd className="tabular-nums">− {formatEUR(cover.ownProductReceived)}</dd></div></FinancialInspect>
              <FinancialInspect detail="work" label={financialDetails["work"].title}><div className="flex justify-between gap-2"><dt className="text-muted">{uiT("Geboekte werkkosten")}</dt><dd className="tabular-nums">− {formatEUR(cover.prefinanced)}</dd></div></FinancialInspect>
              <FinancialInspect detail="work-profit" label={financialDetails["work-profit"].title}><div className="flex justify-between gap-2"><dt className="text-muted">{uiT("Brutowinst op uitgevoerd werk")}</dt><dd className="tabular-nums">− {formatEUR(Math.round((cover.requiredRevenue - cover.prefinanced) * 100) / 100)}</dd></div></FinancialInspect>
              {cover.advanceCredit > 0 && <div className="flex justify-between gap-2"><dt className="text-muted">{uiT(cover.advanceCreditDescription ?? "Tegoed toegevoegd aan voorschotruimte")}</dt><dd className="tabular-nums">+ {formatEUR(cover.advanceCredit)}</dd></div>}
              <FinancialInspect detail="advance-remaining" label={financialDetails["advance-remaining"].title}><div className="flex justify-between gap-2 border-t pt-2 font-semibold">
                <dt>{uiT("Resterende voorschotruimte")}</dt>
                <dd data-margin-value="advance-remaining" data-amount={cover.saldo} className={`tabular-nums ${cover.saldo < 0 ? "text-danger" : "text-success"}`}>{formatEUR(cover.saldo)}</dd>
              </div></FinancialInspect>
            </dl>
            <p className="mt-3 text-xs text-muted">{uiT("Deze voorschotruimte is dezelfde als bij Overzicht. Eigen productontvangsten blijven apart; brutowinst eigen producten telt niet mee als werkgeld.")}</p>
              {targetRevenue > 0 && margins.totalRevenue > targetRevenue && project.contractIsBudget && (
                <p className="mt-2 text-xs text-warning">
                  {uiT("Werkelijk doorbelast (")}{formatEUR(margins.totalRevenue)}{uiT(") ligt")} {formatEUR(margins.totalRevenue - targetRevenue)} {uiT("boven de begroting van")} {formatEUR(targetRevenue)}{uiT(". Er wordt afgerekend op werkelijke kosten.")} </p>
              )}
              {targetRevenue > 0 && margins.totalRevenue > targetRevenue && !project.contractIsBudget && (
                <p className="mt-2 text-xs text-warning">
                  {uiT("⚠ Wat het werk moet opbrengen (")}{formatEUR(margins.totalRevenue)}{uiT(") ligt")} {formatEUR(margins.totalRevenue - targetRevenue)} {uiT("boven de aanneemprijs van")} {formatEUR(targetRevenue)} {uiT("— leg het verschil vast als meerwerk.")} </p>
              )}
              {voorschottenOnverrekendEx > 0 && (
                <p className="mt-2 text-xs text-muted">{uiT("Los ontvangen voorschotten voor verrekening op de eindafrekening:")} <strong>{formatEUR(voorschottenOnverrekendEx)}</strong>. {uiT("Deze voorschotten zijn zonder btw ontvangen. De btw over het werk volgt bij de eindafrekening.")}</p>
              )}
              <form action={createFinalSettlement.bind(null, id)} className="mt-3 space-y-2">
                <label className="flex items-start gap-2 text-xs">
                  <input type="checkbox" name="bundel" className="mt-0.5" />
                  <span>
                    {uiT("Voorschotten op één regel samenvatten")} <span className="block text-muted">
                      {uiT("dan staat er \"Reeds ontvangen voorschotten\" in plaats van elke betaling apart — de bedragen blijven volledig op de factuur staan")} </span>
                  </span>
                </label>
                <SubmitButton size="sm" variant="secondary" pendingLabel={uiT("Opstellen…")}>
                  {uiT("Eindafrekening opstellen")} </SubmitButton>
              </form>
          </div>
        </CardContent>
      </Card></TabPanel><TabPanel id="planning" className="order-3">

      {/* ─────────────── Voortgang per bouwfase ─────────────── */}
      {(() => {
        // Fases uit projectPhases; oudere projecten met alleen budgetregels
        // krijgen de fases daaruit (voortgang 0 — eerste klik maakt de fase aan).
        const bekend = new Set(phaseRows.map((f) => f.name));
        const uitBudget = [...new Set(budgetRows.map((b) => (b.phase ?? "").trim()).filter(Boolean))]
          .filter((naam) => !bekend.has(naam))
          .map((naam) => ({ id: null as string | null, name: naam, progressPct: 0 }));
        const fases = [
          ...phaseRows.map((f) => ({ id: f.id as string | null, name: f.name, progressPct: f.progressPct })),
          ...uitBudget,
        ];
        if (fases.length === 0) return null;
        const gewichtVan = (naam: string) =>
          budgetRows.filter((b) => (b.phase ?? "").trim() === naam).reduce((s, b) => s + Number(b.amountEur ?? 0), 0);
        const gewichten = fases.map((f) => gewichtVan(f.name));
        const totGewicht = gewichten.reduce((s, g) => s + g, 0);
        const totaalPct = Math.round(
          totGewicht > 0
            ? fases.reduce((s, f, i) => s + f.progressPct * gewichten[i], 0) / totGewicht
            : fases.reduce((s, f) => s + f.progressPct, 0) / fases.length,
        );
        const gereed = fases.filter((f) => f.progressPct >= 100).length;
        return (
          <Card className="mb-5">
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <CardTitle>{uiT("Voortgang")}</CardTitle>
                  <span className="text-xs text-muted">
                    {totaalPct}{uiT("% van het werk gereed")}{totGewicht > 0 ? uiT(" (gewogen naar begrote waarde)") : ""} · {gereed} {uiT("van")}{" "}
                    {fases.length} {uiT("fases afgerond")} </span>
                </div>
                <LinkButton href={`/projects/${id}/voortgang/pdf`} target="_blank" variant="secondary">
                  <Printer className="size-4" /> {uiT("Voortgang-PDF voor de klant")} </LinkButton>
              </div>
              {/* Totaalbalk */}
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-background">
                <div className="h-2 rounded-full bg-success transition-all" style={{ width: `${totaalPct}%` }} />
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {fases.map((f, i) => (
                <form
                  key={f.name}
                  action={setPhaseProgress.bind(null, id, f.name, f.progressPct)}
                  className="grid items-center gap-2 sm:grid-cols-[1.4fr_2fr_auto]"
                >
                  <span className={`text-sm ${f.progressPct >= 100 ? "text-muted line-through decoration-success/60" : "font-medium"}`}>
                    {f.progressPct >= 100 && <Check className="mr-1 inline size-3.5 text-success" />}
                    {f.name}
                    {gewichten[i] > 0 && (
                      <span className="ml-2 text-xs font-normal tabular-nums text-muted">
                        {formatEUR(gewichten[i])}
                      </span>
                    )}
                  </span>
                  <div className="flex items-center gap-2">
                    <div className="h-2 flex-1 overflow-hidden rounded-full bg-background">
                      <div className="h-2 rounded-full bg-success transition-all" style={{ width: `${f.progressPct}%` }} />
                    </div>
                    <span className="w-10 text-right text-xs tabular-nums text-muted">{f.progressPct}%</span>
                  </div>
                  <div className="flex items-center gap-1">
                    {[0, 25, 50, 75].map((p) => (
                      <button
                        key={p}
                        formAction={setPhaseProgress.bind(null, id, f.name, p)}
                        className={`rounded border px-1.5 py-0.5 text-[11px] tabular-nums hover:bg-background ${f.progressPct === p ? "border-success font-semibold" : "text-muted"}`}
                        title={uiT("Zet op {v0}%", { v0: p })}
                      >
                        {p}
                      </button>
                    ))}
                    <button
                      formAction={setPhaseProgress.bind(null, id, f.name, 100)}
                      className={`rounded border px-1.5 py-0.5 text-[11px] hover:bg-background ${f.progressPct >= 100 ? "border-success font-semibold text-success" : "text-muted"}`}
                      title={uiT("Fase afvinken (100%)")}
                    >
                      {uiT("✓ klaar")} </button>
                  </div>
                </form>
              ))}
            </CardContent>
          </Card>
        );
      })()}

      {/* ─────────────── Begroting (eigen scherm) ─────────────── */}
      <Card className="mb-5">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>{uiT("Begroting")}</CardTitle>
              <span className="text-xs text-muted">
                {hasBudgetContent ? `${phaseRows.length} ${phaseRows.length === 1 ? uiT("fase") : uiT("fases")}${budgetLineCount > 0 ? ` · ${budgetLineCount} ${budgetLineCount === 1 ? uiT("onderdeel") : uiT("onderdelen")}` : ""}${budgetTargetTotal > 0 ? uiT(" · totaal {v0}{v1}", { v0: formatEUR(budgetTargetTotal), v1: begrootMargePct != null ? uiT(" · marge {v0}%", { v0: begrootMargePct }) : "" }) : uiT(" · uitleg/bestek")}` : uiT("nog geen begroting — bouw 'm per fase op een eigen scherm")}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <LinkButton href={`/projects/${id}/begroting`} variant={hasBudgetContent ? "secondary" : "primary"}>
                {hasBudgetContent ? uiT("Begroting openen") : uiT("+ Begroting maken")}
              </LinkButton>
              {hasBudgetContent && (
                <>
                  <LinkButton href={`/projects/${id}/begroting/pdf`} target="_blank" variant="secondary">
                    <Printer className="size-4" /> {uiT("Printen")} </LinkButton>
                  <form action={sendBudgetToClient.bind(null, id)}>
                    <SubmitButton variant="secondary" pendingLabel={uiT("Versturen…")}>
                      <Send className="size-4" /> {uiT("Versturen naar klant")} </SubmitButton>
                  </form>
                </>
              )}
            </div>
          </div>
        </CardHeader>
      </Card>

        </TabPanel>

        {/* ── Tab: Betalingen — aanbetalingen + ontvangen ── */}
        <TabPanel id="betalingen" className="order-3"><TabsRoot defaultTab="request" ids={["request","receipts","history"]} param="betaling"><TabsBar tabs={[{id:"request",label:uiT("Voorschot opvragen")},{id:"receipts",label:uiT("Ontvangen geld")},{id:"history",label:uiT("Voorschotdocumenten")}]}/><div className="mb-5"><ActionDialog title={uiT("Berekening voorschotruimte")} wide><Card id="geldstroom" className="mb-5 scroll-mt-24">
        <CardHeader>
          <CardTitle>{uiT("Kosten, klantbetalingen en voorschotruimte")}</CardTitle>
          <span className="text-xs text-muted">
            {uiT("Ontvangen − geboekt werk tegen klantprijs = resterende voorschotruimte.")} </span>
        </CardHeader>
        <CardContent>
          <ProjectFundingSummary cover={cover} ownProducts={margins} details="inline"/>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            {/* Own-product cost remains separate from the client-price calculation. */}
            <FinancialInspect detail="own-cost" label={uiT("Geboekte kostprijs eigen producten")}><div className="rounded-lg border bg-background p-3">
              <p className="text-xs text-muted">{uiT("Eigen voorraad (kostprijs)")}</p>
              <p className="text-lg font-semibold tabular-nums">{formatEUR(ownProductCostRealized)}</p>
              <p className="text-xs text-muted">{uiT("verkoopprijs telt mee in de doorbelasting; kostprijs is voor de resultaatberekening")}</p>
            </div></FinancialInspect>
            <div className="rounded-lg border bg-background p-3">
              <p className="text-xs text-muted">{uiT("Nog te factureren")}</p>
              <p className={`text-lg font-semibold tabular-nums ${toInvoice > 0 ? "text-warning" : ""}`}>{formatEUR(toInvoice)}</p>
              <p className="text-xs text-muted">
                {contractPrice != null ? uiT("aanneemprijs") : uiT("doel")} {formatEUR(targetRevenue)} {uiT("− gefactureerd")} {formatEUR(projRevenue)}
                {notInvoicedAdvancesEx > 0 ? uiT(" − voorschotten {v0}", { v0: formatEUR(notInvoicedAdvancesEx) }) : ""}
              </p>
            </div>
          </div>
          {cover.status !== "gedekt" && <Link href="#voorschot-opvragen" className="mt-4 inline-block text-sm text-accent underline underline-offset-2">{uiT("nieuw voorschot vragen →")}</Link>}
        </CardContent>
      </Card></ActionDialog></div>
      <TabPanel id="history">
        <p className="mb-4 max-w-3xl text-sm text-muted">{uiT("Alle ontvangen voorschotten en voorschotdocumenten bij elkaar. Bij gemengde facturen staat hier alleen het voorschot voor werk; productgeld staat apart. Alle bedragen ex. btw.")}</p>
        <Card id="aanbetalingen" data-advance-ledger className="mb-5 scroll-mt-24">
          <CardHeader><CardTitle>{uiT("Alle voorschotten")}</CardTitle></CardHeader>
          <CardContent>
            <div className="mb-4 grid gap-3 sm:grid-cols-3">
              <StatTile label={uiT("Ontvangen voorschotten")} value={formatEUR(advanceLedger.received)} />
              <StatTile label={uiT("Verrekend op facturen")} value={formatEUR(advanceLedger.settled)} />
              <StatTile label={uiT("Nog te verrekenen")} value={formatEUR(advanceLedger.open)} />
            </div>
            <p className="mb-4 text-xs text-muted">{uiT("Nog te verrekenen is geen resterend werkgeld. De resterende voorschotruimte houdt ook rekening met geboekte kosten en brutowinst.")}</p>
            <Table><THead><tr><Th>{uiT("Datum")}</Th><Th>{uiT("Voorschot / bron")}</Th><Th>{uiT("Aangevraagd / gefactureerd")}</Th><Th>{uiT("Ontvangen")}</Th><Th>{uiT("Verrekend")}</Th><Th>{uiT("Nog te verrekenen")}</Th></tr></THead><TBody>
              {advanceLedger.rows.map(a => <Tr key={a.id}>
                <Td>{a.date ? new Date(a.date).toLocaleDateString(uiDateLocale) : "—"}</Td>
                <Td>{a.documentId ? <Link className="font-medium hover:underline" href={`/documents/${a.documentId}`}>{a.label}</Link> : <span className="font-medium">{a.label}</span>}
                  <span className="block text-xs text-muted">{uiT(a.kind === "payment" ? "Los ontvangen voorschot" : a.kind === "proforma" ? "proforma" : a.kind === "fondos" ? "provisión de fondos" : "Voorschot op factuur")}{a.status === "draft" ? ` · ${uiT("Concept")}` : ""}</span>
                  {a.replacedBy && <span className="block text-xs text-muted">{uiT("Omgezet naar factuur")}: <Link href={`/documents/${a.replacedBy.id}`} className="text-accent underline">{a.replacedBy.label}</Link>. {uiT("Geen extra ontvangst.")}</span>}
                  <ActionDialog title={a.label} trigger={uiT("Betalingen bekijken")} className="mt-1 min-h-0 border-0 bg-transparent p-0 text-xs text-accent" wide>
                    <p className="mb-3 text-sm">{uiT("Bij een gemengde factuur telt alleen het voorschotdeel mee in deze lijst.")}</p>
                    {a.payments.length === 0 ? <p>{uiT("Nog geen betaling geregistreerd")}</p> : a.payments.map(p => <p className="mb-2 text-sm" key={p.id}>{p.date ?? "—"} · {p.description ?? a.label} · {formatEUR(exBtwVanOntvangst(p))} {uiT("ex. BTW")}</p>)}
                  </ActionDialog>
                </Td>
                <Td className="tabular-nums">{a.kind === "payment" ? "—" : formatEUR(a.amount)}</Td>
                <Td className="tabular-nums">{formatEUR(a.received)}</Td><Td className="tabular-nums">{formatEUR(a.settled)}</Td><Td className="tabular-nums">{formatEUR(a.open)}</Td>
              </Tr>)}
              {advanceLedger.rows.length === 0 && <Tr><Td colSpan={6}>{uiT("Nog geen voorschotten")}</Td></Tr>}
            </TBody></Table>
            {openAdvanceRequests.length > 0 && <div className="mt-5 border-t pt-4"><p className="mb-2 font-medium">{uiT("Openstaande voorschotverzoeken")}</p>{openAdvanceRequests.map(r => <p key={r.id} className="text-sm">{r.label}</p>)}<p className="mt-2 text-xs text-muted">{uiT("Openstaande verzoeken tellen pas mee bij ontvangen geld zodra de betaling is geboekt.")}</p></div>}
          </CardContent>
        </Card>
      </TabPanel>
      <TabPanel id="request"><AdvanceRequestCard
        projectId={id}
        projectName={project.name}
        siteAlias={project.siteAlias}
        contactId={project.contactId}
        contractDate={project.contractDate}
        cover={cover}
        laborCost={laborCost}
        purchaseCost={materialCost}
        ownProductCost={ownProductCostRealized}
        aanneemsom={targetRevenue}
        doorTeBelasten={margins.totalRevenue}
        params={voorschotParams}
      /></TabPanel>

      {/* ─────────────── Ontvangen betalingen (van klant) ─────────────── */}
      <TabPanel id="receipts"><Card id="ontvangen" className="mb-5 scroll-mt-24">
        <CardHeader>
          <CardTitle>{uiT("Ontvangen geld")}</CardTitle>
          <span className="text-xs text-muted">
            {formatEUR(receivedTotal)} {uiT("incl. btw")} · {formatEUR(receivedTotalEx)} {uiT("ex. btw")} </span>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="max-w-3xl text-sm text-muted">{uiT("Wat de klant werkelijk heeft betaald. Betalingen van betaalde facturen komen automatisch mee; boek die hier niet nogmaals.")}</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <StatTile label={uiT("Totaal ontvangen")} value={formatEUR(cover.totalReceived)} hint={uiT("ex. btw")} />
            <StatTile label={uiT("Ontvangen voor eigen producten")} value={formatEUR(cover.ownProductReceived)} hint={uiT("Apart gehouden voor eigen producten")} />
            <StatTile label={uiT("Liquide ontvangen")} value={formatEUR(cover.received)} hint={uiT("Voor uren en inkopen bij derden")} />
          </div>
          <p className="text-xs text-muted">{uiT("Gemengde facturen en deelbetalingen worden naar verhouding verdeeld. Eigen producten tellen ook mee zonder bekende kostprijs.")}</p>
          {paymentRows.length > 0 && (
            <Table>
              <THead>
                <tr>
                  <Th>{uiT("Datum")}</Th>
                  <Th>{uiT("Omschrijving")}</Th>
                  <Th>{uiT("Wijze")}</Th>
                  <Th className="text-right">{uiT("Bedrag")}</Th>
                  <Th className="text-right">{uiT("waarvan ex. btw")}</Th>
                  <Th className="text-right">{uiT("Eigen producten")}</Th>
                  <Th className="text-right">{uiT("Liquide ontvangen")}</Th>
                  <Th />
                </tr>
              </THead>
              <TBody>
                {paymentRows.map((p) => (
                  <Tr key={p.id}>
                    <Td className="whitespace-nowrap">
                      {p.date ? new Date(p.date).toLocaleDateString(uiDateLocale, { day: "numeric", month: "short", year: "numeric" }) : "—"}
                    </Td>
                    <Td>
                      {p.documentId ? (
                        <Link href={`/documents/${p.documentId}`} className="hover:underline">
                          {p.description ?? p.docNumber ?? "—"}
                        </Link>
                      ) : (
                        (p.description ?? "—")
                      )}
                      {p.note ? <span className="block text-xs text-muted">{p.note}</span> : null}
                    </Td>
                    <Td>
                      <Badge tone={p.method === "cash" ? "warning" : p.method === "advance" ? "info" : "neutral"}>
                        {RECEIVED_METHOD_LABEL[p.method] ?? p.method}
                      </Badge>
                    </Td>
                    <Td className="text-right tabular-nums font-medium">{formatEUR(p.amountEur)}</Td>
                    <Td className="text-right tabular-nums text-muted">
                      {formatEUR(exBtwVanOntvangst(p))}
                      {p.vatAmountEur != null ? (
                        <span className="block text-xs">{formatEUR(Number(p.vatAmountEur))} {uiT("btw")}</span>
                      ) : p.vatRate != null ? (
                        <span className="block text-xs">{Number(p.vatRate) === 0 ? uiT("geen btw") : uiT("{v0}% btw", { v0: Number(p.vatRate) })}</span>
                      ) : p.method === "cash" || (!p.documentId && defaultReceiptVatRate(p) === 0) ? (
                        <span className="block text-xs">{uiT("geen btw")}</span>
                      ) : null}
                    </Td>
                    <Td className="text-right tabular-nums">{formatEUR(splitReceipt(p, ownShareByDoc).ownProductReceived)}</Td>
                    <Td className="text-right tabular-nums">{formatEUR(splitReceipt(p, ownShareByDoc).liquidReceived)}</Td>
                    <Td className="text-right">
                      {/* Een ontvangst die uit een betaalde factuur komt kun je hier
                          niet weghalen — hij komt terug bij de volgende synchronisatie.
                          Zet de factuur terug op verstuurd als het niet klopt. */}
                      {p.documentId ? (
                        <span className="text-xs text-muted">{uiT("via factuur")}</span>
                      ) : (
                        <form action={deleteProjectPayment.bind(null, id, p.id)}>
                          <SubmitButton size="sm" variant="ghost" className="text-muted" pendingLabel="…">{uiT("×")}</SubmitButton>
                        </form>
                      )}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          )}
          <form action={addProjectPayment.bind(null, id)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[0.9fr_1.3fr_1.1fr_0.9fr_0.7fr_0.9fr_auto] lg:items-end">
            <Field label={uiT("Datum")}>
              <Input name="date" type="date" />
            </Field>
            <Field label={uiT("Omschrijving")}>
              <Input name="description" placeholder={uiT("bijv. factuur F26009 / voorschot")} />
            </Field>
            {/* Deelbetaling op een voorschotverzoek: dan loopt de stand
                "nog open" bij Voorschot opvragen mee. */}
            <Field label={uiT("Hoort bij")} hint={openAdvanceRequests.length ? uiT("voorschotverzoek") : uiT("geen open verzoek")}>
              <Select name="advanceRequestId" defaultValue="" disabled={openAdvanceRequests.length === 0}>
                <option value="">{uiT("— los —")}</option>
                {openAdvanceRequests.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={uiT("Wijze")}>
              <Select name="method" defaultValue="bank">
                <option value="bank">{uiT("Bankoverschrijving")}</option>
                <option value="cash">{uiT("Contant")}</option>
                <option value="invoice">{uiT("Via factuur")}</option>
                <option value="advance">{uiT("Voorschot")}</option>
                <option value="other">{uiT("Overig")}</option>
              </Select>
            </Field>
            <Field label={uiT("BTW")} hint={uiT("leeg = systeem beslist")}>
              <Select name="vatRate" defaultValue="">
                <option value="">{uiT("automatisch")}</option>
                <option value="0">{uiT("geen btw")}</option>
                <option value="21">21%</option>
                <option value="10">10%</option>
              </Select>
            </Field>
            <Field label={uiT("Bedrag (€)")}>
              <Input name="amountEur" inputMode="decimal" required placeholder="0,00" />
            </Field>
            <Field label={uiT("BTW-bedrag (€)")} hint={uiT("bij gemengde tarieven")}>
              <Input name="vatAmountEur" inputMode="decimal" className="text-right" placeholder="—" />
            </Field>
            <SubmitButton size="sm" variant="secondary" pendingLabel="…">{uiT("+ Betaling")}</SubmitButton>
          </form>
        </CardContent>
      </Card></TabPanel></TabsRoot>

        </TabPanel>

        {/* ── Tab: Uren & kosten ── */}
        <TabPanel id="uren" className="order-3">
        {/* Vier lijsten onder één tab werd één rol van honderden regels. Sub-tabs
            houden ze uit elkaar; ze staan allemaal server-side gerenderd, dus
            wisselen kost geen nieuwe serverronde. De keuze staat in ?lijst=…
            zodat een link (bijvoorbeeld een betaalfilter) op de juiste lijst
            terugkomt — de hash blijft van de buitenste tabs. */}
        <TabsRoot defaultTab="uren" param="lijst" ids={["uren", "kosten", "producten", "meerwerk"]}>
          <TabsBar
            className="mb-4"
            tabs={[
              { id: "uren", label: uiT("Uren — arbeid"), badge: timeRows.length },
              { id: "kosten", label: uiT("Kosten & inkoop"), badge: costRows.length + linkedPOs.length },
              { id: "producten", label: uiT("Eigen producten") },
              { id: "meerwerk", label: uiT("Meerwerk") },
            ]}
          />
          <TabPanel id="producten">
            <Card className="mb-5" data-invoiced-products><CardContent><FinancialTable section={productSection}/><FinancialTable section={ownCostSection}/><p className="mt-3 text-xs text-muted">{uiT("Deze factuurregels zijn al verwerkt in de berekening. Boek ze niet opnieuw als levering.")}</p></CardContent></Card>
            <ProjectDeliveriesCard
              projectId={id}
              voorschottenEx={voorschottenOnverrekendEx}
              fout={voorschotParams.lev}
            />
          </TabPanel>
          <TabPanel id="meerwerk">
            <ProjectExtrasCard projectId={id} />
          </TabPanel>
          <TabPanel id="uren">
          {/* Uren */}
          <Card id="uren" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>{uiT("Uren — arbeid")}</CardTitle>
              <span className="text-xs text-muted">
                {laborHours.toLocaleString(uiDateLocale)} {uiT("uur ·")} {formatEUR(laborCost)} {uiT("kosten")} {arbeidPoCost > 0 ? uiT(" (waarvan {v0} uit arbeidsfacturen)", { v0: formatEUR(arbeidPoCost) }) : ""}
                {project.budgetHours ? uiT(" · begroot {v0} u", { v0: Number(project.budgetHours).toLocaleString(uiDateLocale) }) : ""}
                {laborCost > 0
                  ? uiT(" · door te belasten {v0} — {v1}% opslag op kostprijs = {v2}", { v0: formatEUR(margins.laborRevenue), v1: margins.laborMarginPct, v2: formatEUR(margins.laborMargin) })
                  : ""}
              </span>
            </CardHeader>
            <CardContent className="space-y-4">
              {pendingTimeRows.length > 0 && (
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50/60 px-3 py-2 text-sm">
                  <span>
                    ⏱ <strong>{pendingTimeRows.length}</strong> {uiT(pendingTimeRows.length === 1 ? "portaal-regel" : "portaal-regels")} (
                    {pendingHours.toLocaleString(uiDateLocale)} {uiT("uur) te controleren — tellen nog niet mee in de kosten.")} </span>
                  <form action={approveAllPendingTimeEntries.bind(null, id)}>
                    <SubmitButton size="sm" variant="secondary" pendingLabel="…">
                      {uiT("Alles goedkeuren")} </SubmitButton>
                  </form>
                </div>
              )}
              {timeRows.length > 0 && (
                renderPaymentFilter({welke: "uren", actief: urenFilter, contant: urenContant.kost, factuur: urenFactuur.kost, contantExtra: `(${urenContant.uren.toLocaleString(uiDateLocale)} u)`, factuurExtra: `(${urenFactuur.uren.toLocaleString(uiDateLocale)} u)`})
              )}
              {timeRows.length > 0 && zichtbareTimeRows.length === 0 && (
                <p className="text-sm text-muted">{uiT("Geen urenregels die")} {urenFilter === "contant" ? uiT("contant") : uiT("per factuur")} {uiT("betaald zijn.")}</p>
              )}
              {zichtbareTimeRows.length > 0 && (
                /* Lange lijsten schuiven in zichzelf i.p.v. de hele pagina uit te
                   rekken; de kolomkoppen blijven staan zodat je blijft zien wat
                   je leest. */
                <Table wrapperClassName="max-h-[30rem] overflow-y-auto rounded-lg border">
                  <THead className="sticky top-0 z-10 bg-surface">
                    <tr>
                      <Th>{uiT("Datum")}</Th>
                      <Th>{uiT("Arbeider")}</Th>
                      <Th className="text-right">{uiT("Uren")}</Th>
                      <Th className="text-right">{uiT("Tarief")}</Th>
                      <Th className="text-right">{uiT("Kosten")}</Th>
                      <Th />
                    </tr>
                  </THead>
                  <TBody>
                    {urenGroepen.map((g) => {
                      if (g.week !== null) {
                        const w = weekSheetInfo.get(g.week)!;
                        const uren = g.rows.reduce((sum, r) => sum + Number(r.hours), 0);
                        const kosten = g.rows.reduce((sum, r) => sum + Number(r.hours) * Number(r.hourlyCostEur), 0);
                        const dag = (d: string | Date, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) => new Date(d).toLocaleDateString(uiDateLocale, opts);
                        const tot = w.days.at(-1)?.date ?? w.weekStart;
                        const perDag = [...g.rows].sort((a, b) => String(a.date).localeCompare(String(b.date)));
                        return (
                          <Tr key={g.week}>
                            <Td className="whitespace-nowrap align-top">{dag(w.weekStart)} – {dag(tot)}</Td>
                            <Td className="align-top">
                              <span className="font-medium">{w.worker}</span>
                              <Badge tone={g.rows[0].paymentMethod === "cash" ? "warning" : "neutral"} className="ml-2">{PAY_LABEL[g.rows[0].paymentMethod]}</Badge>
                              {w.invoiceNumber && <Badge tone={w.invoiceStatus === "approved" ? "success" : "info"} className="ml-2">{uiT("Factuur {n}", { n: w.invoiceNumber })}{w.invoiceStatus === "approved" ? "" : ` · ${uiT("te controleren")}`}</Badge>}
                              <details className="mt-1 text-xs">
                                <summary className="cursor-pointer text-muted hover:text-foreground">{uiT("Weekstaat · {n} dagen bekijken", { n: new Set(perDag.map((r) => String(r.date).slice(0, 10))).size })}</summary>
                                <ul className="mt-2 space-y-2">
                                  {perDag.map((r) => (
                                    <li key={r.id} className="grid grid-cols-[5.5rem_1fr_auto] gap-3">
                                      <span className="capitalize text-muted">{dag(r.date, { weekday: "short", day: "numeric", month: "short" })}</span>
                                      <span>{r.workerName ? <span className="block">{r.workerName}</span> : null}{r.note ? <span className="block whitespace-pre-line text-muted">{r.note}</span> : null}</span>
                                      <span className="tabular-nums">{Number(r.hours).toLocaleString(uiDateLocale)} u</span>
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            </Td>
                            <Td className="text-right align-top tabular-nums">{uren.toLocaleString(uiDateLocale)}</Td>
                            <Td className="text-right align-top tabular-nums text-muted">{formatEUR(g.rows[0].hourlyCostEur)}</Td>
                            <Td className="text-right align-top tabular-nums font-medium">{formatEUR(kosten)}</Td>
                            <Td className="text-right align-top whitespace-nowrap">
                              <div className="flex items-center justify-end gap-3 text-xs">
                                {w.invoiceNumber && <a href={`/api/worker-weeks/${g.week}/invoice`} target="_blank" rel="noopener" className="text-accent underline">{uiT("Factuur openen")}</a>}
                                <a href="#weekstaten" className="text-muted underline">{uiT("Weekstaat")}</a>
                              </div>
                            </Td>
                          </Tr>
                        );
                      }
                      const t = g.t;
                      if (t.id === editEntryId && !t.weekSheetId) {
                        // Bewerk-modus: hele regel als één formulier (datum/uren/tarief).
                        return (
                          <Tr key={t.id} className="bg-amber-50/50">
                            <Td colSpan={6} className="p-3">
                              <form action={updateTimeEntry.bind(null, id, t.id)} className="flex flex-wrap items-end gap-3">
                                <input type="hidden" name="note" defaultValue={t.note ?? ""} />
                                <div className="text-sm">
                                  <span className="block text-xs text-muted">{uiT("Arbeider")}</span>
                                  <span className="font-medium">{t.workerName ?? "—"}</span>
                                </div>
                                <Field label={uiT("Datum")}>
                                  <Input type="date" name="date" defaultValue={String(t.date).slice(0, 10)} />
                                </Field>
                                <Field label={uiT("Uren")}>
                                  <Input name="hours" defaultValue={moneyForInput(t.hours)} inputMode="decimal" className="w-24 text-right tabular-nums" />
                                </Field>
                                <Field label={uiT("Tarief (€/u)")}>
                                  {/* Zonder opschonen staat hier "3800.000000" — en dat
                                      werd bij opslaan 3,8 miljard. Zie lib/parse-money.ts. */}
                                  <Input name="hourlyCostEur" defaultValue={moneyForInput(t.hourlyCostEur)} inputMode="decimal" className="w-24 text-right tabular-nums" />
                                </Field>
                                {/* Intern: tarief hierboven gaat naar de klant (+ opslag),
                                    dit is wat de arbeider echt krijgt. Leeg = gelijk. */}
                                <Field label={uiT("Werkelijk betaald (€/u)")}>
                                  <Input name="actualHourlyCostEur" defaultValue={t.actualHourlyCostEur != null ? moneyForInput(t.actualHourlyCostEur) : ""} placeholder={uiT("= tarief")} inputMode="decimal" className="w-24 text-right tabular-nums" />
                                </Field>
                                {/* Betaalwijze hoort hier te staan: zonder dit veld kon je
                                    een regel niet van contant naar per factuur zetten. */}
                                <Field label={uiT("Betaald")}>
                                  <Select name="paymentMethod" defaultValue={t.paymentMethod}>
                                    <option value="cash">{uiT("Contant")}</option>
                                    <option value="invoice">{uiT("Per factuur")}</option>
                                  </Select>
                                </Field>
                                <SubmitButton size="sm" variant="secondary" pendingLabel="…">{uiT("Opslaan")}</SubmitButton>
                                <Link href={`/projects/${id}#uren`} className="px-2 py-2 text-xs text-muted hover:underline">
                                  {uiT("Annuleer")} </Link>
                                <p className="w-full text-xs text-muted">{uiT("Kosten = uren × tarief — wordt na opslaan herberekend.")} {uiT("Betaal je de arbeider minder dan het tarief (bv. contant € 20 terwijl de klant € 28 ziet), vul dan 'werkelijk betaald' in: dat telt alleen mee in Eigen kosten.")}</p>
                              </form>
                            </Td>
                          </Tr>
                        );
                      }
                      const pending = isPendingEntry(t);
                      return (
                        <Tr key={t.id} className={pending ? "bg-amber-50/60" : undefined}>
                          <Td className="whitespace-nowrap">{new Date(t.date).toLocaleDateString(uiDateLocale, { day: "numeric", month: "short" })}</Td>
                          <Td>
                            {t.workerName ?? "—"}
                            {/* Zelfde badge als in de kostenlijst: zo zie je per regel
                                hoe er betaald is, niet alleen in het filter. */}
                            <Badge tone={t.paymentMethod === "cash" ? "warning" : "neutral"} className="ml-2">
                              {PAY_LABEL[t.paymentMethod]}
                            </Badge>
                            {pending && <Badge tone="warning" className="ml-2">{uiT("te controleren")}</Badge>}
                            {t.note ? <span className="block text-xs text-muted">{t.note}</span> : null}
                          </Td>
                          <Td className="text-right tabular-nums">{Number(t.hours).toLocaleString(uiDateLocale)}</Td>
                          <Td className="text-right tabular-nums text-muted">
                            {formatEUR(t.hourlyCostEur)}
                            {t.actualHourlyCostEur != null && (
                              <span className="block text-xs" title={uiT("Wat de arbeider echt krijgt — alleen in Eigen kosten")}>{uiT("werkelijk {v0}", { v0: formatEUR(t.actualHourlyCostEur) })}</span>
                            )}
                          </Td>
                          <Td className="text-right tabular-nums font-medium">{formatEUR(Number(t.hours) * Number(t.hourlyCostEur))}</Td>
                          <Td className="text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1">
                              {pending && (
                                <form action={approveTimeEntry.bind(null, id, t.id)}>
                                  <SubmitButton size="sm" variant="secondary" pendingLabel="…">
                                    {uiT("Goedkeuren")} </SubmitButton>
                                </form>
                              )}
                              {!t.weekSheetId && <><Link href={`/projects/${id}?edit=${t.id}#uren`} title={uiT("Bewerk")} className="rounded px-1.5 py-1 text-muted hover:bg-muted/50">
                                ✎
                              </Link>
                              <form action={deleteTimeEntry.bind(null, id, t.id)}>
                                <SubmitButton size="sm" variant="ghost" className="text-muted" pendingLabel="…">{uiT("×")}</SubmitButton>
                              </form></>}
                              {t.weekSheetId && <a href="#weekstaten" className="text-xs text-muted underline">Weekstaat</a>}
                            </div>
                          </Td>
                        </Tr>
                      );
                    })}
                  </TBody>
                </Table>
              )}
              {zichtbareTimeRows.length > 0 && (
                <p className="text-right text-xs text-muted">
                  {urenFilter
                    ? uiT("{v0} in deze lijst: {v1}", { v0: urenFilter === "contant" ? "Contant" : "Per factuur", v1: formatEUR(zichtbareUrenKost) })
                    : uiT("Samen: {v0}", { v0: formatEUR(laborCost) })}
                </p>
              )}
              {workerRows.length === 0 ? (
                <p className="text-sm text-muted">
                  {uiT("Voeg eerst arbeiders toe in")} <Link href="/ploeg" className="text-accent hover:underline">{uiT("Ploeg")}</Link>.
                </p>
              ) : (
                <TimeEntryForm workers={workerOptions} action={addTimeEntry.bind(null, id)} />
              )}

              <WorkerWeekReviews projectId={id} />
              <WorkerLumpInvoiceReviews projectId={id} />

              {/* Urenportaal: verwijs een arbeider/ploegbaas naar dit project — hij
                  krijgt een persoonlijke link en kan alleen hier uren invullen. */}
              <div className="mt-5 border-t pt-4">
                <p className="mb-2 text-sm font-medium">
                  {uiT("Urenportaal")}{" "}
                  <span className="font-normal text-muted">
                    {uiT("— persoonlijke invul-link per arbeider, alleen voor dit project (deel via WhatsApp)")} </span>
                </p>
                {portalLinkRows.length > 0 && (
                  <ul className="mb-3 space-y-1.5">
                    {portalLinkRows.map((l) => (
                      <li key={l.id} className="flex flex-wrap items-center gap-2 text-sm">
                        <Link href={`/ploeg/${l.workerId}`} className="min-w-28 underline underline-offset-2">{l.workerName}</Link>
                        <CopyLinkButton url={`${portalBase}/${l.token}?lang=nl`} label="Kopieer NL-link" />
                        <CopyLinkButton url={`${portalBase}/${l.token}?lang=es`} label="Copiar enlace español" />
                        <form action={deleteWorkerPortalLink.bind(null, id, l.id)}>
                          <SubmitButton size="sm" variant="ghost" className="text-muted" pendingLabel="…">
                            {uiT("Intrekken")} </SubmitButton>
                        </form>
                      </li>
                    ))}
                  </ul>
                )}
                {unlinkedWorkers.length > 0 ? (
                  <form action={createWorkerPortalLink.bind(null, id)} className="flex flex-wrap items-end gap-2">
                    <Field label={uiT("Arbeider / ploegbaas")}>
                      <Combobox
                        name="workerId"
                        placeholder={uiT("Zoek een arbeider…")}
                        options={unlinkedWorkers.map((w) => ({
                          value: w.id,
                          label: w.name,
                          hint: w.role ?? undefined,
                        }))}
                      />
                    </Field>
                    <SubmitButton size="sm" variant="secondary" pendingLabel="…">
                      {uiT("+ Link aanmaken")} </SubmitButton>
                  </form>
                ) : (
                  portalLinkRows.length === 0 && (
                    <p className="text-sm text-muted">
                      {uiT("Voeg eerst arbeiders toe in")}{" "}
                      <Link href="/ploeg" className="text-accent hover:underline">{uiT("Ploeg")}</Link>.
                    </p>
                  )
                )}
              </div>
            </CardContent>
          </Card>

          </TabPanel>
          <TabPanel id="kosten">
          {/* Kosten & inkoop */}
          <Card id="kosten" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>{uiT("Kosten & inkoop")}</CardTitle>
              <span className="text-xs text-muted">
                {uiT("gekoppelde inkoop")} {formatEUR(poCost)} {uiT("+ losse kosten")} {formatEUR(looseCost)} = {formatEUR(poCost+looseCost)}
                {uiT(" · alle bedragen ex. btw")}
                {uiT(" · eigen producten {own}, bouwmaterialen {material}, overige kosten {other}", {own:formatEUR(costStreams.own),material:formatEUR(costStreams.material),other:formatEUR(costStreams.other)})}
                {arbeidPoCost > 0
                  ? uiT(" · {v0} aan arbeidsfacturen telt hier NIET in mee — die staat bij Uren — arbeid", { v0: formatEUR(arbeidPoCost) })
                  : ""}
              </span>
            </CardHeader>
            <CardContent className="space-y-4">
              {/* Een factuur op "telt als uren" wordt hier NIET meegeteld omdat hij
                  via een urenregel hoort binnen te komen. Ontbreekt die regel, dan
                  telt hij nergens mee — en dat mag niet stil gebeuren. */}
              {arbeidZonderUren.length > 0 && (
                <div className="rounded-lg border border-amber-300 bg-amber-50/60 px-3 py-2 text-sm">
                  <p>
                    ⚠ <strong>{arbeidZonderUren.length}</strong> {uiT(arbeidZonderUren.length === 1 ? "arbeidsfactuur" : "arbeidsfacturen")} {uiT("van samen")}{" "}
                    <strong>{formatEUR(arbeidZonderUrenCost)}</strong> {uiT("staat op \"telt als uren\", maar er is geen urenregel bij gemaakt. Dat bedrag telt nu nergens mee in de projectkosten.")} </p>
                  <ul className="mt-1 space-y-0.5">
                    {arbeidZonderUren.map((p) => (
                      <li key={p.id}>
                        <Link href={`/inkooporders/${p.id}`} className="text-accent hover:underline">
                          {p.supplier}
                          {p.reference ? ` · ${p.reference}` : ""}
                        </Link>{" "}
                        <span className="tabular-nums text-muted">
                          {formatEUR(poExVatAssumingSpanishVat(p).amount)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {linkedPOs.length > 0 && (
                <div>
                  <p className="mb-1 text-xs font-medium uppercase tracking-wide text-muted">{uiT("Gekoppelde inkooporders")}</p>
                  <Table wrapperClassName="max-h-[22rem] overflow-y-auto rounded-lg border">
                    <TBody>
                      {linkedPOs.filter((p) => !kostenFilter || p.countAsLabor || (p.paymentMethod === "cash") === (kostenFilter === "contant")).map((p) => {
                        // Uren-PO's worden als arbeid geboekt MET de 21%-aanname als de btw
                        // ontbreekt; toon hier dus hetzelfde bedrag als wat er meetelt.
                        const ex = p.countAsLabor
                          ? (() => {
                              const a = poExVatAssumingSpanishVat(p);
                              return { amount: a.amount, vatUnknown: false, vatAssumed: a.vatAssumed };
                            })()
                          : { ...poExVat(p), vatAssumed: false };
                        return (
                        <Tr key={p.id}>
                          <Td>
                            <Link href={`/inkooporders/${p.id}`} className="text-accent hover:underline">{p.supplier}</Link>
                            {p.reference ? <span className="ml-1 text-xs text-muted">{p.reference}</span> : null}
                            {p.countAsLabor ? (
                              poGeboekt.has(p.id) ? (
                                <span className="ml-1 text-xs text-muted">{uiT("· telt mee bij Uren — arbeid")}</span>
                              ) : (
                                <span className="ml-1 text-xs font-medium text-warning">
                                  {uiT("· geen urenregel — telt nergens mee")} </span>
                              )
                            ) : null}
                          </Td>
                          <Td
                            className={`text-right tabular-nums${p.countAsLabor ? " text-muted" : ""}`}
                            title={
                              p.countAsLabor
                                ? uiT("Dit bedrag telt mee in Uren — arbeid en NIET in de inkoop hierboven; anders zou dezelfde factuur twee keer in de projectkosten staan.")
                                : undefined
                            }
                          >
                            {formatEUR(ex.amount)}
                            {ex.vatUnknown ? (
                              <Link
                                href={`/inkooporders/${p.id}/edit`}
                                className="ml-1 cursor-help text-xs text-warning"
                                title={uiT("Op deze inkooporder staat geen btw/subtotaal — dit bedrag is het factuurtotaal en zit er dus mogelijk incl. btw in. Vul het subtotaal (ex. btw) in.")}
                              >
                                {uiT("btw?")} </Link>
                            ) : ex.vatAssumed ? (
                              <Link
                                href={`/inkooporders/${p.id}/edit`}
                                className="ml-1 cursor-help text-xs text-muted"
                                title={uiT("Geen btw uitgelezen — ex. btw afgeleid van het factuurtotaal {v0} met 21% aangenomen, net als bij de urenboeking. Vul het echte subtotaal in om de aanname te vervangen.", { v0: formatEUR(p.total) })}
                              >
                                21%?
                              </Link>
                            ) : null}
                          </Td>
                          <Td className="text-right">
                            <form action={unlinkPurchaseOrder.bind(null, id, p.id)}>
                              <SubmitButton size="sm" variant="ghost" className="text-muted" pendingLabel="…">{uiT("ontkoppel")}</SubmitButton>
                            </form>
                          </Td>
                        </Tr>
                        );
                      })}
                    </TBody>
                  </Table>
                </div>
              )}
              {(costRows.length > 0 || materialPOs.length > 0) && (
                renderPaymentFilter({welke: "kosten", actief: kostenFilter, contant: kostenContant, factuur: kostenFactuur})
              )}
              {costRows.length > 0 && zichtbareCostRows.length === 0 && (
                <p className="text-sm text-muted">
                  {uiT("Geen losse kosten die")} {kostenFilter === "contant" ? uiT("contant") : uiT("per factuur")} {uiT("betaald zijn.")} </p>
              )}
              {zichtbareCostRows.length > 0 && (
                <Table wrapperClassName="max-h-[30rem] overflow-y-auto rounded-lg border">
                  <THead className="sticky top-0 z-10 bg-surface">
                    <tr>
                      <Th>{uiT("Datum")}</Th>
                      <Th>{uiT("Categorie")}</Th>
                      <Th>{uiT("Omschrijving")}</Th>
                      <Th className="text-right">{uiT("Bedrag")}</Th>
                      <Th>{uiT("Betaling")}</Th>
                      <Th />
                    </tr>
                  </THead>
                  <TBody>
                    {zichtbareCostRows.map((c) => (
                      <Tr key={c.id}>
                        <Td className="whitespace-nowrap">{new Date(c.date).toLocaleDateString(uiDateLocale, { day: "numeric", month: "short" })}</Td>
                        <Td>{BUDGET_CAT_LABEL[c.category] ?? c.category}</Td>
                        <Td>{c.description}{c.supplier ? <span className="block text-xs text-muted">{c.supplier}</span> : null}</Td>
                        <Td className="text-right tabular-nums font-medium">{formatEUR(c.amountEur)}</Td>
                        <Td><Badge tone={c.paymentMethod === "cash" ? "warning" : "neutral"}>{PAY_LABEL[c.paymentMethod]}</Badge></Td>
                        <Td className="text-right">
                          <form action={deleteProjectCost.bind(null, id, c.id)}>
                            <SubmitButton size="sm" variant="ghost" className="text-muted" pendingLabel="…">{uiT("×")}</SubmitButton>
                          </form>
                        </Td>
                      </Tr>
                    ))}
                  </TBody>
                </Table>
              )}
              {zichtbareCostRows.length > 0 && (
                <p className="text-right text-xs text-muted">
                  {kostenFilter
                    ? uiT("{v0} in deze lijst: {v1}", { v0: kostenFilter === "contant" ? "Contant" : "Per factuur", v1: formatEUR(zichtbareKostenSom) })
                    : uiT("Samen: {v0}", { v0: formatEUR(looseCost) })}
                </p>
              )}
              <form action={addProjectCost.bind(null, id)} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[0.9fr_1fr_1.6fr_0.9fr_0.9fr_0.9fr_auto] lg:items-end">
                <Field label={uiT("Datum")}>
                  <Input name="date" type="date" required />
                </Field>
                <Field label={uiT("Categorie")}>
                  <Select name="category" defaultValue="material">
                    <option value="material">{uiT("Materiaal")}</option>
                    <option value="subcontractor">{uiT("Onderaanneming")}</option>
                    <option value="equipment">{uiT("Materieel")}</option>
                    <option value="other">{uiT("Overig")}</option>
                  </Select>
                </Field>
                <Field label={uiT("Omschrijving")}>
                  <Input name="description" required placeholder={uiT("bijv. tegels + lijm")} />
                </Field>
                <Field label={uiT("Bedrag (€)")}>
                  <Input name="amountEur" inputMode="decimal" required placeholder="0,00" />
                </Field>
                <Field label={uiT("Doorbelast (€)")} hint={uiT("klantprijs ex. btw — leeg = kost + marge")}>
                  <Input name="chargeEur" inputMode="decimal" placeholder={uiT("auto")} />
                </Field>
                <Field label={uiT("Betaling")}>
                  <Select name="paymentMethod" defaultValue="invoice">
                    <option value="cash">{uiT("Contant")}</option>
                    <option value="invoice">{uiT("Per factuur")}</option>
                  </Select>
                </Field>
                <SubmitButton size="sm" variant="secondary" pendingLabel="…">{uiT("+ Kost")}</SubmitButton>
              </form>
              {unlinkedPOs.length > 0 && (
                <form action={linkPurchaseOrderToProject.bind(null, id)} className="flex flex-wrap items-end gap-2 border-t pt-3">
                  <Field label={uiT("Bestaande inkooporder koppelen")} className="flex-1">
                    <Combobox
                      name="purchaseOrderId"
                      clearable
                      placeholder={uiT("— kies of zoek een inkooporder —")}
                      options={unlinkedPOs.map((p) => ({
                        value: p.id,
                        label: `${p.supplier}${p.reference ? ` · ${p.reference}` : ""} — ${formatEUR(poExVatAmount(p))} ex. btw`,
                      }))}
                    />
                  </Field>
                  <SubmitButton size="sm" variant="secondary" pendingLabel="…">{uiT("Koppelen")}</SubmitButton>
                </form>
              )}
            </CardContent>
          </Card>
          </TabPanel>
        </TabsRoot>
        </TabPanel>

        {/* ── Gegevens-tab (vervolg): metadata ── */}
        <TabPanel id="gegevens" className="order-3">
          <Card>
            <CardHeader>
              <CardTitle>{uiT("Gegevens")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-muted">{uiT("Aangemaakt")}</span>
                <span>{new Date(project.createdAt).toLocaleDateString(uiDateLocale, { day: "numeric", month: "short", year: "numeric" })}</span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-muted">{uiT("Bijgewerkt")}</span>
                <span>{new Date(project.updatedAt).toLocaleDateString(uiDateLocale, { day: "numeric", month: "short", year: "numeric" })}</span>
              </div>
              {project.holdedProjectId && (
                <div className="flex justify-between gap-3 border-t pt-1.5">
                  <span className="text-muted">{uiT("Holded-ID")}</span>
                  <span className="truncate font-mono text-xs">{project.holdedProjectId}</span>
                </div>
              )}
              {project.code && (
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{uiT("Code")}</span>
                  <span className="font-medium">{project.code}</span>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Hoe leveranciers deze werf noemen. Op de urenlijst van Pieter
              Hoogendijk heet Pand gata de gorgos "cata Gorg" en Villa Hans van
              Dalen "CHARLES IV"; wie zo'n weekfactuur verdeelt, moet die
              vertaling anders uit zijn hoofd doen. Eén keer misgegaan: 28 uur
              (€ 630) kwam op de verkeerde werf. Wat hier staat is zoekbaar in
              de verdeelvelden bij inkoop. */}
          <Card className="mt-5">
            <CardHeader>
              <CardTitle>{uiT("Ook bekend als")}</CardTitle>
              <span className="text-xs text-muted">{aliassen.length}</span>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              {aliassen.length === 0 ? (
                <p className="text-muted">
                  {uiT("Nog geen andere namen. Noemt een leverancier deze werf anders op zijn factuur of urenlijst, zet die naam hier — dan vind je de werf bij het verdelen door te typen wat er op zijn lijst staat.")} </p>
              ) : (
                <ul className="divide-y divide-border/70">
                  {aliassen.map((a) => (
                    <li key={a.id} className="flex items-center justify-between gap-3 py-1.5">
                      <span>
                        <span className="font-medium">{a.label}</span>
                        {a.supplier && <span className="ml-2 text-xs text-muted">{uiT("bij")} {a.supplier}</span>}
                      </span>
                      <form action={deleteProjectAlias.bind(null, id, a.id)}>
                        <button type="submit" className="text-xs text-muted hover:text-danger hover:underline">
                          {uiT("verwijderen")} </button>
                      </form>
                    </li>
                  ))}
                </ul>
              )}
              <form action={addProjectAlias.bind(null, id)} className="flex flex-wrap items-end gap-2">
                <Field label={uiT("Naam bij de ander")} htmlFor="alias-label">
                  <Input id="alias-label" name="label" required placeholder={uiT("cata Gorg")} className="w-40" />
                </Field>
                <Field label={uiT("Leverancier")} htmlFor="alias-sup" hint={uiT("leeg = voor iedereen")}>
                  <Input id="alias-sup" name="supplier" placeholder={uiT("Pieter Hoogendijk")} className="w-44" />
                </Field>
                <SubmitButton variant="secondary" size="sm" pendingLabel={uiT("Bezig…")}>
                  {uiT("Toevoegen")} </SubmitButton>
              </form>
            </CardContent>
          </Card>

          {project.contactId && (
            <Card className="mt-5">
              <CardHeader>
                <CardTitle>{uiT("Klantportaal")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <p className="text-muted">
                  {uiT("De klant volgt op")} <span className="font-mono text-xs">{uiT("/klant")}</span> {uiT("de voortgang en betalingen (alleen klantprijzen) en kan er zelf ontbrekende gegevens aanvullen (adres, NIF/NIE, telefoon).")} </p>
                <div className="flex flex-wrap gap-2">
                  <form action={stuurKlantportaalUitnodiging.bind(null, id, false)}>
                    <SubmitButton variant="secondary" size="sm" pendingLabel={uiT("Versturen…")}>
                      {uiT("✉️ Portaal-uitnodiging mailen")} </SubmitButton>
                  </form>
                  <form action={stuurKlantportaalUitnodiging.bind(null, id, true)}>
                    <SubmitButton variant="ghost" size="sm" pendingLabel={uiT("Versturen…")} title={uiT("Stuurt de uitnodiging naar jouw eigen mailadres; de knop logt in als de klant zodat je ziet wat die ziet.")}>
                      {uiT("🧪 Testversie naar mijzelf")} </SubmitButton>
                  </form>
                </div>
              </CardContent>
            </Card>
          )}
        </TabPanel>

        {/* ── Tab: Documenten — facturen, offertes, producten ── */}
        <TabPanel id="documenten" className="order-3">
          <Card id="documenten" className="scroll-mt-24">
            <CardHeader>
              <CardTitle>{uiT("Documenten in dit project")}</CardTitle>
              <span className="text-xs text-muted">{linkedDocs.length}</span>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              {invoiceDocs.length > 0 && margins.productRevenue > 0 && (
                <div className="rounded-md bg-background px-3 py-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted">{uiT("Marge op eigen producten (gefactureerd)")}</span>
                    <span
                      className={`tabular-nums font-medium ${margins.productMargin < 0 ? "text-danger" : "text-foreground"}`}
                    >
                      {formatEUR(margins.productMargin)}
                      {margins.productMarginPct != null
                        ? ` · ${margins.productMarginPct.toFixed(1).replace(".", ",")}%`
                        : ""}
                    </span>
                  </div>
                  {margins.uncostedProductRevenue > 0 && (
                    <p className="mt-1 text-muted">
                      {formatEUR(margins.uncostedProductRevenue)} {uiT("gefactureerd zonder kostprijs (bv. een aanbetaling) — niet meegeteld, anders zou dat als 100% marge tellen.")} </p>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <LinkButton
                  href={`/documents/new?kind=estimate&projectId=${id}${project.contactId ? `&contactId=${project.contactId}` : ""}${project.propertyId ? `&propertyId=${project.propertyId}` : ""}`}
                  variant="secondary"
                  className="text-xs"
                >
                  {uiT("+ Nieuwe offerte")} </LinkButton>
                <LinkButton
                  href={`/documents/new?kind=fondos&projectId=${id}${project.contactId ? `&contactId=${project.contactId}` : ""}${project.propertyId ? `&propertyId=${project.propertyId}` : ""}`}
                  variant="ghost"
                  className="text-xs"
                  title={uiT("Voorschotdocument zonder btw voor particulieren/buitenlandse klanten — eerst langs Paco")}
                >
                  {uiT("+ Provisión de fondos")} </LinkButton>
                <LinkButton
                  href={`/documents/new?kind=invoice&projectId=${id}${project.contactId ? `&contactId=${project.contactId}` : ""}${project.propertyId ? `&propertyId=${project.propertyId}` : ""}`}
                  variant="ghost"
                  className="text-xs"
                >
                  {uiT("+ Nieuwe factuur")} </LinkButton>
              </div>

              {/* Bestaand document (factuur/offerte) aan dit project koppelen. */}
              {unlinkedDocs.length > 0 && (
                <form action={attachDocumentToProject.bind(null, id)} className="flex items-center gap-2 rounded-md bg-background px-2 py-2">
                  <Combobox
                    name="documentId"
                    className="flex-1"
                    placeholder={uiT("Zoek een bestaande factuur/offerte om te koppelen…")}
                    options={unlinkedDocs.map((d) => {
                      const k = d.kind === "invoice" ? "Factuur" : d.kind === "estimate" ? "Offerte" : "Creditnota";
                      return {
                        value: d.id,
                        label: `${k} ${d.docNumber ?? "(geen nr.)"}${d.title ? ` — ${d.title}` : ""} · € ${Number(d.totalEur ?? 0).toLocaleString(uiDateLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                      };
                    })}
                  />
                  <SubmitButton pendingLabel={uiT("Koppelen…")} className="h-8 px-3 text-xs">
                    {uiT("Koppel")} </SubmitButton>
                </form>
              )}

              {linkedDocs.length === 0 ? (
                <p className="text-muted">
                  {uiT("Nog niets gekoppeld — gebruik de knoppen hierboven, of kies dit project in het projectveld bij het bewerken van een bestaand document.")} </p>
              ) : (
                <ul className="space-y-2">
                  {linkedDocs.map((d) => {
                    const kindLabel = d.kind === "invoice" ? "Factuur" : d.kind === "estimate" ? "Offerte" : d.kind === "creditnote" ? "Creditnota" : d.kind === "deliverynote" ? "Pakbon" : d.kind;
                    const isSale = d.kind === "invoice" || d.kind === "deliverynote";
                    const voided = d.status === "void";
                    const booked = !!d.stockAppliedAt;
                    return (
                      <li key={d.id} className="rounded-md border border-border/60 px-3 py-2">
                        <div className="flex items-center justify-between gap-2">
                          <Link href={`/documents/${d.id}`} className="truncate hover:underline">
                            <span className="font-medium">{kindLabel}</span>{" "}
                            <span className="text-muted">{d.docNumber ?? uiT("(geen nr.)")}</span>
                            {d.title && <span className="ml-1 text-xs text-muted">— {d.title}</span>}
                          </Link>
                          <span className={`shrink-0 text-xs tabular-nums ${voided ? "text-muted line-through" : "text-muted"}`}>
                            € {Number(d.subtotalEur ?? d.totalEur ?? 0).toLocaleString(uiDateLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{" "}
                            {uiT("ex. btw")} </span>
                        </div>
                        {(d.kind === "invoice" || d.kind === "creditnote") && marginByDoc.has(d.id) && (
                          <div className="mt-0.5 text-[11px] text-muted">
                            {uiT("Marge:")}{" "}
                            <span className={marginByDoc.get(d.id)!.margin < 0 ? "font-medium text-danger" : "font-medium text-foreground"}>
                              € {marginByDoc.get(d.id)!.margin.toLocaleString(uiDateLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              {marginByDoc.get(d.id)!.pct != null ? ` · ${marginByDoc.get(d.id)!.pct}%` : ""}
                            </span>
                          </div>
                        )}
                        {isSale && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                            {d.kind === "deliverynote" ? (
                              d.deliveredAt ? (
                                <Badge tone="success">{uiT("Afgeleverd")}</Badge>
                              ) : (
                                <Badge tone="neutral">{uiT("Niet afgeleverd")}</Badge>
                              )
                            ) : voided ? (
                              <Badge tone="danger">{uiT("Geannuleerd")}</Badge>
                            ) : booked ? (
                              <>
                                <Badge tone="success">{uiT("Voorraad afgeboekt")}</Badge>
                                <ConfirmSubmit
                                  formAction={reverseStockOutFromDocument.bind(null, d.id)}
                                  message={uiT("Voorraad-afboeking terugdraaien? De stuks komen weer in voorraad.")}
                                  pendingLabel="…"
                                  className="rounded px-2 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-muted/50"
                                >
                                  {uiT("Terugdraaien")} </ConfirmSubmit>
                              </>
                            ) : (
                              <ConfirmSubmit
                                formAction={applyStockOutFromDocument.bind(null, d.id)}
                                message={uiT("Voorraad van deze factuur nu afboeken?")}
                                pendingLabel="…"
                                className="rounded px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted/50"
                              >
                                {uiT("Voorraad afboeken")} </ConfirmSubmit>
                            )}
                            {!voided && (
                              <ConfirmSubmit
                                formAction={cancelSaleReturnStock.bind(null, d.id)}
                                message={uiT("Deze verkoop annuleren? De factuur wordt op 'geannuleerd' gezet en de voorraad komt terug.")}
                                pendingLabel={uiT("Annuleren…")}
                                className="rounded px-2 py-0.5 text-[11px] font-medium text-danger transition-colors hover:bg-danger/10"
                              >
                                {uiT("Annuleren")} </ConfirmSubmit>
                            )}
                          </div>
                        )}
                        {d.kind === "estimate" && d.status !== "rejected" && (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                            {isEstimateConverted(Number(d.totalEur ?? 0)) ? (
                              <Badge tone="success">{uiT("Gefactureerd")}</Badge>
                            ) : (
                              <>
                                {(d.status === "accepted" || d.reservedAt) && (
                                  <Badge tone="info">{uiT("Gereserveerd")}</Badge>
                                )}
                                {d.status !== "accepted" && (
                                  <ConfirmSubmit
                                    formAction={toggleReserveEstimate.bind(null, d.id)}
                                    message={
                                      d.reservedAt
                                        ? uiT("Reservering opheffen? De producten tellen dan niet meer als gereserveerd.")
                                        : uiT("Deze offerte-producten reserveren? Ze tellen dan mee als gereserveerde voorraad (dashboard + bestellijst).")
                                    }
                                    pendingLabel={uiT("Bezig…")}
                                    className="rounded px-2 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-muted/50"
                                  >
                                    {d.reservedAt ? uiT("Reservering opheffen") : uiT("🔖 Reserveren")}
                                  </ConfirmSubmit>
                                )}
                                <ConfirmSubmit
                                  formAction={approveEstimateToInvoice.bind(null, d.id)}
                                  message={uiT("Een factuur aanmaken van deze offerte? De gereserveerde producten gaan naar verkocht; je belandt op de nieuwe factuur om te versturen.")}
                                  pendingLabel={uiT("Bezig…")}
                                  className="rounded bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary transition-colors hover:bg-primary/20"
                                >
                                  {d.status === "accepted" ? uiT("→ Factuur maken (verkopen)") : uiT("✓ Goedkeuren → factuur")}
                                </ConfirmSubmit>
                              </>
                            )}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>

      {(reservedProducts.length > 0 || soldProducts.length > 0) && (
        <div className="mt-5 grid gap-5 lg:grid-cols-2">
          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>{uiT("Gereserveerd")}</CardTitle>
              <span className="text-xs text-muted">
                {reservedProducts.length} {reservedProducts.length === 1 ? uiT("product") : uiT("producten")}
              </span>
            </CardHeader>
            {reservedProducts.length === 0 ? (
              <p className="px-5 py-4 text-sm text-muted">{uiT("Niets gereserveerd — uit geaccepteerde offertes.")}</p>
            ) : (
              <Table>
                <THead>
                  <tr>
                    <Th>{uiT("Product")}</Th>
                    <Th className="text-right">{uiT("Aantal")}</Th>
                    <Th className="text-right">{uiT("Bedrag")}</Th>
                  </tr>
                </THead>
                <TBody>
                  {reservedProducts.map((p, i) => (
                    <Tr key={i}>
                      <Td>
                        <ProductCell image={p.image} name={p.name} />
                      </Td>
                      <Td className="text-right tabular-nums text-warning">{p.reservedNet}</Td>
                      <Td className="text-right tabular-nums text-muted">{euro(p.reservedNetAmt)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
            <p className="border-t px-5 py-3 text-xs text-muted">
              {uiT("Uit geaccepteerde offertes; keur een offerte goed om naar verkocht te boeken.")} </p>
          </Card>

          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>{uiT("Verkocht")}</CardTitle>
              <span className="text-xs text-muted">
                {soldProducts.length} {soldProducts.length === 1 ? uiT("product") : uiT("producten")}
              </span>
            </CardHeader>
            {soldProducts.length === 0 ? (
              <p className="px-5 py-4 text-sm text-muted">{uiT("Nog niets verkocht — uit facturen.")}</p>
            ) : (
              <Table>
                <THead>
                  <tr>
                    <Th>{uiT("Product")}</Th>
                    <Th className="text-right">{uiT("Aantal")}</Th>
                    <Th className="text-right">{uiT("Bedrag")}</Th>
                  </tr>
                </THead>
                <TBody>
                  {soldProducts.map((p, i) => (
                    <Tr key={i}>
                      <Td>
                        <ProductCell image={p.image} name={p.name} />
                      </Td>
                      <Td className="text-right tabular-nums text-success">{p.sold}</Td>
                      <Td className="text-right tabular-nums text-muted">{euro(p.soldAmt)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
            <p className="border-t px-5 py-3 text-xs text-muted">{uiT("Uit facturen (minus creditnota's).")}</p>
          </Card>
        </div>
      )}
        </TabPanel>
      </TabsRoot>
    </FinancialDetailsProvider>
  );
}

function euro(n: number): string {
  return `€ ${n.toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function ProductCell({ image, name }: { image: string | null; name: string }) {
  return (
    <div className="flex items-center gap-2.5">
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt="" className="h-9 w-9 shrink-0 rounded border border-border object-cover" />
      ) : (
        <div className="h-9 w-9 shrink-0 rounded border border-border bg-muted" />
      )}
      <span className="font-medium">{name}</span>
    </div>
  );
}
