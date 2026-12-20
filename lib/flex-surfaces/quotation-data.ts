/**
 * Bouwt de Flex-Surfaces-offerte-PDF op uit een gewone CRM-offerte. Een offerte
 * is "Flex-Surfaces" zodra er een regel met `flex`-kenmerk op staat (gemaakt door
 * de Flex-Surfaces-calculator). Productfoto en adviesprijs komen uit de catalogus
 * en worden alleen gelezen.
 */
import "server-only";
import { inArray } from "drizzle-orm";

import { COMPANY } from "@/lib/company";
import { db } from "@/lib/db";
import { products, type DocumentLineItem } from "@/lib/db/schema";
import { lineNet } from "@/lib/documents";

import { findVariant, splitModel } from "./calc";
import type { FlexQuotationInput, FlexQuotationLine } from "./quotation-pdf";

export function isFlexDocument(kind: string, items: readonly DocumentLineItem[]): boolean {
  // Alleen de offerte zelf: proforma en factuur houden de gewone opmaak met alle bedrijfsgegevens.
  return kind === "estimate" && items.some((it) => !!it.flex);
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** Adviesprijs uit de catalogus voor deze maat (beide oriëntaties), of null.
 * Ongerond: ex btw 289,2149 → €289,21 en incl. btw €349,95, zoals de catalogus. */
function rrpFor(
  p: { priceEur: string | null; widthMm: string | null; heightMm: string | null; additionalSizes: { label?: string; priceEur?: number | null }[] | null },
  lengthMm: number,
  widthMm: number,
): number | null {
  const a = Number(p.widthMm), b = Number(p.heightMm);
  const zelfde = (x: number, y: number) => (x === lengthMm && y === widthMm) || (x === widthMm && y === lengthMm);
  if (zelfde(a, b) && Number(p.priceEur) > 0) return Number(p.priceEur);
  for (const sz of p.additionalSizes ?? []) {
    const m = (sz.label ?? "").match(/(\d+)\s*[*x×]\s*(\d+)/i);
    if (m && zelfde(Number(m[1]), Number(m[2])) && Number(sz.priceEur) > 0) return Number(sz.priceEur);
  }
  return null;
}

async function fetchImage(url: string | null): Promise<FlexQuotationLine["imageUrl"]> {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "";
    const format = type.includes("png") ? "png" : type.includes("jpeg") || type.includes("jpg") ? "jpg" : null;
    if (!format) return null;
    return { data: Buffer.from(await res.arrayBuffer()), format };
  } catch {
    return null;
  }
}

export type FlexDocSource = {
  docNumber: string | null;
  issueDate: string | Date | null;
  dueDate: string | Date | null;
  items: DocumentLineItem[];
  subtotalEur: string | number;
  taxEur: string | number;
  totalEur: string | number;
  notes: string | null;
  vatReverseCharge?: boolean;
  contactName?: string | null;
  companyName?: string | null;
  contactAddressLine?: string | null;
  contactAddressRegion?: string | null;
  contactVat?: string | null;
};

export async function buildFlexQuotationInput(doc: FlexDocSource): Promise<FlexQuotationInput> {
  const flexItems = doc.items.filter((it) => it.flex);
  const refs = [...new Set(flexItems.map((it) => it.flex!.ref))];
  const rows = refs.length
    ? await db
        .select({
          sku: products.sku,
          imageUrl: products.imageUrl,
          priceEur: products.priceEur,
          widthMm: products.widthMm,
          heightMm: products.heightMm,
          thicknessMm: products.thicknessMm,
          additionalSizes: products.additionalSizes,
        })
        .from(products)
        .where(inArray(products.sku, refs))
    : [];
  const bySku = new Map(rows.map((r) => [r.sku, r]));
  const images = new Map<string, FlexQuotationLine["imageUrl"]>();
  await Promise.all(refs.map(async (r) => images.set(r, await fetchImage(bySku.get(r)?.imageUrl ?? null))));

  const lines: FlexQuotationLine[] = flexItems.map((it) => {
    const f = it.flex!;
    const v = findVariant(`${f.ref}|${f.lengthMm}x${f.widthMm}`);
    const { collection, colour } = splitModel(v?.model ?? it.name);
    const p = bySku.get(f.ref);
    const panels = Number(it.units) || 0;
    const total = lineNet(it);
    const thick = p?.thicknessMm ? Number(p.thicknessMm) : null;
    return {
      ref: f.ref,
      collection,
      colour,
      size: `${f.lengthMm} × ${f.widthMm}`,
      m2PerPanel: (f.lengthMm * f.widthMm) / 1_000_000,
      panels,
      unitPrice: panels ? round2(total / panels) : 0,
      lineTotal: total,
      imageUrl: images.get(f.ref) ?? null,
      rrpEx: p ? rrpFor(p, f.lengthMm, f.widthMm) : null,
      thickness: thick && thick > 0 ? `${thick} mm` : null,
    };
  });

  const otherLines = doc.items
    .filter((it) => !it.flex)
    .map((it) => {
      const units = Number(it.units) || 0;
      const total = lineNet(it);
      return { name: it.name, description: it.description ?? null, units, unitPrice: units ? round2(total / units) : 0, lineTotal: total };
    });

  const first = flexItems[0]?.flex;
  return {
    docNumber: doc.docNumber,
    issueDate: doc.issueDate,
    validUntil: doc.dueDate,
    delivery: first?.delivery ?? "port",
    port: first?.delivery === "port" ? (first.port ?? "Valencia, Spain") : null,
    customer: {
      company: doc.companyName ?? null,
      name: doc.contactName ?? null,
      addressLine: doc.contactAddressLine ?? null,
      region: doc.contactAddressRegion ?? null,
      vat: doc.contactVat ?? null,
    },
    seller: {
      name: COMPANY.legalName,
      lines: [COMPANY.addressStreet, COMPANY.addressRegion, `CIF ${COMPANY.vatNumber}`, COMPANY.email],
    },
    lines,
    otherLines,
    subtotal: Number(doc.subtotalEur) || 0,
    tax: Number(doc.taxEur) || 0,
    total: Number(doc.totalEur) || 0,
    vatReverseCharge: !!doc.vatReverseCharge,
    notes: doc.notes?.trim() || null,
  };
}
