/**
 * Property photo storage — Supabase Storage (public bucket `property-images`).
 * Server-only: uses the service-role key. Public URLs are stored on `properties.images`.
 */
import { createClient } from "@supabase/supabase-js";
import { findWebsiteBrochure } from "@/lib/brochure-links";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BUCKET = process.env.SUPABASE_STORAGE_BUCKET ?? "property-images";

const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp", "image/avif"]);
const MAX_BYTES = 25 * 1024 * 1024;
const EXT_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/avif": "avif",
};

function supabase() {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    throw new Error(
      "SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY zijn niet ingesteld (zie .env.example).",
    );
  }
  return createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
}

function extensionFor(file: File): string {
  const dot = file.name.lastIndexOf(".");
  if (dot !== -1 && dot < file.name.length - 1) {
    return file.name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  }
  return EXT_BY_MIME[file.type] ?? "bin";
}

/** Upload one image for a property; returns its public URL. */
export async function uploadPropertyImage(propertyId: string, file: File): Promise<string> {
  if (!file || file.size === 0) throw new Error("Leeg bestand.");
  if (!IMAGE_MIME.has(file.type)) {
    throw new Error(`Niet-ondersteund bestandstype (${file.type || "onbekend"}). Gebruik JPG, PNG, WebP of AVIF.`);
  }
  if (file.size > MAX_BYTES) throw new Error("Bestand te groot (max 25 MB).");

  const path = `${propertyId}/${crypto.randomUUID()}.${extensionFor(file)}`;
  const { error } = await supabase()
    .storage.from(BUCKET)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(`Upload mislukt: ${error.message}`);

  const { data } = supabase().storage.from(BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

/** Best-effort delete of an image we previously uploaded (no-op for foreign URLs). */
export async function deletePropertyImageByUrl(url: string): Promise<void> {
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const idx = url.indexOf(marker);
  if (idx === -1) return;
  const path = decodeURIComponent(url.slice(idx + marker.length));
  if (!path) return;
  await supabase().storage.from(BUCKET).remove([path]);
}

/* ------------------------------------------------------------- product photos */
/* Publieke bucket — productfoto's verschijnen op de website.                   */

const PRODUCT_BUCKET = process.env.SUPABASE_PRODUCT_BUCKET ?? "product-images";

async function ensureProductBucket() {
  const sb = supabase();
  const { data } = await sb.storage.getBucket(PRODUCT_BUCKET);
  if (data) return;
  await sb.storage.createBucket(PRODUCT_BUCKET, { public: true });
}

/**
 * Upload een beeld naar de publieke productbucket onder een eigen mapje.
 * Gedeeld door productfoto's, uitvoeringsfoto's (kleur!) en merklogo's, zodat
 * ze allemaal dezelfde controles en dezelfde publieke URL-vorm krijgen.
 */
async function uploadNaarProductBucket(
  prefix: string,
  file: File,
  toegestaan: ReadonlySet<string>,
): Promise<string> {
  if (!file || file.size === 0) throw new Error("Leeg bestand.");
  if (!toegestaan.has(file.type)) {
    throw new Error(
      `Niet-ondersteund bestandstype (${file.type || "onbekend"}). Gebruik ${
        toegestaan.has("image/svg+xml") ? "SVG, JPG, PNG, WebP of AVIF" : "JPG, PNG, WebP of AVIF"
      }.`,
    );
  }
  if (file.size > MAX_BYTES) throw new Error("Bestand te groot (max 25 MB).");

  await ensureProductBucket();
  const ext = file.type === "image/svg+xml" ? "svg" : extensionFor(file);
  const path = `${prefix}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase()
    .storage.from(PRODUCT_BUCKET)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (error) throw new Error(`Upload mislukt: ${error.message}`);
  const { data } = supabase().storage.from(PRODUCT_BUCKET).getPublicUrl(path);
  return data.publicUrl;
}

/** Upload één foto voor een product; geeft een publieke URL terug. */
export async function uploadProductImage(productId: string, file: File): Promise<string> {
  return uploadNaarProductBucket(productId, file, IMAGE_MIME);
}

/** Foto van één uitvoering (bv. de gunmetal-versie van een kraan). */
export async function uploadVariantImage(variantId: string, file: File): Promise<string> {
  return uploadNaarProductBucket(`variants/${variantId}`, file, IMAGE_MIME);
}

/** Merklogo's mogen ook SVG zijn — zo levert een fabrikant ze meestal aan. */
const LOGO_MIME = new Set([...IMAGE_MIME, "image/svg+xml"]);

export async function uploadBrandLogo(brandId: string, file: File): Promise<string> {
  return uploadNaarProductBucket(`brands/${brandId}`, file, LOGO_MIME);
}

/** Werkt voor alles wat via de productbucket is geüpload (foto, logo, uitvoering). */
export const deleteBrandLogoByUrl = deleteProductImageByUrl;

export async function deleteProductImageByUrl(url: string): Promise<void> {
  const marker = `/storage/v1/object/public/${PRODUCT_BUCKET}/`;
  const idx = url.indexOf(marker);
  if (idx === -1) return;
  const path = decodeURIComponent(url.slice(idx + marker.length));
  if (!path) return;
  try {
    await supabase().storage.from(PRODUCT_BUCKET).remove([path]);
  } catch {
    /* best effort */
  }
}

/** Haal de bytes op die in deze publieke Supabase-URL staan (voor GitHub-push). */
export async function fetchProductImageBytes(url: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") ?? "application/octet-stream";
    const buf = new Uint8Array(await res.arrayBuffer());
    return { bytes: buf, contentType };
  } catch {
    return null;
  }
}

/* ----------------------------------------- purchase-order source documents */
/* Private bucket — proforma invoices contain bank details, so never public.   */

const PO_BUCKET = process.env.SUPABASE_PO_BUCKET ?? "purchase-order-files";
const PO_DOC_MIME = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
]);

async function ensurePoBucket() {
  const sb = supabase();
  const { data } = await sb.storage.getBucket(PO_BUCKET);
  if (data) return;
  await sb.storage.createBucket(PO_BUCKET, { public: false });
}

function safeName(name: string): string {
  return name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "bestand";
}

/** Upload one source document for a purchase order; returns storage metadata. */
export async function uploadPurchaseOrderFile(
  file: File,
): Promise<{ name: string; path: string; size: number }> {
  if (!file || file.size === 0) throw new Error("Leeg bestand.");
  if (file.type && !PO_DOC_MIME.has(file.type)) {
    throw new Error(`Niet-ondersteund bestandstype (${file.type}). Gebruik PDF, een afbeelding of Excel.`);
  }
  if (file.size > MAX_BYTES) throw new Error("Bestand te groot (max 25 MB).");

  await ensurePoBucket();
  const path = `${crypto.randomUUID()}-${safeName(file.name)}`;
  const { error } = await supabase()
    .storage.from(PO_BUCKET)
    .upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
  if (error) throw new Error(`Upload mislukt: ${error.message}`);
  return { name: file.name, path, size: file.size };
}

/** Short-lived signed download URL for a stored purchase-order file. */
export async function purchaseOrderFileUrl(path: string, expiresInSec = 3600): Promise<string | null> {
  try {
    const { data, error } = await supabase()
      .storage.from(PO_BUCKET)
      .createSignedUrl(path, expiresInSec);
    if (error) return null;
    return data?.signedUrl ?? null;
  } catch {
    return null;
  }
}

export async function deletePurchaseOrderFile(path: string): Promise<void> {
  if (!path) return;
  try {
    await supabase().storage.from(PO_BUCKET).remove([path]);
  } catch {
    /* best effort */
  }
}

/* Documentbijlagen (bv. kozijn-tekeningen) — zelfde private bucket, eigen prefix. */

/** Upload een bijlage voor een offerte/factuur; returnt storage-metadata. */
export async function uploadDocumentFile(
  documentId: string,
  file: File,
): Promise<{ name: string; path: string; size: number; contentType: string; uploadedAt: string }> {
  if (!file || file.size === 0) throw new Error("Leeg bestand.");
  if (file.type && !PO_DOC_MIME.has(file.type)) {
    throw new Error(`Niet-ondersteund bestandstype (${file.type}). Gebruik PDF of een afbeelding.`);
  }
  if (file.size > MAX_BYTES) throw new Error("Bestand te groot (max 25 MB).");
  await ensurePoBucket();
  const path = `documents/${documentId}/${crypto.randomUUID()}-${safeName(file.name)}`;
  const { error } = await supabase()
    .storage.from(PO_BUCKET)
    .upload(path, file, { contentType: file.type || "application/octet-stream", upsert: false });
  if (error) throw new Error(`Upload mislukt: ${error.message}`);
  return {
    name: file.name,
    path,
    size: file.size,
    contentType: file.type || "application/octet-stream",
    uploadedAt: new Date().toISOString(),
  };
}

/**
 * Server-side gegenereerde bytes opslaan (de getekende overeenkomst). Zelfde
 * private bucket en prefix als `uploadDocumentFile`, maar zonder `File` — die
 * bestaat hier niet, de PDF komt uit `renderDocumentPdf`.
 */
export async function uploadDocumentBytes(
  documentId: string,
  name: string,
  bytes: Buffer | Uint8Array,
  contentType = "application/pdf",
): Promise<{ name: string; path: string; size: number; contentType: string; uploadedAt: string }> {
  if (!bytes || bytes.byteLength === 0) throw new Error("Leeg bestand.");
  if (bytes.byteLength > MAX_BYTES) throw new Error("Bestand te groot (max 25 MB).");
  await ensurePoBucket();
  const path = `documents/${documentId}/${crypto.randomUUID()}-${safeName(name)}`;
  const body = bytes instanceof Buffer ? new Uint8Array(bytes) : bytes;
  const { error } = await supabase()
    .storage.from(PO_BUCKET)
    .upload(path, body, { contentType, upsert: false });
  if (error) throw new Error(`Upload mislukt: ${error.message}`);
  return { name, path, size: bytes.byteLength, contentType, uploadedAt: new Date().toISOString() };
}

/** Short-lived signed download URL voor een documentbijlage. */
export async function documentFileUrl(path: string, expiresInSec = 3600): Promise<string | null> {
  return purchaseOrderFileUrl(path, expiresInSec);
}

/**
 * Sla een gegenereerde brochure-PDF op (vast pad per bestandsnaam, overschrijft
 * de vorige versie) en geef een signed download-URL terug. Nodig omdat de
 * volledige-collectie-PDF (20+ MB) te groot is om direct als function-response
 * te serveren — de route redirect naar deze URL.
 */
export async function uploadBrochurePdf(filename: string, bytes: Uint8Array): Promise<string> {
  if (!bytes || bytes.byteLength === 0) throw new Error("Lege PDF.");
  await ensurePoBucket();
  const path = `brochures/${safeName(filename)}`;
  const { error } = await supabase()
    .storage.from(PO_BUCKET)
    .upload(path, bytes, { contentType: "application/pdf", upsert: true });
  if (error) throw new Error(`Upload mislukt: ${error.message}`);
  const url = await purchaseOrderFileUrl(path, 3600);
  if (!url) throw new Error("Kon geen download-link voor de brochure maken.");
  return url;
}

export async function deleteDocumentFile(path: string): Promise<void> {
  await deletePurchaseOrderFile(path);
}

/**
 * Signed upload-URL zodat de browser het bestand RECHTSTREEKS naar Supabase
 * uploadt (omzeilt de ~4,5 MB body-limiet van Vercel server-actions). De server
 * genereert de URL met de service-role; de client PUT't het bestand ernaartoe.
 */
export async function signDocumentUpload(
  documentId: string,
  filename: string,
  contentType?: string,
): Promise<{ path: string; token: string; signedUrl: string; contentType: string }> {
  await ensurePoBucket();
  const path = `documents/${documentId}/${crypto.randomUUID()}-${safeName(filename)}`;
  const { data, error } = await supabase().storage.from(PO_BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new Error(`Kon upload-URL niet aanmaken: ${error?.message ?? "onbekend"}`);
  return { path, token: data.token, signedUrl: data.signedUrl, contentType: contentType || "application/octet-stream" };
}

/**
 * Signed upload-URL voor een prospectlijst (xlsx/xls/csv).
 *
 * Waarom niet via een server action: `next.config.ts` staat 25 MB toe, maar
 * Vercel kapt de body van een functie af rond 4,5 MB. Een xlsx met 7.000 rijen
 * is meestal 1–2 MB, maar met ingebedde opmaak loopt dat er makkelijk over —
 * en dan faalt het pas in productie. Dezelfde route als de documentbijlagen:
 * de browser PUT't rechtstreeks naar Supabase.
 *
 * Het bestand blijft in Storage staan, en dat is geen restafval: de droogloop
 * en het wegschrijven lezen het opnieuw, en daardoor kan een import die op een
 * time-out stuitte gewoon verdergaan.
 */
const LIJST_TYPES = new Set([
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "application/vnd.ms-excel.sheet.macroenabled.12",
  "text/csv",
  "text/plain",
  "text/tab-separated-values",
  "application/csv",
  "application/octet-stream", // sommige browsers sturen dit voor .csv
]);

export async function signProspectListUpload(
  filename: string,
  contentType?: string,
): Promise<{ path: string; token: string; signedUrl: string; contentType: string }> {
  if (!/\.(xlsx|xlsm|xls|csv|tsv|txt)$/i.test(filename)) {
    throw new Error("Alleen Excel (.xlsx, .xls) of CSV-bestanden.");
  }
  if (contentType && !LIJST_TYPES.has(contentType)) {
    throw new Error(`Bestandstype ${contentType} wordt niet ondersteund.`);
  }
  await ensurePoBucket();
  const path = `lead-imports/${crypto.randomUUID()}-${safeName(filename)}`;
  const { data, error } = await supabase().storage.from(PO_BUCKET).createSignedUploadUrl(path);
  if (error || !data) throw new Error(`Kon upload-URL niet aanmaken: ${error?.message ?? "onbekend"}`);
  return { path, token: data.token, signedUrl: data.signedUrl, contentType: contentType || "application/octet-stream" };
}

/** De bytes van een geüploade prospectlijst teruglezen. */
export async function fetchProspectListBytes(path: string): Promise<Uint8Array | null> {
  const uit = await fetchDocumentFileBytes(path);
  return uit?.bytes ?? null;
}

/** Download de bytes van een documentbijlage (voor de mail-bijlage). */
export async function fetchDocumentFileBytes(
  path: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  try {
    const { data, error } = await supabase().storage.from(PO_BUCKET).download(path);
    if (error || !data) return null;
    const buf = new Uint8Array(await data.arrayBuffer());
    return { bytes: buf, contentType: data.type || "application/octet-stream" };
  } catch {
    return null;
  }
}

/**
 * Kopieer een mail-bijlage (uit bucket 'email-attachments') naar de
 * purchase-order-files bucket. Returns metadata voor opslag in
 * purchase_orders.attachments JSON.
 */
const MAIL_BUCKET = "email-attachments";
export async function copyMailAttachmentToPoBucket(args: {
  mailStoragePath: string;
  filename: string;
  sizeBytes?: number | null;
}): Promise<{ name: string; path: string; size: number } | null> {
  const sb = supabase();
  const path = `${crypto.randomUUID()}-${safeName(args.filename)}`;
  // Keep the bytes inside Storage: approving a PDF need not download and
  // upload the entire file through the CRM server. Retain the old fallback.
  if (args.sizeBytes != null) {
    const copied = await sb.storage.from(MAIL_BUCKET).copy(args.mailStoragePath, path, { destinationBucket: PO_BUCKET });
    if (!copied.error) return { name: args.filename, path, size: args.sizeBytes };
  }
  await ensurePoBucket();

  const { data, error } = await sb.storage.from(MAIL_BUCKET).download(args.mailStoragePath);
  if (error || !data) {
    console.error("Mail-attachment download fail:", error?.message);
    return null;
  }
  const buf = Buffer.from(await data.arrayBuffer());
  const up = await sb.storage
    .from(PO_BUCKET)
    .upload(path, buf, { contentType: data.type || "application/octet-stream", upsert: false });
  if (up.error) {
    console.error("PO-bucket upload fail:", up.error.message);
    return null;
  }
  return { name: args.filename, path, size: buf.length };
}

/** Download een mail-bijlage (bucket 'email-attachments') als buffer. */
export async function downloadMailAttachmentBuffer(storagePath: string): Promise<Buffer | null> {
  const { data, error } = await supabase().storage.from(MAIL_BUCKET).download(storagePath);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

/** Download een bestand uit de purchase-order-files bucket als buffer. */
export async function downloadPurchaseOrderBuffer(path: string): Promise<Buffer | null> {
  const { data, error } = await supabase().storage.from(PO_BUCKET).download(path);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

/** Upload ruwe bytes (bv. een gegenereerde PDF) naar de PO-bucket. */
export async function uploadPurchaseOrderBytes(
  name: string,
  bytes: Buffer | Uint8Array,
  contentType: string,
): Promise<{ name: string; path: string; size: number } | null> {
  await ensurePoBucket();
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const path = `${crypto.randomUUID()}-${safeName(name)}`;
  const { error } = await supabase()
    .storage.from(PO_BUCKET)
    .upload(path, buf, { contentType, upsert: false });
  if (error) {
    console.error("PO-bucket bytes upload fail:", error.message);
    return null;
  }
  return { name, path, size: buf.length };
}

/* --------------------------------------------------------------- catalogi */
/* Publieke bucket — catalogus/brochure-PDF's, downloadbaar op /catalogi.       */

const CATALOG_BUCKET = process.env.SUPABASE_CATALOG_BUCKET ?? "catalogs";
const FOLLOWUP_BUCKET = "followup-shares";

async function ensureCatalogBucket() {
  const sb = supabase();
  const { data } = await sb.storage.getBucket(CATALOG_BUCKET);
  if (data) return;
  await sb.storage.createBucket(CATALOG_BUCKET, { public: true });
}

async function ensureFollowupBucket() {
  const sb = supabase();
  const { data } = await sb.storage.getBucket(FOLLOWUP_BUCKET);
  if (data) {
    if (data.file_size_limit == null || data.file_size_limit < 262_144_000) {
      await sb.storage.updateBucket(FOLLOWUP_BUCKET, { public: false, fileSizeLimit: 262_144_000, allowedMimeTypes: ["application/pdf"] });
    }
    return;
  }
  await sb.storage.createBucket(FOLLOWUP_BUCKET, { public: false, fileSizeLimit: 262_144_000, allowedMimeTypes: ["application/pdf"] });
}

export type CatalogFile = {
  name: string;
  path: string;
  url: string;
  size: number;
  uploadedAt: string | null;
};

/** Private PDF's die alleen vanuit klantopvolging als tijdelijke link gedeeld worden. */
export async function listFollowupFiles(): Promise<CatalogFile[]> {
  const sb = supabase();
  const { data, error } = await sb.storage.from(FOLLOWUP_BUCKET).list("", { limit: 200, sortBy: { column: "created_at", order: "desc" } });
  if (error || !data) return [];
  return data.filter((f) => f.id).map((f) => ({
    name: f.name.replace(/-[a-f0-9]{8}(\.pdf)$/i, "$1"),
    path: `followup:${f.name}`,
    url: "",
    size: Number((f.metadata as { size?: number } | null)?.size ?? 0),
    uploadedAt: (f.created_at as string | undefined) ?? null,
  }));
}

/** Alle geüploade catalogus-PDF's, nieuwste eerst. */
export async function listCatalogFiles(): Promise<CatalogFile[]> {
  const sb = supabase();
  await ensureCatalogBucket();
  const { data, error } = await sb.storage
    .from(CATALOG_BUCKET)
    .list("", { limit: 200, sortBy: { column: "created_at", order: "desc" } });
  if (error || !data) return [];
  return data
    .filter((f) => f.id) // mappen overslaan
    .map((f) => {
      const base = sb.storage.from(CATALOG_BUCKET).getPublicUrl(f.name).data.publicUrl;
      // Cache-buster: verandert zodra het bestand opnieuw geüpload wordt, zodat
      // browser/CDN nooit een oude versie blijft serveren.
      const ver = (f.updated_at ?? f.created_at) as string | undefined;
      return {
        name: f.name.replace(/-[a-f0-9]{8}(\.pdf)$/i, "$1"),
        path: f.name,
        url: ver ? `${base}?v=${Date.parse(ver) || 0}` : base,
        size: Number((f.metadata as { size?: number } | null)?.size ?? 0),
        uploadedAt: (f.created_at as string | undefined) ?? null,
      };
    });
}

/**
 * Signed upload-URL voor een catalogus-PDF: de browser zet het bestand
 * rechtstreeks in de bibliotheek. Een presentatie van 15 MB past niet door een
 * server action — Vercel kapt de body rond 4,5 MB af. Zelfde naam = vervangen,
 * net als bij uploaden via Catalogi.
 */
export async function signCatalogUpload(
  filename: string,
  contentType?: string,
): Promise<{ path: string; token: string; signedUrl: string; contentType: string }> {
  if (!/\.pdf$/i.test(filename) || (contentType && contentType !== "application/pdf")) {
    throw new Error("Alleen PDF-bestanden.");
  }
  await ensureCatalogBucket();
  const path = safeName(filename).replace(/\.pdf$/i, "") + ".pdf";
  const { data, error } = await supabase().storage.from(CATALOG_BUCKET).createSignedUploadUrl(path, { upsert: true });
  if (error || !data) throw new Error(`Kon upload-URL niet aanmaken: ${error?.message ?? "onbekend"}`);
  return { path, token: data.token, signedUrl: data.signedUrl, contentType: "application/pdf" };
}

/** Signed TUS upload voor grote brochurebestanden; nooit via een Server Action-body. */
export async function signLargeCatalogUpload(filename: string, contentType: string, size: number) {
  if (!/\.pdf$/i.test(filename) || contentType !== "application/pdf") throw new Error("Alleen PDF-bestanden.");
  if (!Number.isSafeInteger(size) || size <= 0 || size > 250 * 1024 * 1024) throw new Error("Het PDF-bestand mag maximaal 250 MB zijn.");
  await ensureFollowupBucket();
  const path = safeName(filename).replace(/\.pdf$/i, "") + "-" + crypto.randomUUID().slice(0, 8) + ".pdf";
  const { data, error } = await supabase().storage.from(FOLLOWUP_BUCKET).createSignedUploadUrl(path, { upsert: false });
  if (error || !data) throw new Error(`Kon upload niet voorbereiden: ${error?.message ?? "onbekend"}`);
  const endpoint = new URL(SUPABASE_URL!);
  endpoint.hostname = endpoint.hostname.replace(/\.supabase\.co$/, ".storage.supabase.co");
  endpoint.pathname = "/storage/v1/upload/resumable";
  endpoint.search = "";
  // Grote bestanden via de directe opslag-host (zonder de API-gateway ervoor).
  const signedUrl = data.signedUrl.replace(/^https:\/\/([^.]+)\.supabase\.co\//, "https://$1.storage.supabase.co/");
  return { path: `followup:${path}`, objectPath: path, token: data.token, endpoint: endpoint.toString(), bucketName: FOLLOWUP_BUCKET, signedUrl };
}

/**
 * Welke van de gekozen catalogus-PDF's echt in de bibliotheek staan, met hun
 * grootte. Zonder ze te downloaden: bij het bewaren van een concept hoeft een
 * presentatie van 15 MB nog niet binnengehaald te worden.
 */
export async function catalogusKeuze(paths: string[]): Promise<{ path: string; name: string; size: number; url: string }[]> {
  const uniek = [...new Set(paths.filter(Boolean))];
  if (uniek.length === 0) return [];
  const [catalogi, followupFiles] = await Promise.all([listCatalogFiles(), listFollowupFiles()]);
  const bibliotheek = new Map(catalogi.map((f) => [f.path, f]));
  const privé = new Map(followupFiles.map((f) => [f.path, f]));
  return (await Promise.all(uniek.map(async (p) => {
    const brochure = findWebsiteBrochure(p);
    if (brochure) return brochure;
    if (p.startsWith("followup:")) {
      const f = privé.get(p);
      if (!f) return null;
      const { data, error } = await supabase().storage.from(FOLLOWUP_BUCKET).createSignedUrl(p.slice("followup:".length), 30 * 24 * 60 * 60, { download: f.name });
      if (error || !data) return null;
      return { ...f, url: data.signedUrl };
    }
    const f = bibliotheek.get(p);
    return f ? { path: f.path, name: f.name, size: f.size, url: f.url } : null;
  }))).filter((f): f is CatalogFile => f !== null);
}

/** Maak voor een opgeslagen privé-PDF een tijdelijke URL voor de downloadproxy. */
export async function followupDownloadTarget(path: string): Promise<string | null> {
  if (!path.startsWith("followup:")) return null;
  const file = (await listFollowupFiles()).find((f) => f.path === path);
  if (!file) return null;
  const { data, error } = await supabase().storage.from(FOLLOWUP_BUCKET)
    .createSignedUrl(path.slice("followup:".length), 60, { download: file.name });
  if (error || !data) return null;
  return data.signedUrl;
}

/** Upload één catalogus-PDF. */
export async function uploadCatalogFile(file: File): Promise<void> {
  if (!file || file.size === 0) throw new Error("Leeg bestand.");
  if (file.type && file.type !== "application/pdf") throw new Error("Alleen PDF-bestanden.");
  if (file.size > MAX_BYTES) throw new Error("Bestand te groot (max 25 MB).");
  await ensureCatalogBucket();
  const path = safeName(file.name).replace(/\.pdf$/i, "") + ".pdf";
  const { error } = await supabase()
    .storage.from(CATALOG_BUCKET)
    .upload(path, file, { contentType: "application/pdf", upsert: true });
  if (error) throw new Error(`Upload mislukt: ${error.message}`);
}

export async function deleteCatalogFile(path: string): Promise<void> {
  if (!path) return;
  try {
    await supabase().storage.from(CATALOG_BUCKET).remove([path]);
  } catch {
    /* best effort */
  }
}

/** Download één catalogus-PDF als bytes (voor mailbijlagen). Null bij fout. */
export async function downloadCatalogFile(path: string): Promise<Buffer | null> {
  if (!path) return null;
  try {
    const { data, error } = await supabase().storage.from(CATALOG_BUCKET).download(path);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * Haal gekozen catalogus-PDF's op als mailbijlagen. Paden worden tegen de
 * bibliotheek gecontroleerd (whitelist — het formulier kan geen willekeurige
 * paden meesturen) en samen op max 20 MB begrensd; daarboven een duidelijke
 * fout in plaats van een mail die stilletjes door de mailserver wordt geweigerd.
 */
export async function catalogusMailBijlagen(
  paths: string[],
): Promise<{ filename: string; content: Buffer; contentType: string }[]> {
  const uniek = [...new Set(paths.filter(Boolean))];
  if (uniek.length === 0) return [];
  const bibliotheek = new Set((await listCatalogFiles()).map((f) => f.path));
  const geldig = uniek.filter((p) => bibliotheek.has(p));

  const bijlagen: { filename: string; content: Buffer; contentType: string }[] = [];
  let totaal = 0;
  for (const path of geldig) {
    const bytes = await downloadCatalogFile(path);
    if (!bytes) throw new Error(`Bijlage "${path}" kon niet worden opgehaald.`);
    totaal += bytes.length;
    if (totaal > 20 * 1024 * 1024) {
      throw new Error("Bijlagen samen groter dan 20 MB — kies er minder.");
    }
    bijlagen.push({ filename: path, content: bytes, contentType: "application/pdf" });
  }
  return bijlagen;
}
