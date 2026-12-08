import { TabsRoot, TabsBar, TabPanel } from "@/components/tabs";
import { datumTaal } from "@/lib/i18n/server";
import { tekst as uiTranslation } from '@/lib/i18n/server';
import { and, asc, desc, eq, ilike, inArray, isNotNull, sql } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";

import {
  Badge,
  buttonClass,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Input,
  LinkButton,
  PageHeader,
  Select,
  TBody,
  Table,
  Td,
  Th,
  THead,
  Tr,
} from "@/components/ui";
import { db } from "@/lib/db";
import { workerWeekSheets, workerLumpInvoices, projectCosts, products, projects, purchaseInvoiceReviews, purchaseOrders, timeEntries, users, workers } from "@/lib/db/schema";
import { nextSequentialSku } from "@/lib/products";
import {
  formatMoney,
  matchWorkerByName,
  normalizePoAttachments,
  parsePoLineItems,
  poExVat,
  poExVatAssumingSpanishVat,
  poLineTotal,
  PO_STATUS_META,
} from "@/lib/purchase-orders";
import { BTW_KEUZES } from "@/lib/inkoop-btw";
import { verdelingVanInkoop } from "@/lib/inkoop-verdeling";
import { Combobox } from "@/components/combobox";
import { PurchaseProjectLink } from "@/components/purchase-project-link";
import { alleAliassen, zoektermenPerProject } from "@/lib/project-aliases";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { SubmitButton } from "@/components/submit-button";
import {
  createProductFromPoLine,
  deletePurchaseOrder,
  linkPurchaseOrderAsHours,
  regeneratePurchaseOrderPdfs,
  setPurchaseOrderPaymentMethod,
  setPurchaseOrderProject,
  setPurchaseOrderStatus,
  verdeelPurchaseOrder,
  zetInkoopBtw,
} from "../actions";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const po = await db.query.purchaseOrders.findFirst({
    where: eq(purchaseOrders.id, id),
    columns: { supplier: true, reference: true },
  });
  return { title: po ? `${po.supplier}${po.reference ? ` · ${po.reference}` : ""}` : "Inkooporder" };
}

const fmtDate = (d: string | Date | null, uiDateLocale = "nl-NL") =>
  d
    ? new Date(d).toLocaleDateString(uiDateLocale, { day: "numeric", month: "long", year: "numeric" })
    : "—";

