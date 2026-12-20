"use server";

import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";

import { requireModule } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { activities, contacts, type DocumentLineItem } from "@/lib/db/schema";
import { insertNumberedDocument } from "@/lib/doc-number";
import { computeTotals } from "@/lib/documents";
import { calculate, sizeLabel, splitModel, unitCost, werkelijkeMarge, type Levering, type RegelInvoer } from "@/lib/flex-surfaces/calc";
import { loadFlexKosten } from "@/lib/flex-surfaces/kosten";
import { FLEX_PRIJSLIJST_DATUM } from "@/lib/flex-surfaces/prijslijst";

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type FlexQuoteState = { error?: string } | undefined;

/**
 * Maakt van de calculator een gewone CRM-offerte (concept) met de vaste
 * Flex-Surfaces-prijzen. Versturen, accepteren en factureren gaan daarna via de
 * normale offerteflow; de PDF krijgt automatisch de Flex-Surfaces-opmaak.
 * Raakt de catalogus en onze voorraad niet: regels hebben bewust geen productId.
 */
export async function createFlexQuote(_prev: FlexQuoteState, formData: FormData): Promise<FlexQuoteState> {
  const user = await requireModule("verkoop");

  const contactId = String(formData.get("contactId") ?? "").trim();
  if (!contactId) return { error: "Kies eerst een klant." };
  const contact = await db.query.contacts.findFirst({
    where: eq(contacts.id, contactId),
    columns: { id: true, name: true, companyId: true },
  });
  if (!contact) return { error: "Die klant bestaat niet (meer)." };

  const delivery: Levering = formData.get("delivery") === "fob" ? "fob" : "port";
  const port = String(formData.get("port") ?? "").trim().slice(0, 80);
  if (delivery === "port" && !port) return { error: "Vul de haven in (bv. Valencia, Spain)." };

  let invoer: RegelInvoer[] = [];
  try {
    const raw = JSON.parse(String(formData.get("lines") ?? "[]"));
    if (Array.isArray(raw)) {
      invoer = raw.map((r) => ({
        key: String(r?.key ?? ""),
        panels: Math.floor(Number(r?.panels) || 0),
        price: r?.price === "" || r?.price == null ? null : Number(r.price),
      }));
    }
  } catch {
    return { error: "De regels konden niet gelezen worden." };
  }

  const kosten = await loadFlexKosten();
  const uitkomst = calculate(invoer, delivery, kosten);
  if (!uitkomst.lines.length) return { error: "Voeg minstens één paneel met een aantal toe." };
  if (uitkomst.onRequest.length) {
    return { error: `Geen vaste prijs ("on request") voor ${uitkomst.onRequest.join(", ")} — vul daar zelf een prijs in.` };
  }

  const leveringTekst = delivery === "fob" ? "FOB China" : `sea freight to the port of ${port}`;
  const items: DocumentLineItem[] = uitkomst.lines.map((l) => {
    const { collection, colour } = splitModel(l.variant.model);
    const cost = unitCost(l.variant, delivery, kosten);
    return {
      name: colour ? `${collection} — ${colour}` : collection,
      description: `${l.variant.ref} · ${sizeLabel(l.variant)} mm · ${leveringTekst}`,
      units: l.panels,
      price: l.unitPrice!,
      taxRate: 21,
      category: "materiaal",
      costEur: cost != null ? round2(cost) : undefined,
      flex: {
        ref: l.variant.ref,
        lengthMm: l.variant.lengthMm,
        widthMm: l.variant.widthMm,
        delivery,
        ...(delivery === "port" ? { port } : {}),
      },
    };
  });

  const totals = computeTotals(items);
  const today = new Date();
  const geldig = new Date(today.getTime() + 30 * 86_400_000);
  const notes = String(formData.get("notes") ?? "").trim().slice(0, 4000) || null;
  // Intern: echte vracht (optioneel) → echte marge in de notitie. Klantprijs blijft gelijk.
  const vrachtRaw = String(formData.get("actualFreightEur") ?? "").trim();
  const vracht = vrachtRaw ? Number(vrachtRaw) : NaN;
  const echt = Number.isFinite(vracht) && vracht >= 0 ? werkelijkeMarge(uitkomst, kosten, vracht) : null;

  const { id, docNumber } = await insertNumberedDocument("estimate", {
    kind: "estimate",
    status: "draft",
    title: `Flex-Surfaces — ${delivery === "fob" ? "FOB China" : `to ${port.split(",")[0]}`}`,
    contactId: contact.id,
    companyId: contact.companyId ?? null,
    issueDate: today.toISOString().slice(0, 10),
    dueDate: geldig.toISOString().slice(0, 10),
    currency: "EUR",
    subtotalEur: totals.subtotal.toFixed(2),
    taxEur: totals.tax.toFixed(2),
    totalEur: totals.total.toFixed(2),
    items,
    notes,
  });

  await db.insert(activities).values({
    type: "note",
    subject: `Offerte ${docNumber} gemaakt met de Flex-Surfaces-calculator`,
    body: `${uitkomst.lines.length} regel(s) · ${leveringTekst} · prijslijst ${FLEX_PRIJSLIJST_DATUM} · verkoop € ${uitkomst.total.toFixed(2)} · ${uitkomst.totalCost != null && uitkomst.grossProfit != null ? `kostprijs € ${uitkomst.totalCost.toFixed(2)} · brutowinst € ${uitkomst.grossProfit.toFixed(2)}` : "kostprijs onbekend"}${
      uitkomst.lines.some((l) => l.belowTarget) ? " · LET OP: prijs onder de doelmarge" : ""
    }${delivery === "port" ? " (kostprijs incl. 40% buffer)" : ""}${
      echt
        ? `\nMet echte vracht € ${vracht.toFixed(2)}: kostprijs € ${echt.cost.toFixed(2)} · brutowinst € ${echt.grossProfit.toFixed(2)}${echt.margin != null ? ` · marge ${(echt.margin * 100).toFixed(1)}%` : ""}`
        : ""
    }`,
    contactId: contact.id,
    documentId: id,
    authorId: user.id,
  });

  redirect(`/documents/${id}`);
}
