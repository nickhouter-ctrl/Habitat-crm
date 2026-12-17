/** Server-side opvolgend documentnummer (gapless, per soort + jaar). */
import "server-only";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db";
import { documents } from "@/lib/db/schema";
import { DOC_KIND_PREFIX, type DocKind } from "@/lib/documents";

/**
 * Volgende documentnummer voor `kind`, bv. "FAC-2026-0011".
 *
 * Neemt het HOOGSTE bestaande volgnummer met exact dit prefix (bv. FAC-2026-)
 * en telt er 1 bij op. Tellen-op-aantal werkte niet: dat telde ook vreemd
 * genummerde documenten mee (bv. uit Holded geïmporteerde facturen `F2600xx`),
 * waardoor de teller ver vooruit sprong en er gaten ontstonden.
 *
 * LET OP: dit is alleen voor een *voorbeeld*-nummer in het formulier. Het echte,
 * gegarandeerd-unieke nummer wordt bij het opslaan toegekend door
 * `insertNumberedDocument` — twee tabbladen of een dubbelklik zouden hier anders
 * hetzelfde nummer kunnen lezen.
 */
export async function nextDocNumber(kind: DocKind, year = new Date().getFullYear()): Promise<string> {
  const prefix = `${DOC_KIND_PREFIX[kind]}-${year}-`;
  const next = await nextSeq(db, kind, year, prefix);
  return `${prefix}${String(next).padStart(4, "0")}`;
}

/**
 * Startpunt van een reeks, per soort en jaar. Creditnota's kregen tot 17-12-2026
 * het nummer van hun factuur (FAC-2026-0030 → CN-2026-0030); daarna een eigen
 * doorlopende reeks die op verzoek bij CN-2026-0032 begint. Oude, afgeleide
 * nummers boven het startpunt (bv. CN-2026-0038, -0042) worden overgeslagen.
 */
export const DOC_SEQ_START: Partial<Record<DocKind, Record<number, number>>> = {
  creditnote: { 2026: 32 },
};

/**
 * Volgend volgnummer. Zonder startpunt: hoogste + 1. Met startpunt: het eerste
 * vrije nummer vanaf het startpunt (zo lopen we om oude nummers heen).
 */
async function nextSeq(
  conn: Pick<typeof db, "select">,
  kind: DocKind,
  year: number,
  prefix: string,
): Promise<number> {
  const start = DOC_SEQ_START[kind]?.[year];
  if (!start) return (await maxSeqForPrefix(conn, prefix)) + 1;
  const rows = await conn
    .select({ seq: sql<number>`(regexp_replace(${documents.docNumber}, '^.*-', ''))::int` })
    .from(documents)
    .where(sql`${documents.docNumber} ~ ${`^${prefix}[0-9]+$`}`);
  return firstFreeFrom(start, rows.map(r => Number(r.seq)));
}

/** Eerste nummer ≥ start dat nog niet in `taken` zit. */
export function firstFreeFrom(start: number, taken: Iterable<number>): number {
  const set = new Set(taken);
  let n = start;
  while (set.has(n)) n++;
  return n;
}

/** Hoogste bestaande volgnummer met exact dit prefix (0 als er nog geen is). */
async function maxSeqForPrefix(
  conn: Pick<typeof db, "select">,
  prefix: string,
): Promise<number> {
  const [row] = await conn
    .select({
      maxSeq: sql<number>`coalesce(max((regexp_replace(${documents.docNumber}, '^.*-', ''))::int), 0)`,
    })
    .from(documents)
    .where(sql`${documents.docNumber} ~ ${`^${prefix}[0-9]+$`}`);
  return row?.maxSeq ?? 0;
}

/** Of een nummer al ons eigen automatische patroon volgt (PREFIX-JAAR-1234). */
function isAutoNumber(docNumber: string | null | undefined, prefix: string): boolean {
  return !docNumber || new RegExp(`^${prefix}[0-9]+$`).test(docNumber);
}

type DocumentInsert = typeof documents.$inferInsert;

/**
 * Voeg een document in met een gegarandeerd uniek, opvolgend nummer — race-vrij.
 *
 * Een transactie-brede advisory-lock (per soort + jaar) serialiseert het uitgeven
 * van het nummer én de insert, zodat twee gelijktijdige verzoeken (dubbelklik, twee
 * tabbladen) nooit hetzelfde nummer krijgen. De lock wordt bij commit losgelaten;
 * `pg_advisory_xact_lock` is transactie-gebonden en werkt dus ook via de Supabase
 * transaction-pooler.
 *
 * Geef in `values.docNumber` een *handmatig* nummer mee (afwijkend van ons
 * automatische patroon) om dat te behouden; een leeg of automatisch nummer wordt
 * altijd vers toegekend.
 */
export async function insertNumberedDocument(
  kind: DocKind,
  values: Omit<DocumentInsert, "docNumber"> & { docNumber?: string | null },
  year = new Date().getFullYear(),
  onInserted?: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], document: { id: string; docNumber: string }) => Promise<void>,
): Promise<{ id: string; docNumber: string }> {
  return db.transaction(tx => insertNumberedDocumentInTransaction(tx, kind, values, year, onInserted));
}

/** Use the same numbering lock when a document and related corrections must commit together. */
export async function insertNumberedDocumentInTransaction(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  kind: DocKind,
  values: Omit<DocumentInsert, "docNumber"> & { docNumber?: string | null },
  year = new Date().getFullYear(),
  onInserted?: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0], document: { id: string; docNumber: string }) => Promise<void>,
): Promise<{ id: string; docNumber: string }> {
  const prefix = `${DOC_KIND_PREFIX[kind]}-${year}-`;
  const custom = isAutoNumber(values.docNumber, prefix) ? null : values.docNumber!.trim();

    // Serialiseer nummer-uitgifte per soort+jaar over alle connecties heen.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${prefix}))`);
    // Callers may supply a stable request-scoped id. Retries then return the
    // same document, including after a lost HTTP response.
    if (values.id) {
      const [existing] = await tx.select({id:documents.id,docNumber:documents.docNumber}).from(documents).where(eq(documents.id,values.id));
      if (existing?.docNumber) return {id:existing.id,docNumber:existing.docNumber};
    }
    const docNumber = custom ?? `${prefix}${String(await nextSeq(tx, kind, year, prefix)).padStart(4, "0")}`;
    const [row] = await tx
      .insert(documents)
      .values({ ...values, docNumber })
      .returning({ id: documents.id });
    if (onInserted) await onInserted(tx, {id:row.id,docNumber});
    return { id: row.id, docNumber };
}