export default async function PurchaseOrderPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ verdeel?: string }>;
}) {
  const uiDateLocale = await datumTaal();
  const uiT = await uiTranslation();
  const { id } = await params;
  // ?verdeel=1: een bestaande verdeling aanpassen — dan het formulier tonen
  // (voorgevuld) in plaats van de kaart "Verdeeld over projecten".
  const verdeelBewerken = (await searchParams).verdeel === "1";
  const po = await db.query.purchaseOrders.findFirst({ where: eq(purchaseOrders.id, id) });
  if (!po) notFound();
  const [portalWeek] = await db.select({id: workerWeekSheets.id, holdedSyncStatus: workerWeekSheets.holdedSyncStatus, holdedSyncError: workerWeekSheets.holdedSyncError}).from(workerWeekSheets).where(eq(workerWeekSheets.purchaseOrderId, id));
  // Een goedgekeurde factuur zonder uren uit het portaal heeft geen bestand in
  // de bijlagen: de PDF wordt net als bij een weekfactuur op aanvraag gemaakt.
  const [portalLump] = portalWeek ? [] : await db.select({ id: workerLumpInvoices.id, number: sql<string>`${workerLumpInvoices.invoice}->>'number'`, holdedSyncStatus: workerLumpInvoices.holdedSyncStatus, holdedSyncError: workerLumpInvoices.holdedSyncError }).from(workerLumpInvoices).where(eq(workerLumpInvoices.purchaseOrderId, id));
  const portalPdf = portalWeek ? { href: `/api/worker-weeks/${portalWeek.id}/invoice`, name: "Factuur uit urenportaal (PDF)" }
    : portalLump ? { href: `/api/worker-weeks/${portalLump.id}/invoice`, name: `Factuur ${portalLump.number} uit urenportaal (PDF)` } : null;

  // Wie heeft deze factuur goedgekeurd? Staat op de beoordeling uit de wachtrij;
  // inkopen van vóór de goedkeuringspoort (of uit Holded) hebben die niet.
  const keuringPromise = db
    .select({
      status: purchaseInvoiceReviews.status,
      decidedAt: purchaseInvoiceReviews.decidedAt,
      decidedVia: purchaseInvoiceReviews.decidedVia,
      door: users.name,
      doorEmail: users.email,
    })
    .from(purchaseInvoiceReviews)
    .leftJoin(users, eq(users.id, purchaseInvoiceReviews.decidedBy))
    .where(eq(purchaseInvoiceReviews.purchaseOrderId, id))
    .orderBy(desc(purchaseInvoiceReviews.decidedAt))
    .limit(1);

  // Uren die via deze inkooporder op het project staan — om te tonen wat er is
  // geboekt zonder het formulier open te klappen.
  const urenPromise = db
    .select({ uren: sql<number>`coalesce(sum(${timeEntries.hours}), 0)::float8` })
    .from(timeEntries)
    .where(eq(timeEntries.purchaseOrderId, id));

  // Verdeling over projecten: de uren- en kostenregels die bij het goedkeuren
  // per werf zijn geboekt. Bestaan die, dan is de vraag "bij welk project hoort
  // deze factuur?" al beantwoord en tonen we het antwoord in plaats van het
  // koppel-formulier. Dezelfde bron als de projectkolom in het overzicht
  // (lib/inkoop-verdeling.ts), zodat de twee niet uit elkaar kunnen lopen.
  const verdelingPromise = verdelingVanInkoop(id);

  // Projecten om deze inkoop aan te koppelen (telt dan mee als materiaalkost).
  const projectsPromise = db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(eq(projects.status, "active"))
    .orderBy(asc(projects.name));

  // De ploeg, om een urenfactuur onder de juiste naam te boeken. De leverancier
  // op een werknemersfactuur ís de arbeider, dus we zoeken hem alvast op naam —
  // maar alleen als het geen gok is (precies één treffer).
  const workersPromise = db
    .select({ id: workers.id, name: workers.name, hourlyCostEur: workers.hourlyCostEur })
    .from(workers)
    .where(eq(workers.active, true))
    .orderBy(asc(workers.name));
  const [[keuring], [urenRij], verdeling, projectRijen, workerRows, aliassen] = await Promise.all([
    keuringPromise, urenPromise, verdelingPromise, projectsPromise, workersPromise, alleAliassen(),
  ]);

  // De namen die leveranciers zelf gebruiken meegeven aan de keuzelijst, met de
  // aliassen van déze leverancier eerst — die zijn hier het meest relevant.
  const termen = zoektermenPerProject(
    [...aliassen].sort((a, b) => Number(b.supplier === po.supplier) - Number(a.supplier === po.supplier)),
  );
  const projectRows = projectRijen.map((p) => ({ ...p, aliassen: termen.get(p.id) }));
  const geboekteUren = urenRij?.uren ? Number(urenRij.uren) : null;
  const workerOptions = workerRows.map((w) => ({
    id: w.id,
    name: w.name,
    hourlyCostEur: w.hourlyCostEur != null ? Number(w.hourlyCostEur) : null,
  }));
  const gevondenWorker = matchWorkerByName(po.supplier, workerOptions);

  const items = parsePoLineItems(po.items);
  const linkedIds = items.map((i) => i.productId).filter(Boolean) as string[];
  const linked = linkedIds.length
    ? await db
        .select({ id: products.id, name: products.name, stockQty: products.stockQty })
        .from(products)
        .where(inArray(products.id, linkedIds))
    : [];
  const stockById = new Map(linked.map((p) => [p.id, p.stockQty]));

  // Per losse regel een voorspelde volgende SKU (default prefix MS).
  const SKU_PREFIX = "MS";
  const hasUnlinked = items.some((it) => !it.productId);
  const existingSkus = hasUnlinked
    ? (
        await db
          .select({ sku: products.sku })
          .from(products)
          .where(and(isNotNull(products.sku), ilike(products.sku, `${SKU_PREFIX}%`)))
      ).map((r) => r.sku)
    : [];
  const predictedSkus: (string | null)[] = [];
  const reservedSkus = [...existingSkus];
  for (const it of items) {
    if (it.productId) {
      predictedSkus.push(null);
    } else {
      const next = nextSequentialSku(SKU_PREFIX, reservedSkus);
      predictedSkus.push(next);
      reservedSkus.push(next);
    }
  }

  // Resolve a private download URL only when a file is opened, not on every
  // page load and every project-link action's server rerender.
  const attachments = normalizePoAttachments(po.attachments).map((a) => ({
      ...a,
      url: `/api/inkooporders/${id}/bijlage?path=${encodeURIComponent(a.path)}`,
    }));

  const meta = PO_STATUS_META[po.status];
  const remove = deletePurchaseOrder.bind(null, id);
  const btwActie = zetInkoopBtw.bind(null, id);

  // Betaalstatus houden we hier bewust niet bij — die leeft in Holded
  // (keuze Nick 24-08-2026); inkoop is voor het project-overzicht.
  // Kosten/marges rekenen ex. btw; toon dat bedrag hier expliciet naast het totaal.
  const exVat = poExVat(po);

  const statusAction = ({ status, label, variant = "secondary" }: { status: Parameters<typeof setPurchaseOrderStatus>[1]; label: string; variant?: "primary" | "secondary" }) => portalWeek ? null : (
    <form action={setPurchaseOrderStatus.bind(null, id, status)}>
      <SubmitButton variant={variant} size="sm" pendingLabel={uiT("Bezig…")}>
        {label}
      </SubmitButton>
    </form>
  );

  return (
    <>
<TabsRoot defaultTab="order" ids={["order","projects","files","details"]} param="section">
      {(portalWeek ?? portalLump) && (() => { const p = (portalWeek ?? portalLump)!; return <p className="mb-3 text-sm">{p.holdedSyncStatus==="sent"?uiT("✓ Factuur staat in Holded"):p.holdedSyncError??uiT("Gaat automatisch als concept naar Holded.")}</p>; })()}
      {portalPdf && <a className="mb-4 inline-block text-accent underline" href={portalPdf.href} target="_blank" rel="noopener noreferrer">{uiT("Factuur uit urenportaal downloaden (PDF)")}</a>}
      <PageHeader
        title={
          <span className="flex items-center gap-2">
            {po.supplier}
            {po.kind === "invoice" && <Badge tone="neutral">{uiT("Factuur / bon")}</Badge>}
            <Badge tone={meta.tone}>{meta.label}</Badge>
          </span>
        }
        subtitle={
          <span>
            {po.reference ? uiT("Referentie {v0}", { v0: po.reference }) : ""}
            {keuring?.decidedAt && (
              <span className="text-muted">
                {po.reference ? " · " : ""}
                {keuring.status === "approved" || keuring.status === "superseded" ? uiT("goedgekeurd") : keuring.status} {uiT("door")}{" "}
                {keuring.door ?? keuring.doorEmail ?? uiT("onbekend")} {uiT("op")}{" "}
                {keuring.decidedAt.toLocaleDateString(uiDateLocale, { day: "numeric", month: "short", year: "numeric" })}
                {keuring.decidedVia === "mail" ? uiT(" (via de knop in de melding)") : ""}
              </span>
            )}
          </span>
        }
        actions={
          <>
            <LinkButton href="/inkooporders" variant="ghost">
              {uiT("← Overzicht")} </LinkButton>
            {!portalWeek && <LinkButton href={`/inkooporders/${id}/edit`} variant="secondary">
              {uiT("Bewerken")} </LinkButton>}
            {!portalWeek && po.kind === "invoice" && (
              <LinkButton href={`/inkooporders/${id}/holded`} variant={po.holdedId ? "ghost" : "primary"}>
                {po.holdedId ? uiT("In Holded ✓") : po.holdedPushStatus === "unknown" || po.holdedPushStatus === "posting" ? uiT("Holded: controleren") : uiT("Boek in Holded")}
              </LinkButton>
            )}
          </>
        }
      />
<TabsBar tabs={[{id:"order",label:uiT("Inkooporder")},{id:"projects",label:uiT("Projecten")},{id:"files",label:uiT("Bijlagen")},{id:"details",label:uiT("Status & gegevens")}]}/>

      <div className="space-y-5">
        {items.length === 0 ? (
          // Een factuur van een bouwer heeft vaak geen regels: alleen een
          // totaalbedrag op de PDF. Een lege tabel met kolomkoppen ziet eruit
          // alsof er iets stuk is; dit vertelt wat er aan de hand is.
          <TabPanel id="order"><Card>
            <CardHeader>
              <CardTitle>{uiT("Bedrag")}</CardTitle>
              <span className="text-xs text-muted">{uiT("geen regels op deze factuur — alleen een totaal")}</span>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <p className="text-3xl font-semibold tabular-nums">{formatMoney(po.total, po.currency)}</p>
                  <p className="text-sm text-muted">
                    {uiT("incl. btw ·")} {formatMoney(exVat.amount, po.currency)} {uiT("ex. btw")} {exVat.vatUnknown && <span className="ml-1 text-warning">{uiT("(btw niet uitgelezen)")}</span>}
                  </p>
                </div>
                {attachments.length > 0 && (
                  <p className="text-sm text-muted">{uiT("De regels staan op de bijlage hiernaast.")}</p>
                )}
              </div>
            </CardContent>
          </Card></TabPanel>
        ) : (
        <TabPanel id="order"><Card className="overflow-hidden">
          <Table>
            <THead>
              <tr>
                <Th>{uiT("Product")}</Th>
                <Th>SKU</Th>
                <Th className="text-right">{uiT("Aantal")}</Th>
                <Th className="text-right">{uiT("Stukprijs")}</Th>
                <Th className="text-right">{uiT("Regeltotaal")}</Th>
                <Th className="text-right">{uiT("Voorraad nu")}</Th>
              </tr>
            </THead>
            <TBody>
              {items.map((it, i) => {
                const predictedSku = predictedSkus[i];
                const makeProduct = createProductFromPoLine.bind(null, id, i);
                return (
                <Tr key={i}>
                  <Td className="font-medium">
                    {it.productId ? (
                      <Link href={`/products/${it.productId}/edit`} className="hover:underline">
                        {it.name}
                      </Link>
                    ) : (
                      <div className="space-y-1">
                        <span>{it.name}</span>
                        <form action={makeProduct}>
                          <button
                            className={buttonClass({ variant: "secondary", size: "sm" })}
                            title={uiT("Maak product met SKU {v0}", { v0: predictedSku ?? "" })}
                          >
                            {uiT("+ Maak product (")}{predictedSku})
                          </button>
                        </form>
                      </div>
                    )}
                    {it.note && <span className="block text-xs text-muted">{it.note}</span>}
                  </Td>
                  <Td className="text-muted">{it.sku ?? "—"}</Td>
                  <Td className="text-right tabular-nums">{Number(it.units).toLocaleString(uiDateLocale)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(it.unitPrice, po.currency)}</Td>
                  <Td className="text-right tabular-nums">{formatMoney(poLineTotal(it), po.currency)}</Td>
                  <Td className="text-right tabular-nums text-muted">
                    {it.productId && stockById.has(it.productId)
                      ? Number(stockById.get(it.productId) ?? 0).toLocaleString(uiDateLocale)
                      : "—"}
                  </Td>
                </Tr>
                );
              })}
              <Tr>
                <Td className="text-muted" colSpan={4}>
                  {uiT("Ex. btw")} {/* Staat de btw niet op de bon, dan is het hier in één keuze te
                      zeggen. Eerder wees deze regel naar Bewerken, maar daar
                      moest je het subtotaal zelf uitrekenen — en de al geboekte
                      werfregels bleven op het oude bedrag staan. */}
                  {exVat.vatUnknown && (
                    <form action={btwActie} className="mt-1.5 flex flex-wrap items-center gap-2">
                      <span className="text-xs text-warning">
                        {uiT("btw staat niet op de bon — kies wat erop zit:")} </span>
                      <Select name="btw" defaultValue="geen" className="h-8 w-auto py-0 text-xs">
                        {BTW_KEUZES.map((k) => (
                          <option key={k.key} value={k.key}>
                            {k.label}
                          </option>
                        ))}
                      </Select>
                      <SubmitButton size="sm" variant="secondary" pendingLabel={uiT("Bezig…")}>
                        {uiT("Vastleggen")} </SubmitButton>
                    </form>
                  )}
                </Td>
                <Td className="text-right tabular-nums text-muted">
                  {formatMoney(exVat.amount, po.currency)}
                </Td>
                <Td />
              </Tr>
              <Tr>
                <Td className="font-semibold" colSpan={4}>
                  {uiT("Totaal")}{" "}
                  <span className="text-xs font-normal text-muted">
                    {/* "incl. btw" beweren terwijl er 0 btw op staat is gewoon
                        onwaar; dan liever zeggen dat er geen btw op zit. */}
                    {Number(po.tax) > 0
                      ? uiT("incl. {v0} btw", { v0: formatMoney(po.tax, po.currency) })
                      : po.subtotal != null
                        ? uiT("geen btw")
                        : uiT("incl. btw")}
                  </span>
                </Td>
                <Td className="text-right font-semibold tabular-nums">
                  {formatMoney(po.total, po.currency)}
                </Td>
                <Td />
              </Tr>
            </TBody>
          </Table>
        </Card></TabPanel>
        )}

        {po.projectId == null && verdeling.length > 0 && !verdeelBewerken ? (
          <TabPanel id="projects"><Card>
            <CardHeader>
              <CardTitle>{uiT("Verdeeld over projecten")}</CardTitle>
              <span className="text-xs text-muted">
                {uiT("bij het goedkeuren per werf geboekt — de order zelf blijft bewust ongekoppeld, anders telt het bedrag dubbel")} </span>
            </CardHeader>
            <CardContent className="space-y-1.5 text-sm">
              {verdeling.map((r) => (
                <div key={`${r.soort}-${r.projectId}`} className="flex flex-wrap items-baseline justify-between gap-2 rounded-md border px-3 py-1.5">
                  <span>
                    {r.projectId ? (
                      <Link href={`/projects/${r.projectId}`} className="font-medium hover:underline">
                        {r.projectNaam ?? uiT("project")}
                      </Link>
                    ) : (
                      <span className="text-muted">{uiT("zonder project")}</span>
                    )}
                    <span className="ml-1.5 text-xs text-muted">
                      {r.soort === "uren" ? uiT("{v0} uur arbeid{v1}", { v0: r.uren ?? 0, v1: r.datum ? ` · ${r.datum}` : "" }) : uiT("materiaal")}
                    </span>
                  </span>
                  <span className="tabular-nums font-medium">{formatMoney(r.bedrag, "EUR")}</span>
                </div>
              ))}
              <div className="flex items-baseline justify-between px-3 pt-1 text-sm font-semibold">
                <span>{uiT("Samen")}</span>
                <span className="tabular-nums">{formatMoney(verdeling.reduce((s, r) => s + (r.bedrag ?? 0), 0), "EUR")}</span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <p className="text-xs text-muted">
                  {uiT("Klopt een bedrag of datum niet? Pas de regel aan op het project zelf (kaart Uren / arbeid of Kosten) — daar staan ze als losse regels met deze inkooporder als bron.")} </p>
                <LinkButton href={`/inkooporders/${id}?verdeel=1`} size="sm" variant="secondary">
                  {uiT("Verdeling aanpassen")} </LinkButton>
              </div>
            </CardContent>
          </Card></TabPanel>
        ) : (
        <TabPanel id="projects"><Card>
          <CardHeader>
            <CardTitle>{uiT("Bij welk project hoort deze factuur?")}</CardTitle>
            <span className="text-xs text-muted">
              {uiT("bepaalt waar de kosten landen — materiaal telt als inkoop, uren als arbeid")} </span>
          </CardHeader>
          <CardContent>
            {portalWeek ? <p className="text-sm">Deze factuur is gekoppeld aan de goedgekeurde weekstaat. <Link className="text-accent underline" href={`/projects/${po.projectId}#uren`}>Weekstaat bekijken</Link></p> : <PurchaseProjectLink
              projects={projectRows}
              workers={workerOptions}
              defaultWorkerId={gevondenWorker?.id ?? null}
              amountExVat={poExVatAssumingSpanishVat(po).amount}
              current={{
                projectId: po.projectId,
                projectName: projectRows.find((p) => p.id === po.projectId)?.name ?? null,
                countAsLabor: po.countAsLabor,
                hours: geboekteUren,
              }}
              suggestion={
                po.suggestedKind || po.suggestedProjectId
                  ? {
                      projectId: po.suggestedProjectId,
                      projectName: projectRows.find((p) => p.id === po.suggestedProjectId)?.name ?? null,
                      kind: (po.suggestedKind as "labor" | "material" | null) ?? null,
                      hours: po.suggestedHours != null ? Number(po.suggestedHours) : null,
                    }
                  : null
              }
              linkAsMaterial={setPurchaseOrderProject.bind(null, id)}
              linkAsHours={linkPurchaseOrderAsHours.bind(null, id)}
              verdeel={verdeelPurchaseOrder.bind(null, id)}
              initialSplit={
                verdeelBewerken
                  ? verdeling.map((r) => ({
                      projectId: r.projectId,
                      hours: r.uren,
                      amount: Math.round(r.bedrag * 100) / 100,
                    }))
                  : undefined
              }
            />}
          </CardContent>
        </Card></TabPanel>
        )}

        <div className="space-y-5">
          <TabPanel id="details"><Card>
            <CardHeader>
              <CardTitle>{uiT("Gegevens")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <Row label={uiT("Leverancier")} value={po.supplier} />
              <Row label={uiT("Referentie")} value={po.reference ?? "—"} />
              <Row label={uiT("Besteld")} value={fmtDate(po.orderDate, uiDateLocale)} />
              <Row label={uiT("Verwacht binnen")} value={fmtDate(po.expectedDate, uiDateLocale)} />
              <Row label={uiT("Valuta")} value={po.currency} />
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted">{uiT("Betaald")}</span>
                <span className="flex gap-1">
                  {(["cash", "invoice"] as const).map((m) => (
                    <form key={m} action={setPurchaseOrderPaymentMethod.bind(null, id, m)}>
                      <button
                        type="submit"
                        aria-pressed={po.paymentMethod === m}
                        className={`rounded-md border px-2 py-0.5 text-xs ${po.paymentMethod === m ? "border-accent bg-accent/10 font-medium text-accent" : "text-muted hover:bg-surface"}`}
                      >
                        {m === "cash" ? uiT("Contant") : uiT("Per factuur")}
                      </button>
                    </form>
                  ))}
                </span>
              </div>
              <Row label={uiT("Voorraad bijgewerkt")} value={po.stockAppliedAt ? fmtDate(po.stockAppliedAt, uiDateLocale) : "Nee"} />
              {po.notes && <p className="whitespace-pre-line border-t pt-2 text-muted">{po.notes}</p>}
            </CardContent>
          </Card></TabPanel>

          {(attachments.length > 0 || portalPdf) && (
            <TabPanel id="files"><Card>
              <CardHeader>
                <CardTitle>{uiT("Bijlagen")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-1.5 text-sm">
                {portalPdf && (
                  <div className="flex items-center justify-between gap-2">
                    <a href={portalPdf.href} target="_blank" rel="noopener noreferrer" className="truncate text-accent hover:underline">{portalPdf.name}</a>
                  </div>
                )}
                {attachments.map((a) => (
                  <div key={a.path} className="flex items-center justify-between gap-2">
                    {a.url ? (
                      <a href={a.url} target="_blank" rel="noopener noreferrer" className="truncate text-accent hover:underline">
                        {a.name}
                      </a>
                    ) : (
                      <span className="truncate text-muted">{a.name}</span>
                    )}
                    {a.size != null && (
                      <span className="shrink-0 text-xs text-muted">{Math.round(a.size / 1024)} {uiT("kB")}</span>
                    )}
                  </div>
                ))}
                {attachments.some((a) => /\.(xlsx|xls|xlsm)$/i.test(a.name)) && (
                  <form action={regeneratePurchaseOrderPdfs.bind(null, id)} className="pt-1.5">
                    <button className={buttonClass({ variant: "secondary", size: "sm" })}>
                      {uiT("Nette PDF (opnieuw) maken")} </button>
                  </form>
                )}
              </CardContent>
            </Card></TabPanel>
          )}

          <TabPanel id="details"><Card>
            <CardHeader>
              <CardTitle>{uiT("Status")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {po.status !== "ordered" && statusAction({ status: "ordered", label: uiT("Besteld") })}
                {po.status !== "in_transit" && statusAction({ status: "in_transit", label: uiT("Onderweg") })}
                {po.status !== "received" && (
                  statusAction({ status: "received", label: uiT("Ontvangen + voorraad bij"), variant: "primary" })
                )}
                {po.status !== "cancelled" && statusAction({ status: "cancelled", label: uiT("Annuleren") })}
              </div>
              {!po.stockAppliedAt && (
                <p className="text-xs text-muted">
                  {uiT("Bij ‘Ontvangen’ worden de aantallen van gekoppelde producten bij de voorraad opgeteld.")} </p>
              )}
            </CardContent>
          </Card></TabPanel>

          <TabPanel id="details"><Card>
            <CardContent className="pt-5">
              {!portalWeek && <form action={remove}>
                <ConfirmSubmit
                  message={uiT("Inkooporder {v0} definitief verwijderen?", { v0: po.supplier })}
                  className="rounded-md px-3 py-2 text-sm font-medium text-danger transition-colors hover:bg-danger/10"
                >
                  {uiT("Bestelling verwijderen")} </ConfirmSubmit>
              </form>}
            </CardContent>
          </Card></TabPanel>
        </div>
      </div>

</TabsRoot>
</>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}
