/**
 * Habitat CRM database schema (Drizzle ORM / Postgres).
 *
 * Column names are camelCase here and stored as snake_case (see `casing` in drizzle.config.ts
 * and lib/db/index.ts). Money is stored as `numeric` (string in JS) — render with `formatEUR`.
 */
import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { WeekDay, WeekEvent, WorkerInvoice } from "@/lib/worker-week";
import type { HoldedPushSnapshot } from "@/lib/holded/purchase-booking";
import type { AdapterAccountType } from "next-auth/adapters";

/* ------------------------------------------------------------------ helpers */

const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

/* -------------------------------------------------------------------- enums */

/**
 * Rollen. `marketing` is het beperkte account (e-mailmarketing en klantcontact);
 * wat elke rol mag staat in `lib/auth/modules.ts`.
 */
export const userRole = pgEnum("user_role", ["admin", "agent", "marketing", "sales", "viewer"]);

export const contactType = pgEnum("contact_type", [
  "lead",
  "customer",
  "owner", // property owner
  "partner",
  "reseller", // wederverkoper — verkoopt onze producten in eigen winkel (dealerprijs)
  "supplier",
  "other",
]);

export const leadStage = pgEnum("lead_stage", [
  "new",
  "contacted",
  "qualified",
  "proposal",
  "won",
  "lost",
]);

export const language = pgEnum("language", ["en", "nl", "es", "de"]);

export const companyType = pgEnum("company_type", [
  "client",
  "supplier",
  "partner",
  "lead",
  "other",
]);

export const dealType = pgEnum("deal_type", [
  "renovation",
  "new_build",
  "material_supply",
  "property_sale",
  "design",
  "legal",
  "other",
]);

export const dealStage = pgEnum("deal_stage", [
  "lead",
  "qualified",
  "proposal",
  "negotiation",
  "won",
  "lost",
  "on_hold",
]);

export const propertyStatus = pgEnum("property_status", [
  "available",
  "reserved",
  "under_offer",
  "sold",
  "withdrawn",
]);

export const propertyType = pgEnum("property_type", [
  "villa",
  "apartment",
  "townhouse",
  "plot",
  "renovation_project",
  "commercial",
  "other",
]);

export const documentKind = pgEnum("document_kind", [
  "estimate", // offerte
  "proforma",
  "invoice", // factuur
  "creditnote",
  "salesreceipt",
  "deliverynote", // pakbon / albarán
  "fondos", // provisión de fondos — voorschotdocument zonder BTW (géén factuur)
]);

export const documentStatus = pgEnum("document_status", [
  "draft",
  "sent",
  "accepted",
  "rejected",
  "paid",
  "partially_paid",
  "overdue",
  "void",
]);

export const purchaseOrderStatus = pgEnum("purchase_order_status", [
  "draft", // concept
  "ordered", // besteld / aanbetaling gedaan
  "in_transit", // onderweg (geproduceerd / verscheept)
  "received", // ontvangen — voorraad bijgewerkt
  "cancelled",
]);

export const activityType = pgEnum("activity_type", [
  "note",
  "call",
  "email",
  "meeting",
  "task",
]);

/** Prioriteit van een taak — zelfde schaal als de weekcontrole-signalen. */
export const taskPriority = pgEnum("task_priority", ["hoog", "middel", "laag"]);

export const syncEntity = pgEnum("sync_entity", ["contact", "company", "document"]);
export const syncDirection = pgEnum("sync_direction", ["pull", "push"]);

/* -------- klantportal: accounts, aanvragen, referral/commissie -------- */
/** Prijsniveau van een klant-account: particulier (normale prijs) of aannemer (−20%). */
export const customerPriceTier = pgEnum("customer_price_tier", ["particulier", "aannemer"]);
/** Status van een klant-account. */
export const customerAccountStatus = pgEnum("customer_account_status", ["pending", "active", "suspended"]);
/** Soort accountaanvraag van de website. */
export const accountRequestKind = pgEnum("account_request_kind", ["particulier", "zakelijk"]);
/** Status van een accountaanvraag. */
export const accountRequestStatus = pgEnum("account_request_status", ["pending", "approved", "rejected"]);
/** Aanbreng-relatie: zakelijk (bedrijf brengt bedrijf) of particulier (aannemer brengt particulier). */
export const referralScope = pgEnum("referral_scope", ["business", "particulier"]);
/** Status van een commissieregel. */
export const commissionStatus = pgEnum("commission_status", ["pending", "approved", "paid"]);

/** Betaalwijze van arbeid/kosten op een project: contant of per factuur. */
export const paymentMethod = pgEnum("payment_method", ["cash", "invoice"]);
/** Soort project: verkoop (productgedreven) of bouw (werkzaamheden). */
export const projectKind = pgEnum("project_kind", ["sales", "construction"]);
/** Categorie van een losse projectkostenregel. */
export const projectCostCategory = pgEnum("project_cost_category", [
  "material", // materialen van derden (tegels, lijm, ...)
  "subcontractor", // onderaannemer
  "equipment", // huur materieel/gereedschap
  "other",
]);
/**
 * Waarom voorraad zonder verkoop is afgeboekt. Geen "verkoop" in deze lijst:
 * dat loopt altijd via een factuur, anders verdwijnt de omzet uit beeld.
 */
export const stockWriteoffReason = pgEnum("stock_writeoff_reason", [
  "showroom", // in de showroom gezet / eigen presentatie
  "own_use", // eigen gebruik (kantoor, woning, bedrijfsmiddel)
  "sample", // weggegeven als monster
  "damage", // breuk, beschadigd, afgekeurd
  "correction", // telverschil rechtzetten
  "other",
]);
/** Status van een uitgegeven sample: uit (borg uitstaand) / retour / verkocht. */
export const sampleMovementStatus = pgEnum("sample_movement_status", ["out", "returned", "sold"]);
/** Manier waarop een ontvangen klantbetaling binnenkwam. */
export const receivedPaymentMethod = pgEnum("received_payment_method", [
  "cash", // contant
  "bank", // bankoverschrijving
  "invoice", // via (derden)factuur
  "advance", // voorschot / aanbetaling
  "other",
]);
/** Categorie van een begrotingsregel (incl. arbeid t.o.v. de losse-kosten-categorie). */
export const budgetCategory = pgEnum("budget_category", [
  "labor", // arbeid (geraamde uren × tarief)
  "material", // materialen
  "subcontractor", // onderaannemer
  "equipment", // materieel/gereedschap
  "other",
]);

/* ---------------------------------------------------------- auth.js tables */
/* Standard @auth/drizzle-adapter schema, extended with passwordHash + role.   */

export const users = pgTable("users", {
  id: uuid()
    .primaryKey()
    .default(sql`gen_random_uuid()`),
  name: text(),
  email: text().notNull().unique(),
  emailVerified: timestamp({ mode: "date", withTimezone: true }),
  image: text(),
  passwordHash: text(),
  role: userRole().notNull().default("agent"),
  /** Telefoonnummer voor de ondertekening van brieven (voorschotverzoeken).
   *  Leeg → het algemene bedrijfsnummer uit lib/company.ts. */
  phone: text(),
  /** Persoonlijke indeling van de startpagina-tegels (pin/verberg/volgorde);
   *  overlay op de standaardlijst in lib/start-tegels.ts, keys = hrefs. */
  startPrefs: jsonb().$type<{ pinned?: string[]; hidden?: string[]; order?: string[] }>(),
  /** Taal van het CRM voor deze medewerker. Nederlands is de brontaal. */
  locale: text().notNull().default("nl"),
  ...timestamps,
});

/** Assigned daily checks; completion is stored per Madrid calendar day. */
export const staffDailyTasks = pgTable("staff_daily_tasks", {
  id: uuid().defaultRandom().primaryKey(),
  userId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text().$type<"mail" | "purchase_reviews">().notNull(),
  ...timestamps,
}, (t) => [
  uniqueIndex("staff_daily_tasks_user_kind_idx").on(t.userId, t.kind),
  check("staff_daily_tasks_kind_check", sql`${t.kind} in ('mail', 'purchase_reviews')`),
]).enableRLS();

export const staffDailyTaskCompletions = pgTable("staff_daily_task_completions", {
  taskId: uuid().notNull().references(() => staffDailyTasks.id, { onDelete: "cascade" }),
  day: date().notNull(),
  completedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.taskId, t.day] })]).enableRLS();

export const accounts = pgTable(
  "accounts",
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text().$type<AdapterAccountType>().notNull(),
    provider: text().notNull(),
    providerAccountId: text().notNull(),
    refresh_token: text(),
    access_token: text(),
    expires_at: integer(),
    token_type: text(),
    scope: text(),
    id_token: text(),
    session_state: text(),
  },
  (t) => [primaryKey({ columns: [t.provider, t.providerAccountId] })],
);

export const sessions = pgTable("sessions", {
  sessionToken: text().primaryKey(),
  userId: uuid()
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp({ mode: "date", withTimezone: true }).notNull(),
});

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text().notNull(),
    token: text().notNull(),
    expires: timestamp({ mode: "date", withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.identifier, t.token] })],
);

/** Privé teamberichten: alleen afzender en ontvanger lezen de inhoud. */
export const staffMessages = pgTable("staff_messages", {
  id: uuid().primaryKey().defaultRandom(),
  senderId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
  recipientId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
  contactId: uuid().references((): AnyPgColumn => contacts.id, { onDelete: "set null" }),
  taskId: uuid().references((): AnyPgColumn => activities.id, { onDelete: "set null" }),
  subject: text().notNull(),
  body: text().notNull(),
  readAt: timestamp({ withTimezone: true }),
  senderDismissedAt: timestamp({ withTimezone: true }),
  recipientDismissedAt: timestamp({ withTimezone: true }),
  ...timestamps,
}, t => [index("staff_messages_recipient_idx").on(t.recipientId, t.readAt), index("staff_messages_sender_idx").on(t.senderId, t.createdAt)]).enableRLS();

/** Duurzame e-mailmeldingen. Een unieke gebeurtenis wordt één keer geclaimd.
 * Een onzekere SMTP-uitkomst wordt nooit blind opnieuw verzonden. */
export const staffNotifications = pgTable("staff_notifications", {
  id: uuid().primaryKey().defaultRandom(),
  eventKey: text().notNull().unique(),
  userId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text().$type<"followup_assignment" | "task_assignment" | "appointment_assignment" | "team_message" | "daily_agenda" | "worker_week_submitted" | "action_overdue">().notNull(),
  entityId: uuid(),
  day: date(),
  actorId: uuid().references(() => users.id, { onDelete: "set null" }),
  status: text().notNull().default("pending"),
  availableAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  claimedAt: timestamp({ withTimezone: true }),
  sentAt: timestamp({ withTimezone: true }),
  lastError: text(),
  ...timestamps,
}, t => [index("staff_notifications_pending_idx").on(t.status, t.availableAt),
  check("staff_notifications_kind_check", sql`${t.kind} in ('followup_assignment','task_assignment','appointment_assignment','team_message','daily_agenda','worker_week_submitted','action_overdue')`),
  check("staff_notifications_status_check", sql`${t.status} in ('pending','sending','sent','skipped','unknown')`)]).enableRLS();

/* --------------------------------------------------------------- actielijst */

/**
 * De gedeelde interne actielijst: wat moet er gebeuren, wie pakt het op en tot
 * wanneer. Groep en subgroep zijn vrije tekst (Showroom · Stalen, Magazijn ·
 * Voorraadtelling), zodat het team zelf indeelt zonder beheerpagina erbij.
 *
 * De kleur van een regel staat niet in de database: groen is `done`, rood is
 * een verstreken deadline die nog openstaat. Eén waarheid, dus een gemiste
 * deadline kan nooit stil op neutraal blijven staan — en de mail en het scherm
 * kunnen niet uit elkaar lopen.
 */
export const actionItems = pgTable("action_items", {
  id: uuid().primaryKey().defaultRandom(),
  groupName: text().notNull(),
  subgroup: text(),
  title: text().notNull(),
  description: text(),
  /** De verantwoordelijke. Leeg = nog niemand, en dan gaat er ook geen mail uit. */
  assigneeId: uuid().references(() => users.id, { onDelete: "set null" }),
  /**
   * Van het hele team in plaats van van één persoon. Dan staat er niemand bij
   * `assignee_id` en krijgt iedereen die de lijst bijhoudt de herinnering.
   */
  teamwide: boolean().notNull().default(false),
  /** Wie er verder bij nodig is — vrije tekst, ook voor mensen buiten het CRM. */
  helpers: text(),
  dueDate: date(),
  status: text().$type<"open" | "in_progress" | "done">().notNull().default("open"),
  doneAt: timestamp({ withTimezone: true }),
  doneById: uuid().references(() => users.id, { onDelete: "set null" }),
  createdById: uuid().references(() => users.id, { onDelete: "set null" }),
  /** Uit de lijst gehaald zonder de historie weg te gooien. */
  archivedAt: timestamp({ withTimezone: true }),
  /**
   * De taak in de teamagenda die bij dit punt hoort. Een punt met een deadline
   * staat ook in `/agenda` en gaat daardoor mee in de Apple-agenda-sync en het
   * ochtendoverzicht van 08:00 — één punt, niet twee lijstjes die uit elkaar
   * lopen. Geen deadline (meer) = geen taak.
   */
  taskId: uuid().references((): AnyPgColumn => activities.id, { onDelete: "set null" }),
  ...timestamps,
}, t => [index("action_items_open_idx").on(t.status, t.dueDate), index("action_items_assignee_idx").on(t.assigneeId, t.status),
  check("action_items_status_check", sql`${t.status} in ('open','in_progress','done')`)]).enableRLS();

/**
 * Persoonlijke link naar de actielijst, zonder inloggen — één per medewerker
 * (keuze Nick 18-11-2026: op de telefoon moet het in één tik open staan).
 *
 * Zelfde opzet als het urenportaal: de link is de sleutel, dus hij staat
 * nergens in een mail naar buiten en de pagina is noindex. Eén rij per
 * medewerker: een nieuwe link maken overschrijft het token, waardoor de oude
 * link direct dood is.
 */
export const actionListLinks = pgTable("action_list_links", {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
  token: text().notNull(),
  /** Laatste keer dat de link geopend is — zodat je ziet of hij gebruikt wordt. */
  lastSeenAt: timestamp({ withTimezone: true }),
  ...timestamps,
}, t => [uniqueIndex("action_list_links_token_idx").on(t.token), uniqueIndex("action_list_links_user_idx").on(t.userId)]).enableRLS();

/** Opmerkingen bij een actiepunt: iedereen die de lijst bijhoudt mag erbij. */
export const actionItemComments = pgTable("action_item_comments", {
  id: uuid().primaryKey().defaultRandom(),
  itemId: uuid().notNull().references(() => actionItems.id, { onDelete: "cascade" }),
  authorId: uuid().references(() => users.id, { onDelete: "set null" }),
  body: text().notNull(),
  ...timestamps,
}, t => [index("action_item_comments_item_idx").on(t.itemId, t.createdAt)]).enableRLS();

/* ----------------------------------------------------------------- companies */

export const companies = pgTable(
  "companies",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text().notNull(),
    type: companyType().notNull().default("client"),
    vatNumber: text(), // NIF / CIF
    email: text(),
    phone: text(),
    website: text(),
    addressLine: text(),
    city: text(),
    postalCode: text(),
    province: text(),
    country: text().default("ES"),
    ownerId: uuid().references(() => users.id, { onDelete: "set null" }),
    notes: text(),
    ...timestamps,
  },
  (t) => [index("companies_name_idx").on(t.name)],
);

/* ------------------------------------------------------------------ contacts */

export const contacts = pgTable(
  "contacts",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    companyId: uuid().references(() => companies.id, { onDelete: "set null" }),
    firstName: text(),
    lastName: text(),
    /** Display name — kept denormalised so company-only contacts still sort/search. */
    name: text().notNull(),
    email: text(),
    /** Additional recipients for customer correspondence; never login identities. */
    additionalEmails: text().array().notNull().default(sql`'{}'::text[]`),
    phone: text(),
    mobile: text(),
    jobTitle: text(),
    /** NIF/CIF (Spaanse klant) of buitenlands btw-nummer met landcode — verplicht
     *  voor het versturen van een factuur. Bedrijfsklanten kunnen dit ook op de
     *  company (vatNumber) hebben staan. */
    taxId: text(),
    type: contactType().notNull().default("lead"),
    /** Pipeline stage — only meaningful while `type` is `lead`. */
    stage: leadStage().notNull().default("new"),
    source: text(), // website, referral, holded, walk-in, ...
    preferredLanguage: language().default("es"),
    ownerId: uuid().references(() => users.id, { onDelete: "set null" }),
    addressLine: text(),
    city: text(),
    postalCode: text(),
    province: text(),
    country: text().default("ES"),
    /** Coördinaten van de plaats, opgezocht bij het invoeren (OpenStreetMap).
     *  Alleen om contacten op een kaart te kunnen zetten — beursbezoekers
     *  bleken vooral interessant door wáár ze zitten. Leeg als het adres niet
     *  gevonden is; dat is geen fout, alleen geen speldje op de kaart. */
    latitude: numeric({ precision: 9, scale: 6 }),
    longitude: numeric({ precision: 9, scale: 6 }),
    tags: text().array(),
    notes: text(),
    lastContactedAt: timestamp({ withTimezone: true }),
    /** AI-dossier: automatisch bijgehouden feiten-samenvatting (alleen data
     *  uit het CRM, niets aangenomen). Zie lib/contact-dossier.ts. */
    aiDossier: text(),
    aiDossierAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("contacts_name_idx").on(t.name),
    index("contacts_email_idx").on(t.email),
    // Voor de dedupe bij de prospect-import, die hoofdletterongevoelig vergelijkt.
    index("contacts_email_lower_idx").on(sql`lower(${t.email})`),
    index("contacts_owner_idx").on(t.ownerId),
    index("contacts_company_idx").on(t.companyId),
    index("contacts_source_idx").on(t.source),
  ],
);

/* --------------------------------------------------------------- properties */

export const properties = pgTable(
  "properties",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    reference: text().unique(), // internal listing ref
    title: text().notNull(),
    slug: text().unique(),
    status: propertyStatus().notNull().default("available"),
    type: propertyType().notNull().default("villa"),
    priceEur: numeric({ precision: 14, scale: 2 }),
    bedrooms: integer(),
    bathrooms: integer(),
    plotSqm: integer(),
    builtSqm: integer(),
    location: text(), // free text, e.g. "Xàbia — Montgó"
    description: text(),
    /** The owner of the property (a contact in our CRM), if known. */
    ownerContactId: uuid().references(() => contacts.id, { onDelete: "set null" }),
    /** Listing agent / responsible. */
    ownerId: uuid().references(() => users.id, { onDelete: "set null" }),
    images: jsonb().$type<string[]>(),
    isPublished: boolean().notNull().default(false),
    ...timestamps,
  },
  (t) => [
    index("properties_status_idx").on(t.status),
    index("properties_type_idx").on(t.type),
  ],
);

/* --------------------------------------------------------------- products */

/**
 * Leverbaarheid van een product:
 *  - "stock"      = telt mee in voorraad/voorraadwaarde (default).
 *  - "order_only" = leveren we alleen op bestelling; telt NOOIT mee in
 *                   voorraadtellingen/-waarde/low-stock/rapporten, maar mag wel
 *                   in de complete prijslijst en op een bestelbon.
 */
export const productAvailability = pgEnum("product_availability", ["stock", "order_only"]);

/** Bijlage bij een merk of product (brochure, handleiding, tekening). */
export type CatalogAttachment = {
  name: string;
  path: string;
  size?: number;
  contentType?: string;
  kind?: "brochure" | "handleiding" | "tekening" | "overig";
  uploadedAt?: string;
};

/**
 * Merken die we voeren (BRAUER, KingKonree, Cornelius …).
 *
 * Bewust een eigen tabel en geen tekstveld op het product: logo, dealerkorting,
 * SKU-voorvoegsel en brochures zijn eigenschappen van het mérk die je één keer
 * vastlegt en die de import nodig heeft. Als tekstveld zou het de derde
 * impliciete indeling worden naast collection/category en de SKU-prefix.
 */
export const brands = pgTable(
  "brands",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    name: text().notNull(),
    slug: text().notNull(),
    /** Publieke URL van het logo (bucket product-images, prefix brands/). */
    logoUrl: text(),
    websiteUrl: text(),
    /** Voorvoegsel voor ónze productcodes, bv. "BRA". Houdt leverancierscodes
     * uit elkaar: Brauer gebruikt DR- voor douchegoten, bij ons zijn dat deuren. */
    skuPrefix: text(),
    /** Naam zoals die op inkoopfacturen staat (purchaseOrders.supplier is vrij tekst). */
    supplierName: text(),
    /** Onze inkoopkorting op de adviesprijs, in procenten. */
    dealerDiscountPct: numeric({ precision: 6, scale: 2 }),
    /**
     * Korting voor aannemers/architecten op de adviesprijs, in procenten.
     * Leeg = geen aannemerskorting. Bewust niet de globale −20% uit
     * `app/(app)/products/actions.ts`: bij een dealermarge eet die meer dan de
     * helft van de marge op.
     */
    tradeDiscountPct: numeric({ precision: 6, scale: 2 }),
    defaultVatRate: integer().notNull().default(21),
    /**
     * Dit merk houden we niet op voorraad: elke verkoop wordt besteld bij de
     * leverancier. Brauer is zo'n assortiment — 10.860 uitvoeringen, daar ligt
     * niets van in het magazijn. Zonder dit kenmerk schreeuwt elke offerte
     * "9 producten (bijna) niet op voorraad", terwijl dat de normale gang is;
     * mét dit kenmerk komt de melding pas als de offerte akkoord is, en dan als
     * wat het is: deze artikelen moeten nog besteld worden.
     */
    orderOnDemand: boolean().notNull().default(false),
    /** Brochures, prijslijsten en algemene documentatie van het merk. */
    attachments: jsonb().$type<CatalogAttachment[]>().notNull().default(sql`'[]'::jsonb`),
    notes: text(),
    sortOrder: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("brands_slug_uidx").on(t.slug),
    uniqueIndex("brands_name_uidx").on(t.name),
    index("brands_active_idx").on(t.isActive),
  ],
);

/**
 * Product / material catalogue. For now maintained in the CRM; once the Holded
 * API key is supplied this becomes a mirror of Holded's products (linked via
 * `holdedProductId`). `category` groups items (e.g. "Magic Stone", with each
 * variant a row under it).
 */
export const products = pgTable(
  "products",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text().notNull(),
    sku: text(),
    /** EAN-13 / GTIN barcode (auto-generated, or entered manually). */
    barcode: text(),
    /** Current stock on hand (mirror of Holded once synced). */
    stockQty: numeric({ precision: 14, scale: 3 }),
    /** Sample-voorraad (zelfde SKU) — fysieke staaltjes die we kunnen uitgeven. */
    sampleStockQty: numeric({ precision: 10, scale: 2 }),
    /** Lage-voorraad-drempel — alert verschijnt wanneer stockQty onder dit getal zakt. */
    stockMin: numeric({ precision: 14, scale: 3 }),
    /** Top-level group / department, e.g. "Wandpanelen", "Badkamer", "Accessoires". */
    collection: text(),
    category: text(), // e.g. "Italian Travertine", "Magic Stone" — the product family
    subcategory: text(),
    unit: text(), // "m²", "stuk", "m", "uur", ...
    priceEur: numeric({ precision: 14, scale: 4 }), // showroom-prijs voor particulieren, ex. VAT
    /** Aannemers-/architectenprijs (B2B), ex. VAT. Doorgaans ~20% lager dan
     * priceEur, maar per product instelbaar. Wordt gebruikt wanneer een offerte/
     * factuur wordt aangemaakt met klanttype = aannemer. */
    tradePriceEur: numeric({ precision: 14, scale: 4 }),
    /** Wederverkoper-/dealerprijs (B2B winkels), ex. VAT. Leeg → afgeleid als
     * particulierprijs −25%. Per product te overschrijven. */
    dealerPriceEur: numeric({ precision: 14, scale: 4 }),
    vatRate: integer().notNull().default(21), // default IVA % for this product
    // Landed-cost breakdown (per unit) — China imports etc.:
    purchaseCostEur: numeric({ precision: 14, scale: 2 }), // inkoopprijs (bv. uit China)
    freightCostEur: numeric({ precision: 14, scale: 2 }), // vracht China → EU (Valencia)
    transportCostEur: numeric({ precision: 14, scale: 2 }), // transport Valencia → Xàbia
    otherCostEur: numeric({ precision: 14, scale: 2 }), // overige kosten
    dutyPct: numeric({ precision: 6, scale: 2 }), // invoerrechten % op (inkoop + vracht)
    targetMarginPct: numeric({ precision: 6, scale: 2 }), // gewenste marge % → adviesverkoopprijs
    /** Cached landed cost = sum of the breakdown (incl. duty). Manually entered too if no breakdown. */
    costEur: numeric({ precision: 14, scale: 2 }),
    currency: text().notNull().default("EUR"),
    description: text(),
    /**
     * Vertaalde omschrijvingen per locale (NL/DE/EN/ES). `description` blijft
     * de primaire/originele tekst; gevulde locales overrulen op de website.
     */
    descriptionI18n: jsonb().$type<{ nl?: string; de?: string; en?: string; es?: string }>(),
    // Afmetingen — gesynct naar de habitat-one website (matched op SKU).
    widthMm: numeric({ precision: 10, scale: 2 }),
    heightMm: numeric({ precision: 10, scale: 2 }),
    lengthMm: numeric({ precision: 10, scale: 2 }),
    thicknessMm: numeric({ precision: 10, scale: 2 }),
    /**
     * Alternatieve maten met eigen SKU per maat. Bv. wandpanelen die in
     * meerdere formaten leverbaar zijn:
     *   [{ sku: "MS-167", label: "2400 × 590 mm" },
     *    { sku: "MS-168", label: "1200 × 190 mm" }]
     */
    additionalSizes: jsonb().$type<
      Array<{
        sku: string;
        label: string;
        /** Verkoopprijs (particulier, ex. BTW) voor deze maat. */
        priceEur?: number | null;
        /** Inkoopprijs (raw, leverancier) voor deze maat. */
        purchaseEur?: number | null;
        /** Kostprijs (landed: inkoop + vracht/invoer/kosten) voor deze maat. */
        costEur?: number | null;
        /** Voorraad-aantal van deze maat. */
        stockQty?: number | null;
        /** Afgeleid: stockQty > 0 (voor snelle weergave/filter). */
        inStock?: boolean;
        /**
         * De drie velden hieronder komen van producten met een merk, waar
         * `product_variants` de bron is en dit veld de afgeleide weergave
         * (zie lib/variants.ts). Alleen toegevoegd, nooit iets hernoemd: er
         * lezen ~40 plekken mee, waaronder lib/website/push.ts.
         */
        /** Leverancierscode van deze uitvoering, bv. "5-GM-001-HD5". */
        code?: string | null;
        /** Eigen foto van deze uitvoering (kleur!). */
        imageUrl?: string | null;
        /** De keuze per as, bv. { kleur: "GM", model: "HD5" }. */
        options?: Record<string, string> | null;
      }>
    >(),
    /**
     * Bundle-componenten voor set/kit-producten. Per regel een component-SKU
     * en hoeveel-stuks-per-set. Stock van de set = min(component.stockQty / qty).
     * Bij verkoop wordt elk component met qty afgetrokken.
     *   [{ sku: "DR-002", qty: 1 },
     *    { sku: "DR-001", qty: 4 },   // 4 hinges per deur
     *    { sku: "DR-009", qty: 1 }]
     */
    components: jsonb().$type<Array<{ sku: string; qty: number }>>(),
    imageUrl: text(),
    isActive: boolean().notNull().default(true),
    /** Voorraad-product (default) of alleen-op-bestelling — order_only telt nooit mee in voorraad. */
    availability: productAvailability().notNull().default("stock"),
    /** Aan = mag op de website. De sync-actie creëert dan een entry op habitat-one (matched op SKU); bestaande entries worden altijd bijgewerkt, los van deze vlag. */
    pushToWebsite: boolean().notNull().default(false),
    /** Habitat-one product-id, ingevuld door de sync zodra een match (of nieuwe entry) is gemaakt. */
    websiteProductId: integer(),
    holdedProductId: text(),
    // Marketing-module (brief §4, "uitbreiden, niet vervangen"):
    /** URL-slug voor de marketingmodule; gespiegeld vanaf de website-sync. */
    slug: text(),
    /** Hero-beeld uit de asset-bibliotheek (soft link naar `assets.id`). */
    heroAssetId: uuid(),
    /** Vanafprijs voor advertentiecopy ({price_from}-token), ex. BTW. */
    priceFromEur: numeric({ precision: 14, scale: 2 }),
    /** Vertaalde productnamen per locale; `name` blijft de primaire tekst.
     * Kolomnaam expliciet: de casing-conversie zou er "name_i_18n" van maken. */
    nameI18n: jsonb("name_i18n").$type<{ nl?: string; de?: string; en?: string; es?: string }>(),
    /** Vrije specs (afwerking, materiaal, …) voor invulpatronen in copy_blocks. */
    specs: jsonb().$type<Record<string, string | number>>(),
    /** Het merk waar dit product van is. Leeg = eigen assortiment. */
    brandId: uuid().references((): AnyPgColumn => brands.id, { onDelete: "set null" }),
    /**
     * De keuze-assen van dit product, in weergavevolgorde. Elke uitvoering in
     * `product_variants` kiest per as één waarde. Leeg = product zonder assen.
     *   [{ key: "kleur", label: "Kleur", values: [{ value: "GM", label: "Gunmetal" }] }]
     *
     * `imageUrl` op een waarde is het kleine plaatje bij de keuze — een
     * kleurstaal, of een tekeningetje van de wandarm. Bij kleuren mag het leeg
     * blijven: dan valt de weergave terug op de foto van de uitvoering zelf,
     * die per kleur toch al anders is.
     */
    optionAxes: jsonb().$type<
      Array<{
        key: string;
        label: string;
        values: Array<{ value: string; label: string; imageUrl?: string | null }>;
      }>
    >(),
    /** Installatiehandleidingen, tekeningen en andere documentatie. */
    attachments: jsonb().$type<CatalogAttachment[]>().notNull().default(sql`'[]'::jsonb`),
    ...timestamps,
  },
  (t) => [
    index("products_collection_idx").on(t.collection),
    index("products_brand_idx").on(t.brandId),
    index("products_category_idx").on(t.category),
    index("products_name_idx").on(t.name),
    uniqueIndex("products_holded_id_idx").on(t.holdedProductId),
    // Partieel uniek: lege sku/barcode komt voor (o.a. 940 producten zonder
    // barcode), dus alleen ingevulde waarden moeten uniek zijn.
    uniqueIndex("products_sku_uidx")
      .on(t.sku)
      .where(sql`sku is not null and sku <> ''`),
    uniqueIndex("products_barcode_uidx")
      .on(t.barcode)
      .where(sql`barcode is not null and barcode <> ''`),
    uniqueIndex("products_slug_uidx")
      .on(t.slug)
      .where(sql`slug is not null and slug <> ''`),
  ],
);

/**
 * Uitvoeringen van een product: één rij per verkoopbaar artikel.
 *
 * Een merkproduct staat één keer in de lijst ("Edition lage opbouw
 * wastafelmengkraan") en heeft daaronder zijn kleuren, modellen en maten, elk
 * met een eigen leverancierscode, eigen prijs en eigen foto. Zonder dat zouden
 * de drie Brauer-catalogi bijna 10.000 losse regels opleveren in plaats van
 * ± 690 producten.
 *
 * `products.additionalSizes` blijft hiervan de afgeleide weergave (zie
 * lib/variants.ts): dat veld wordt op ~40 plekken gelezen — de maatkiezer op de
 * offerteregel, de portal-prijzen voor de website, de prijslijst-PDF,
 * /bestellen, /scan — en die blijven daardoor ongewijzigd werken.
 *
 * Voorraad staat hier wél als kolom maar wordt NIET automatisch geboekt: verkoop
 * en inkoop schrijven `products.stockQty`. Merkartikelen zijn `order_only`, dus
 * dat levert nu niets op en zou de gevoeligste code in de repo raken.
 */
export const productVariants = pgTable(
  "product_variants",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    productId: uuid()
      .notNull()
      .references((): AnyPgColumn => products.id, { onDelete: "cascade" }),
    /** Gedenormaliseerd vanaf het product — nodig voor de unieke index op (merk, code). */
    brandId: uuid().references((): AnyPgColumn => brands.id, { onDelete: "set null" }),
    /** De code van de leverancier, genormaliseerd. Dit is de import-sleutel én
     * wat er op de bestelling naar de leverancier gaat. Bv. "5-GM-001-HD5". */
    code: text().notNull(),
    /** Onze eigen code, met het merk-voorvoegsel: "BRA-5-GM-001-HD5". */
    sku: text(),
    barcode: text(),
    /** Leesbare samenvatting, afgeleid uit `options`: "Gunmetal · Hendel E". */
    label: text().notNull(),
    /** De keuze per as: { kleur: "GM", model: "HD5" }. Sleutels = products.optionAxes[].key. */
    options: jsonb().$type<Record<string, string>>().notNull().default(sql`'{}'::jsonb`),
    /** Verkoopprijs particulier, ex. btw. */
    priceEur: numeric({ precision: 14, scale: 4 }),
    /** De rauwe adviesprijs zoals geïmporteerd; `priceEur` mag daarvan afwijken. */
    listPriceEur: numeric({ precision: 14, scale: 4 }),
    tradePriceEur: numeric({ precision: 14, scale: 4 }),
    dealerPriceEur: numeric({ precision: 14, scale: 4 }),
    /** Gebruikte inkoopkorting op de adviesprijs, in procenten. */
    discountPct: numeric({ precision: 6, scale: 2 }),
    purchaseCostEur: numeric({ precision: 14, scale: 2 }),
    costEur: numeric({ precision: 14, scale: 2 }),
    /** Eigen foto van deze uitvoering — bij kleuren is dat de hele reden. */
    imageUrl: text(),
    /** Extra foto's (sfeer, detail) van deze uitvoering — publieke URL's, na de hoofdfoto. */
    images: jsonb().$type<string[]>(),
    stockQty: numeric({ precision: 14, scale: 3 }),
    availability: productAvailability().notNull().default("order_only"),
    isActive: boolean().notNull().default(true),
    sortOrder: integer().notNull().default(0),
    specs: jsonb().$type<Record<string, string | number>>(),
    /** Bestand + regelnummer van de laatste import, om een waarde te kunnen herleiden. */
    sourceRef: text(),
    lastImportedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("product_variants_product_idx").on(t.productId),
    index("product_variants_code_idx").on(t.code),
    // Dezelfde leverancierscode mag binnen één merk maar één keer bestaan. Dit
    // is wat een herhaalde import onschadelijk maakt.
    uniqueIndex("product_variants_brand_code_uidx").on(t.brandId, t.code),
    uniqueIndex("product_variants_sku_uidx")
      .on(t.sku)
      .where(sql`sku is not null and sku <> ''`),
  ],
);

/* ------------------------------------------------ consignatie bij wederverkopers */

/**
 * Consignatievoorraad bij een wederverkoper (dealer/winkel die onze producten
 * verkoopt). Eén regel per (wederverkoper × product). "Neerleggen" haalt het van
 * onze eigen voorraad (`products.stockQty`) af en zet het hier als geplaatst;
 * bij verkoop door de dealer stijgt `qtySold` (→ onze omzet tegen dealerprijs).
 * Nu-in-winkel = qtyPlaced − qtySold. Bedragen ex. btw.
 */
export const consignments = pgTable(
  "consignments",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    /** De wederverkoper (contact met type "reseller"). */
    resellerId: uuid()
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    productId: uuid().references(() => products.id, { onDelete: "set null" }),
    /** Naam/SKU/eenheid-snapshot (voor als het product later wijzigt/verdwijnt). */
    productName: text().notNull(),
    sku: text(),
    unit: text(),
    /** Dealerprijs-snapshot bij plaatsing (ex. btw). */
    dealerPriceEur: numeric({ precision: 14, scale: 4 }),
    /** Kostprijs-snapshot (landed) — voor de dealermarge. */
    costEur: numeric({ precision: 14, scale: 2 }),
    /** Totaal aantal dat naar deze dealer is gegaan. */
    qtyPlaced: numeric({ precision: 14, scale: 3 }).notNull().default("0"),
    /** Aantal dat de dealer heeft verkocht (→ onze omzet). */
    qtySold: numeric({ precision: 14, scale: 3 }).notNull().default("0"),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    index("consignments_reseller_idx").on(t.resellerId),
    index("consignments_product_idx").on(t.productId),
    uniqueIndex("consignments_reseller_product_idx").on(t.resellerId, t.productId),
  ],
);

/* ------------------------------------------------------ samples (staaltjes) */

/**
 * Sample-logboek: elke uitgifte van een staaltje (zelfde SKU als het product).
 * "Uitgeven" verlaagt `products.sampleStockQty` en zet een regel op `out` met €5
 * borg. Bij retour (`returned`) komt de borg + voorraad terug; bij verkoop
 * (`sold`) blijft de sample weg en is de borg definitief (omzet). "Waar zijn de
 * samples" = regels met status `out`, per ontvanger.
 */
/**
 * Inloglink voor in de mail: één klik in plaats van je wachtwoord opzoeken.
 *
 * Bewust géén automatische login op de link zelf. Mailscanners van Gmail en
 * Outlook halen links vooraf op; een GET die inlogt zou dan een sessie voor de
 * scanner aanmaken en de link opbranden. De link opent een pagina met één knop.
 */
export const loginTokens = pgTable(
  "login_tokens",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text().notNull().unique(),
    /** Waar de link vandaan kwam (bv. "inkoopfactuur-melding") — om na te zoeken. */
    purpose: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    lastUsedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [index("login_tokens_user_idx").on(t.userId)],
);

/**
 * Leveranciers van vaste lasten (energie, water, telefonie, verzekering,
 * boekhouder, huur). Hun facturen horen bij géén project, dus de controle op een
 * werf-/projectreferentie wordt voor hen overgeslagen — anders krijgt elke
 * energierekening een waarschuwing die nergens over gaat.
 *
 * De lijst groeit vanzelf: vink bij het goedkeuren "algemene kosten" aan en de
 * leverancier komt erin.
 */
export const overheadSuppliers = pgTable("overhead_suppliers", {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  /** Genormaliseerde naam (kleine letters, zonder leestekens) — de sleutel. */
  supplierKey: text().notNull().unique(),
  supplierName: text().notNull(),
  taxId: text(),
  note: text(),
  createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
  ...timestamps,
});

/** Naam → sleutel voor {@link overheadSuppliers}. */
export function overheadSupplierKey(naam: string): string {
  return naam
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^0-9a-z]/gi, "")
    .toLowerCase();
}

export const sampleMovements = pgTable(
  "sample_movements",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    productId: uuid().references(() => products.id, { onDelete: "set null" }),
    productName: text().notNull(),
    sku: text(),
    unit: text(),
    /** Ontvanger (klant/wederverkoper) — optioneel als alleen een naam bekend is. */
    recipientId: uuid().references(() => contacts.id, { onDelete: "set null" }),
    recipientName: text(),
    qty: numeric({ precision: 10, scale: 2 }).notNull().default("1"),
    /** Borg per sample (ex. btw). */
    depositEur: numeric({ precision: 10, scale: 2 }).notNull().default("5"),
    status: sampleMovementStatus().notNull().default("out"),
    date: date().notNull(),
    /** Optioneel gekoppeld document (offerte/factuur) waarop de sample staat. */
    documentId: uuid(),
    note: text(),
    ...timestamps,
  },
  (t) => [
    index("sample_movements_product_idx").on(t.productId),
    index("sample_movements_recipient_idx").on(t.recipientId),
    index("sample_movements_status_idx").on(t.status),
  ],
);

/**
 * Voorraad die eraf gaat zonder verkoop: showroommodel, eigen gebruik, breuk.
 *
 * Bestaat omdat voorraad alleen via een verkoopfactuur kon dalen. Wie een bank
 * in de showroom zette, paste het aantal met de hand aan op het product — geen
 * spoor van waarom, door wie, en de kostprijs verdween stil uit de
 * voorraadwaarde. Elke afboeking legt hier de kostprijs van dat moment vast,
 * want de kostprijs op het product kan later wijzigen.
 */
export const stockWriteoffs = pgTable(
  "stock_writeoffs",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    productId: uuid().references(() => products.id, { onDelete: "set null" }),
    /** Naam en SKU meegeschreven: een verwijderd product mag de historie niet wissen. */
    productName: text().notNull(),
    sku: text(),
    qty: numeric({ precision: 14, scale: 3 }).notNull(),
    reason: stockWriteoffReason().notNull().default("showroom"),
    /** Kostprijs per stuk op het moment van afboeken. */
    unitCostEur: numeric({ precision: 14, scale: 2 }),
    /** qty x unitCostEur — vastgelegd, niet herrekend. */
    totalCostEur: numeric({ precision: 14, scale: 2 }),
    /** Optioneel op een project geboekt (bv. de showroom als project). */
    projectId: uuid().references(() => projects.id, { onDelete: "set null" }),
    /** De kostenregel die hierbij op het project is gezet, zodat terugdraaien 'm meeneemt. */
    projectCostId: uuid(),
    date: date().notNull(),
    note: text(),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Gezet bij terugdraaien; de regel blijft staan als spoor. */
    reversedAt: timestamp({ withTimezone: true }),
    reversedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("stock_writeoffs_product_idx").on(t.productId),
    index("stock_writeoffs_date_idx").on(t.date),
    index("stock_writeoffs_project_idx").on(t.projectId),
  ],
);

export type StockWriteoff = typeof stockWriteoffs.$inferSelect;


/* -------------------------------------------------------------------- deals */

export const deals = pgTable(
  "deals",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    title: text().notNull(),
    type: dealType().notNull().default("renovation"),
    stage: dealStage().notNull().default("lead"),
    valueEur: numeric({ precision: 14, scale: 2 }),
    probability: integer().notNull().default(10), // 0–100
    contactId: uuid().references(() => contacts.id, { onDelete: "set null" }),
    companyId: uuid().references(() => companies.id, { onDelete: "set null" }),
    propertyId: uuid().references(() => properties.id, { onDelete: "set null" }),
    ownerId: uuid().references(() => users.id, { onDelete: "set null" }),
    expectedCloseDate: date(),
    closedAt: timestamp({ withTimezone: true }),
    description: text(),
    ...timestamps,
  },
  (t) => [
    index("deals_stage_idx").on(t.stage),
    index("deals_owner_idx").on(t.ownerId),
    index("deals_contact_idx").on(t.contactId),
  ],
);

/* --------------------------------------------------- documents (quotes/invoices) */

export type DocumentLineItem = {
  name: string;
  description?: string;
  units: number;
  /** Eenheid van `units` (m², m, stuk, punt, forfait) — puur voor de weergave. */
  unit?: string;
  price: number; // unit price, EUR, ex. VAT (before discount)
  /** Line discount, percent (0–100). */
  discount?: number;
  taxRate?: number; // IVA percent, e.g. 21 / 10 / 4
  /** Line category — drives the default VAT (materiaal, arbeid, renovatie, ...). */
  category?: string;
  /** Optional link to a catalogue product (snapshot of name/price stays on the line). */
  productId?: string;
  /** Kostprijs per stuk (ex. btw) — bv. voor kozijnen op maat waar geen product
   * met kostprijs aan hangt. Gebruikt voor de marge-weergave. */
  costEur?: number;
  /** Calculator: voorkomt dat begrote bouwkosten nogmaals als geleverde producten meetellen. */
  pricingBasis?: "construction" | "catalog";
  /** Kozijn-calculator (import): leveranciersprijs + marge% waaruit costEur/price
   * zijn berekend (leverancier × 1,55 = kostprijs; × (1+marge%) = verkoop). */
  supplierPriceEur?: number;
  marginPct?: number;
  /** Fase-sleutel: koppelt deze regel aan een fase van de offerte (bv. "1"),
   * zodat we per fase kunnen factureren. Kan vooraf of achteraf toegekend worden. */
  phase?: string;
  /** Verrekenregel: verwijst naar de aanbetaling/voorschot-factuur (documents.id)
   * die met deze (negatieve) regel wordt weggestreept. Zo weten we welke
   * aanbetaling verrekend is. */
  advanceRef?: string;
  /** Flex-Surfaces-calculator: deze regel is een paneel direct uit China tegen de
   * vaste prijslijst (lib/flex-surfaces). Een offerte met zulke regels krijgt de
   * Flex-Surfaces-opmaak. Bewust geen productId: dit komt niet uit onze voorraad. */
  flex?: FlexLineMeta;
};

export type FlexLineMeta = {
  ref: string;
  lengthMm: number;
  widthMm: number;
  /** FOB China, of zeevracht tot een haven. */
  delivery: "fob" | "port";
  /** "Valencia, Spain" — bij levering tot de haven. */
  port?: string;
};

/** Geordende fase-definitie op een offerte/factuur (voor naam/volgorde/planning). */
export type DocumentPhase = {
  /** Stabiele sleutel die op de regels (`DocumentLineItem.phase`) verwijst. */
  key: string;
  label: string;
  /** Geplande factuurdatum (optioneel) — "YYYY-MM-DD". */
  plannedDate?: string;
  note?: string;
};

/**
 * Bewijs van ondertekening bij een aannemingsovereenkomst.
 *
 * `snapshot` is een bevroren kopie van precies wat de klant op het scherm had:
 * regels, totalen, betalingsschema en de artikelen letterlijk. Die wordt na het
 * wegschrijven NOOIT meer aangeraakt — anders wijst `acceptedAt` naar tekst die
 * inmiddels is bijgewerkt, en dat is precies het gat waar de discussie na afloop
 * doorheen glipt. `consentTexts` bewaart de zin naast elk vinkje, niet alleen de
 * sleutel: "hij vinkte vakje 2 aan" is geen bewijs, de zin wel.
 */
export type DocumentSignature = {
  signedAt: string;
  name: string;
  email: string;
  /** NIE/NIF zoals de klant zelf invulde (alleen gevraagd als contacts.taxId leeg was). */
  taxId: string | null;
  lang: "nl" | "en" | "es";
  confirmed: string[];
  consentTexts: { key: string; text: string }[];
  termsVersion: string;
  snapshotSha256: string;
  snapshot: DocumentSignatureSnapshot;
  ip: string | null;
  userAgent: string | null;
  /** Pad in de private bucket; null als het renderen faalde (de PDF is afgeleid). */
  pdfPath: string | null;
};

export type DocumentSignatureSnapshot = {
  docNumber: string | null;
  title: string | null;
  items: DocumentLineItem[];
  notes: string | null;
  subtotalEur: string;
  taxEur: string;
  totalEur: string;
  paymentSchedule: { label: string; pct: number; amountEur: number }[] | null;
  articles: string[];
};

/**
 * Lichte variant voor een gewone offerte: één klik blijft één klik, maar we
 * leggen wél vast wat er op dat moment stond en vanaf waar geklikt is.
 */
export type DocumentAcceptRecord = {
  acceptedAt: string;
  snapshotSha256: string;
  snapshot: DocumentSignatureSnapshot;
  ip: string | null;
  userAgent: string | null;
};

export const documents = pgTable(
  "documents",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    kind: documentKind().notNull().default("estimate"),
    docNumber: text(), // e.g. "EST-2026-0001" / Holded's number
    status: documentStatus().notNull().default("draft"),
    title: text(),
    contactId: uuid().references(() => contacts.id, { onDelete: "set null" }),
    companyId: uuid().references(() => companies.id, { onDelete: "set null" }),
    dealId: uuid().references(() => deals.id, { onDelete: "set null" }),
    propertyId: uuid().references(() => properties.id, { onDelete: "set null" }),
    projectId: uuid().references((): AnyPgColumn => projects.id, { onDelete: "set null" }),
    issueDate: date(),
    dueDate: date(),
    currency: text().notNull().default("EUR"),
    subtotalEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    taxEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    totalEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    paidEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    items: jsonb().$type<DocumentLineItem[]>().notNull().default(sql`'[]'::jsonb`),
    /** Offerte: geordende fase-definities (naam/volgorde/planning). Regels verwijzen
     * via `DocumentLineItem.phase` naar `key`. Leeg = niet in fases opgedeeld. */
    phases: jsonb().$type<DocumentPhase[]>(),
    /** Gecalculeerde offerte: het betalingsschema (label, % en bedrag ex btw per
     * termijn) — bij akkoord worden hieruit de termijn-proforma's klaargezet. */
    paymentSchedule: jsonb().$type<{ label: string; pct: number; amountEur: number }[]>(),
    /** Factuur: welke offerte-fase deze (deel)factuur dekt — zodat de offerte per
     * fase 'gefactureerd' kan tonen. Null = niet fase-gebaseerd (bv. percentage). */
    coveredPhase: text(),
    notes: text(),
    /** Bijlagen (bv. kozijn-tekeningen van de leverancier) — meegestuurd in de
     * offerte-mail naar de klant. Opgeslagen in de private storage-bucket. */
    attachments: jsonb().$type<
      Array<{ name: string; path: string; size: number; contentType: string; uploadedAt: string }>
    >(),
    /** Sent to the client (status moved to "sent"). */
    sentAt: timestamp({ withTimezone: true }),
    /** Random token for the public accept/reject page (/offerte/[token]). */
    acceptToken: text(),
    acceptedAt: timestamp({ withTimezone: true }),
    rejectedAt: timestamp({ withTimezone: true }),
    rejectReason: text(),
    /** Klantlink verloopt. Zonder dit leeft een token eeuwig; de offerte zelf is
     * volgens de voorbehouden 30 dagen geldig, de link krijgt wat ruimte (45
     * dagen) zodat een verlopen link een uitzondering is en geen dagelijks gedoe. */
    acceptTokenExpiresAt: timestamp({ withTimezone: true }),
    /** Volledige verbouwing: de klant tekent (naam + bevestiging per onderwerp)
     * in plaats van één klik op akkoord. Wordt automatisch gezet bij offertes uit
     * de prijzenboek-calculator; handmatig aan/uit op de offertepagina. */
    requiresContract: boolean().notNull().default(false),
    /** Het ondertekeningsbewijs; null zolang er niet getekend is. */
    signature: jsonb().$type<DocumentSignature>(),
    /** Gewone (niet-contract) acceptatie: wat er stond en waarvandaan geklikt is. */
    acceptRecord: jsonb().$type<DocumentAcceptRecord>(),
    /** Getekend = op slot: bewerken en verwijderen geweigerd. Ontgrendelen kan,
     * maar alleen met een reden die als activity wordt vastgelegd — een slot dat
     * geruisloos opengaat is erger dan geen slot. */
    lockedAt: timestamp({ withTimezone: true }),
    unlockedAt: timestamp({ withTimezone: true }),
    unlockedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Voor pakbonnen: op dit moment is de voorraad afgeboekt (één keer). */
    stockAppliedAt: timestamp({ withTimezone: true }),
    /** Offerte: producten alvast gereserveerd (vóór acceptatie) — telt mee als
     * gereserveerde voorraad zodat je ziet wat besteld moet worden. */
    reservedAt: timestamp({ withTimezone: true }),
    /** Bron-offerte: op een factuur (of deelfactuur) verwijst dit naar de offerte
     * waaruit hij is gemaakt. Zo weet een offerte welke factu(u)r(en) eraan hangen
     * en kunnen we "Gefactureerd" tonen — ook bij deelfacturen. Geen harde FK
     * (soft link) zodat verwijderen niet cascadeert. */
    sourceDocumentId: uuid(),
    /** Aanbetaling/voorschot: deze factuur is een aanbetaling op een project die
     * later op de eindfactuur verrekend wordt. */
    isAdvance: boolean().notNull().default(false),
    /** BTW verlegd (inversión del sujeto pasivo): factuur zonder BTW (0%) + de
     * wettelijke vermelding op de PDF. */
    vatReverseCharge: boolean().notNull().default(false),
    /** Aanbetaling: moment waarop deze is verrekend op een eindfactuur (null = nog
     * openstaand/te verrekenen). */
    advanceSettledAt: timestamp({ withTimezone: true }),
    /** Pakbon: moment van afleveren. Een pakbon kent alleen klaargezet → afgeleverd
     * (geen factuurstatussen). */
    deliveredAt: timestamp({ withTimezone: true }),
    /** Factuur: moment waarop de laatste betaalherinnering is verstuurd (zodat we
     * niet dagelijks blijven mailen). */
    paymentReminderAt: timestamp({ withTimezone: true }),
    /** Factuur: hoeveel herinneringen al verstuurd (0=geen, 1=1e, 2=2e, 3=aanmaning). */
    reminderLevel: integer().notNull().default(0),
    /** Factuur/levering: review-verzoek verstuurd op (zodat we maar één keer vragen). */
    reviewRequestedAt: timestamp({ withTimezone: true }),
    /** Externe factuur (bv. van zusterbedrijf Creadores, alleen ter registratie
     * op een project): telt als omzet-registratie maar mag NOOIT naar Habitats
     * Holded gepusht worden — het is geen omzet van Habitat zelf. */
    isExternal: boolean().notNull().default(false),
    /** Convenience copy of the Holded id; the source of truth mapping lives in holded_sync_map. */
    holdedId: text(),
    ...timestamps,
  },
  (t) => [
    index("documents_kind_idx").on(t.kind),
    index("documents_status_idx").on(t.status),
    index("documents_contact_idx").on(t.contactId),
    uniqueIndex("documents_holded_id_idx").on(t.holdedId),
    uniqueIndex("documents_accept_token_idx").on(t.acceptToken),
    index("documents_deal_idx").on(t.dealId),
    index("documents_kind_issue_idx").on(t.kind, t.issueDate),
    index("documents_project_idx").on(t.projectId),
    index("documents_company_idx").on(t.companyId),
    index("documents_source_doc_idx").on(t.sourceDocumentId),
    // Nog niet uniek: er staat één historisch dubbel factuurnummer in
    // (F260008, twee verschillende facturen). Uniek maken zodra dat is
    // rechtgezet — zie drizzle/README.md.
    index("documents_kind_docnumber_idx").on(t.kind, t.docNumber),
  ],
);

/* ------------------------------------------------------------- projecten */
/* Projecten zoals in Holded — een container voor werkzaamheden/uren/kosten   */
/* over één klus heen. (Onze `deals` zijn salesgericht; projecten zijn meer  */
/* uitvoeringsgericht en kunnen aan documenten/inkoop gekoppeld worden.)    */

export const projects = pgTable(
  "projects",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text().notNull(),
    description: text(),
    /** Soort project: "sales" (productgedreven, default) of "construction" (bouw/werkzaamheden). */
    kind: projectKind().notNull().default("sales"),
    /** Afgesproken aanneemprijs (ex. BTW), optioneel. Indien gezet is dit het
     * omzetdoel; anders valt het doel terug op het offertetotaal. */
    contractPriceEur: numeric({ precision: 14, scale: 2 }),
    /**
     * Aanneemprijs is alleen een begroting: er wordt afgerekend op werkelijke
     * kosten (regie). De eindafrekening wordt dan al het doorbelaste werk +
     * producten + meerwerk, min wat al gefactureerd of vooruitbetaald is —
     * niet de aanneemprijs. Silvestre, Nick 03-12-2026.
     */
    contractIsBudget: boolean().notNull().default(false),
    /** Begrote uren (optioneel) — om uren-voortgang tegen af te zetten. */
    budgetHours: numeric({ precision: 8, scale: 2 }),
    /** Onvoorzien-percentage op de begroting (bv. 8) — als aparte regel meegerekend. */
    contingencyPct: numeric({ precision: 5, scale: 2 }),
    /** Datum van de aannemingsovereenkomst — komt op het voorschotverzoek te
     *  staan ("conform overeenkomst 12-07-2026"). */
    contractDate: date(),
    /** Opslagpercentage op gewerkte uren (bovenop kostprijs, bv. 15). Bepaalt de
     * verkoopwaarde van de uren: kost × (1 + pct). Leeg = de standaard (15%). */
    laborMarginPct: numeric({ precision: 5, scale: 2 }),
    /** Idem voor inkoop bij derden (inkooporders + losse projectkosten): die wordt
     * doorbelast tegen kost × (1 + pct). Leeg = de standaard (15%). */
    purchaseMarginPct: numeric({ precision: 5, scale: 2 }),
    /** Werf/adres-alias(sen) voor automatische factuurherkenning (komma-gescheiden,
     * bv. "Cap Negre, Cap Negre nº53"). Zo herkent de AI een bouwfactuur met de
     * werf-naam als dit project. */
    siteAlias: text(),
    /** Korte code/sleutel uit Holded (bv. "VER"). */
    code: text(),
    color: text(),
    /** "active" | "archived" — eenvoudig vrij veld voor nu. */
    status: text().notNull().default("active"),
    /** Eigenaar (verantwoordelijke medewerker). */
    ownerId: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Belangrijkste klant van het project (optioneel). */
    contactId: uuid().references(() => contacts.id, { onDelete: "set null" }),
    /** Eventueel gekoppeld aan een pand. */
    propertyId: uuid().references(() => properties.id, { onDelete: "set null" }),
    startDate: date(),
    endDate: date(),
    holdedProjectId: text(),
    ...timestamps,
  },
  (t) => [
    index("projects_status_idx").on(t.status),
    index("projects_owner_idx").on(t.ownerId),
    uniqueIndex("projects_holded_id_idx").on(t.holdedProjectId),
  ],
);

/* ------------------------------------------------ purchase orders (inkoop) */

export type PurchaseOrderLineItem = {
  name: string;
  sku?: string;
  /** Link to the catalogue product this line replenishes. */
  productId?: string;
  units: number;
  /** Unit price in the order's `currency` (often USD for the China suppliers). */
  unitPrice: number;
  note?: string;
};

/** An uploaded source document (proforma invoice / PI PDF) stored in Supabase. */
export type PurchaseOrderAttachment = {
  name: string;
  /** Storage object path (private bucket — fetch a signed URL on demand). */
  path: string;
  size?: number;
  uploadedAt?: string;
};

/**
 * Incoming supplier orders ("binnenkomende bestellingen") — e.g. the China
 * proforma invoices from KingKonree / Magic Stone. When a PO is marked
 * `received`, each line's `units` is added to its product's `stockQty`.
 */
export const purchaseOrders = pgTable(
  "purchase_orders",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    supplier: text().notNull(),
    /** Soort inkoopdocument: "order" (bestelling met regels/voorraad) of
     * "invoice" (binnengekomen factuur/bon — bv. van een werknemer of voor
     * materialen — met alleen een bedrag, geen voorraadregels). */
    kind: text().notNull().default("order"),
    /** Optioneel gekoppeld project — telt dan mee als materiaal/inkoopkost op de klus. */
    projectId: uuid().references((): AnyPgColumn => projects.id, { onDelete: "set null" }),
    /** Gekoppeld als arbeid/uren (bv. een bouwer-factuur): telt dan als arbeidskost
     * (via een uren-regel) i.p.v. materiaal, om dubbeltelling te voorkomen. */
    countAsLabor: boolean().notNull().default(false),
    /** Hoe deze factuur/bon betaald is: contant of per factuur (bank). Telt mee
     *  in het contant/factuur-overzicht van het project. Nick 04-12-2026. */
    paymentMethod: paymentMethod().notNull().default("invoice"),
    /** AI-suggestie bij binnenkomst: voorgesteld project om aan te koppelen. */
    suggestedProjectId: uuid().references((): AnyPgColumn => projects.id, { onDelete: "set null" }),
    /** AI-suggestie: 'labor' (uren) of 'material'. */
    suggestedKind: text(),
    /** AI-suggestie: aantal uren (bij arbeid). */
    suggestedHours: numeric({ precision: 8, scale: 2 }),
    /** Supplier's order / proforma-invoice number. */
    reference: text(),
    status: purchaseOrderStatus().notNull().default("ordered"),
    currency: text().notNull().default("EUR"),
    orderDate: date(),
    expectedDate: date(),
    receivedAt: timestamp({ withTimezone: true }),
    /** Vervaldatum van de inkoopfactuur — wanneer die betaald moet zijn. */
    dueDate: date(),
    /** Gezet zodra de inkoopfactuur volledig betaald is (null = openstaand). */
    paidAt: timestamp({ withTimezone: true }),
    /** Reeds betaald bedrag — voor deelbetalingen / Holded-sync. */
    paidEur: numeric({ precision: 14, scale: 2 }),
    /** Factuurtotaal (incl. btw) bij een factuur/bon; bij een bestelling met
     *  catalogusregels de som van de regels (inkoopprijzen, dus al ex. btw). */
    total: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    /** Subtotaal (ex. btw). Door Holded/AI geleverd; kan null zijn — gebruik nooit
     *  rauw `total` als kost, maar `poExVat()` uit `lib/purchase-orders.ts`. */
    subtotal: numeric({ precision: 14, scale: 2 }),
    /** BTW-bedrag, in `currency`. */
    tax: numeric({ precision: 14, scale: 2 }),
    items: jsonb().$type<PurchaseOrderLineItem[]>().notNull().default(sql`'[]'::jsonb`),
    attachments: jsonb().$type<PurchaseOrderAttachment[]>().notNull().default(sql`'[]'::jsonb`),
    notes: text(),
    /** Set once stock has been added, so we never double-count. */
    stockAppliedAt: timestamp({ withTimezone: true }),
    /** When this PO mirrors a Holded purchase document, its id (for idempotent sync). */
    holdedId: text(),
    /**
     * Handmatige boeking naar Holded (knop "Boek in Holded"), als concept.
     * posting = POST onderweg; unknown = antwoord kwijt (nooit opnieuw posten,
     * alleen terugzoeken); sent = staat erin en bedragen gecontroleerd.
     */
    holdedPushStatus: text(),
    holdedPushAt: timestamp({ withTimezone: true }),
    holdedPushError: text(),
    /** De regels zoals ze naar Holded gingen (rekening, btw, project per regel). */
    holdedPushLines: jsonb().$type<HoldedPushSnapshot>(),
    /** Het voorstel van het systeem — verschil met holdedPushLines = hoe vaak het
     *  voorstel aangepast moest worden (maatstaf voor later automatisch boeken). */
    holdedPushProposed: jsonb().$type<HoldedPushSnapshot>(),
    /** Container nummer (bv. YMMU1441857) — voor auto-link van facturen. */
    containerRef: text(),
    /** Shipment / booking referentie (bv. ZMI2600251) — voor auto-link. */
    shipmentRef: text(),
    /**
     * Cached landed-cost-berekening (laatst toegepast).
     * Format: { factoryTotal, overheadTotal, ratio, appliedAt, breakdown: [{ category, amount }] }
     */
    landedCostSummary: jsonb().$type<{
      factoryTotalEur: number;
      overheadTotalEur: number;
      ratio: number;
      appliedAt: string;
      breakdown: Array<{ category: string; amount: number; attachmentCount: number }>;
    }>(),
    ...timestamps,
  },
  (t) => [
    index("purchase_orders_status_idx").on(t.status),
    index("purchase_orders_supplier_idx").on(t.supplier),
    uniqueIndex("purchase_orders_holded_id_idx").on(t.holdedId),
    index("purchase_orders_container_ref_idx").on(t.containerRef),
    index("purchase_orders_shipment_ref_idx").on(t.shipmentRef),
    index("purchase_orders_project_idx").on(t.projectId),
    // "Nog te betalen" is de veelgevraagde helft — partieel op paid_at is null.
    index("purchase_orders_paid_idx")
      .on(t.paidAt)
      .where(sql`paid_at is null`),
    index("purchase_orders_suggested_project_idx").on(t.suggestedProjectId),
    index("purchase_orders_order_date_idx").on(t.orderDate),
    index("purchase_orders_due_date_idx").on(t.dueDate),
  ],
);

/* ----------------------------------------- ploeg, uren & projectkosten (job-costing) */

/**
 * De ploeg ("de jongens") — arbeiders met een kostentarief per uur. Los van de
 * CRM-loginaccounts (`users`); dit zijn de uitvoerders op de klus.
 */
export const workers = pgTable(
  "workers",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    name: text().notNull(),
    /** Functie/rol (bv. tegelzetter, schilder). Vrij veld. */
    role: text(),
    /** Kostentarief per uur (ex. BTW) bij betaling PER FACTUUR — wat hij ons kost. */
    hourlyCostEur: numeric({ precision: 12, scale: 6 }),
    /**
     * Kostentarief per uur bij CONTANTE betaling. Vaak lager dan het
     * factuurtarief; stond eerder als een tweede ploegkaart met dezelfde naam in
     * de lijst (imad € 24 per factuur naast imad € 20 contant), waardoor zijn
     * uren over twee kaarten verspreid raakten en geen van beide compleet was.
     * Leeg = geen apart contant tarief, dan geldt {@link hourlyCostEur}.
     */
    hourlyCostCashEur: numeric({ precision: 12, scale: 6 }),
    /** Standaard betaalwijze (contant/factuur) — per urenregel te overschrijven. */
    defaultPaymentMethod: paymentMethod().notNull().default("cash"),
    /** Taal van het urenportaal voor deze arbeider: "nl" | "es" | "en". */
    portalLang: text().notNull().default("es"),
    portalInvoiceEnabled: boolean().notNull().default(false),
    /** Factuurgegevens die de bouwer in het urenportaal invulde (naam, NIF,
     *  adres, IBAN, btw/IRPF, laatste nummer). Bewaard bij elke poging, zodat
     *  hij ze nooit opnieuw hoeft te typen — ook als indienen mislukte. */
    invoiceProfile: jsonb().$type<Record<string, string | number | null>>(),
    active: boolean().notNull().default(true),
    notes: text(),
    ...timestamps,
  },
  (t) => [index("workers_active_idx").on(t.active)],
);

/**
 * Urenportaal-links: één persoonlijke link per arbeider PER PROJECT
 * (/uren/[token]). De ploeg wordt zo aan een project "verwezen" — de link laat
 * alleen op dát project uren schrijven. Werkt iemand op twee projecten, dan
 * krijgt hij twee links. Verwijderen = intrekken.
 */
export const workerPortalLinks = pgTable(
  "worker_portal_links",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    workerId: uuid()
      .notNull()
      .references(() => workers.id, { onDelete: "cascade" }),
    projectId: uuid()
      .notNull()
      .references((): AnyPgColumn => projects.id, { onDelete: "cascade" }),
    token: text().notNull(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("worker_portal_links_token_idx").on(t.token),
    uniqueIndex("worker_portal_links_worker_project_idx").on(t.workerId, t.projectId),
    index("worker_portal_links_project_idx").on(t.projectId),
  ],
);

/** Weekstaten blijven buiten de kosten/inkoop tot expliciete kantoorcontrole. */
export const workerWeekSheets = pgTable("worker_week_sheets", {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  workerId: uuid().notNull().references(() => workers.id, { onDelete: "restrict" }),
  projectId: uuid().notNull().references((): AnyPgColumn => projects.id, { onDelete: "restrict" }),
  weekStart: date().notNull(),
  status: text().notNull().default("draft"),
  version: integer().notNull().default(1),
  days: jsonb().$type<WeekDay[]>().notNull(),
  roster: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  holdedSyncStatus: text(),
  holdedSyncError: text(),
  holdedSyncAttemptAt: timestamp({ withTimezone: true }),
  hourlyRate: numeric({ precision: 12, scale: 6 }).notNull().default("0"),
  paymentMethod: paymentMethod().notNull().default("invoice"),
  submittedAt: timestamp({ withTimezone: true }),
  reviewedAt: timestamp({ withTimezone: true }),
  reviewedBy: uuid().references(() => users.id, { onDelete: "set null" }),
  reviewNote: text(),
  history: jsonb().$type<WeekEvent[]>().notNull().default(sql`'[]'::jsonb`),
  invoice: jsonb().$type<WorkerInvoice>(),
  invoiceStatus: text(),
  invoiceKey: text(),
  invoiceReviewNote: text(),
  purchaseOrderId: uuid().references((): AnyPgColumn => purchaseOrders.id, { onDelete: "restrict" }),
  ...timestamps,
}, (t) => [
  uniqueIndex("worker_week_unique_idx").on(t.workerId, t.projectId, t.weekStart),
  uniqueIndex("worker_week_invoice_key_idx").on(t.invoiceKey),
  index("worker_week_review_idx").on(t.status),
  index("worker_week_invoice_review_idx").on(t.invoiceStatus),
  check("worker_week_status_check", sql`${t.status} in ('draft','submitted','returned','approved')`),
  check("worker_week_invoice_status_check", sql`${t.invoiceStatus} is null or ${t.invoiceStatus} in ('submitted','returned','approved')`),
]).enableRLS();

/**
 * Losse factuur uit het urenportaal, zonder uren: aanneemwerk tegen een vaste
 * prijs ("badkamer boven betegeld"). Kantoor keurt hem op de projectpagina goed;
 * dan komt hij als inkoopfactuur (geen uren) op het project.
 */
export const workerLumpInvoices = pgTable("worker_lump_invoices", {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  workerId: uuid().notNull().references(() => workers.id, { onDelete: "restrict" }),
  projectId: uuid().notNull().references((): AnyPgColumn => projects.id, { onDelete: "restrict" }),
  status: text().notNull().default("submitted"),
  version: integer().notNull().default(1),
  invoice: jsonb().$type<WorkerInvoice>().notNull(),
  invoiceKey: text().notNull(),
  reviewNote: text(),
  reviewedAt: timestamp({ withTimezone: true }),
  reviewedBy: uuid().references(() => users.id, { onDelete: "set null" }),
  purchaseOrderId: uuid().references((): AnyPgColumn => purchaseOrders.id, { onDelete: "restrict" }),
  /** Na goedkeuring als concept naar Holded — zelfde statussen als bij een weekfactuur. */
  holdedSyncStatus: text(),
  holdedSyncError: text(),
  holdedSyncAttemptAt: timestamp({ withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex("worker_lump_invoice_key_idx").on(t.invoiceKey),
  index("worker_lump_invoice_project_idx").on(t.projectId, t.status),
  check("worker_lump_invoice_status_check", sql`${t.status} in ('submitted','returned','approved')`),
]).enableRLS();

/**
 * Urenregistratie per project. Arbeidskost van een regel = `hours × hourlyCostEur`
 * (tarief-snapshot, los van latere tariefwijzigingen). `paymentMethod` is
 * informatief + afrekenstatus (`paidAt`); het telt nooit dubbel — arbeid wordt
 * uitsluitend via deze tabel als kost geteld.
 */
export const timeEntries = pgTable(
  "time_entries",
  {
    weekSheetId: uuid().references(() => workerWeekSheets.id, { onDelete: "restrict" }),
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    workerId: uuid().references(() => workers.id, { onDelete: "set null" }),
    /** Naam-snapshot (voor als de worker later verwijderd/gewijzigd wordt). */
    workerName: text(),
    date: date().notNull(),
    hours: numeric({ precision: 6, scale: 2 }).notNull(),
    /** Tarief-snapshot op het moment van invoeren. */
    hourlyCostEur: numeric({ precision: 12, scale: 6 }).notNull().default("0"),
    /**
     * Wat we de arbeider ÉCHT per uur betalen, als dat afwijkt van
     * {@link hourlyCostEur}. Contante uren rekenen we de klant door tegen bv.
     * € 28 terwijl Imad € 20 contant krijgt: `hourlyCostEur` blijft dan het
     * doorberekende tarief (voorschot, klantoverzicht, opslag), dit veld voedt
     * alleen het interne overzicht "wat zijn we zelf kwijt". Leeg = gelijk.
     */
    actualHourlyCostEur: numeric({ precision: 12, scale: 6 }),
    paymentMethod: paymentMethod().notNull().default("cash"),
    /** Gezet zodra afgerekend (contant betaald / factuur voldaan). */
    paidAt: timestamp({ withTimezone: true }),
    /** Bron-inkooporder: als deze uren-regel automatisch is gemaakt door een
     * bouwer-inkooporder als arbeid te koppelen. Zo zijn PO en uren echt verbonden. */
    purchaseOrderId: uuid().references((): AnyPgColumn => purchaseOrders.id, { onDelete: "cascade" }),
    /** Gezet als de arbeider dit zelf via het urenportaal (/uren/[token]) heeft
     * ingevoerd — zodat je in het overzicht ziet wat van de jongens zelf komt. */
    selfLoggedAt: timestamp({ withTimezone: true }),
    /** Portaal-uren tellen pas mee in de kosten na controle door kantoor
     * (goedkeuren op de projectpagina). Regels van kantoor zelf (selfLoggedAt
     * null) zijn impliciet goedgekeurd. */
    approvedAt: timestamp({ withTimezone: true }),
    note: text(),
    ...timestamps,
  },
  (t) => [
    index("time_entries_project_idx").on(t.projectId),
    index("time_entries_worker_idx").on(t.workerId),
    index("time_entries_date_idx").on(t.date),
  ],
);

/**
 * Losse projectkosten die niet via een gekoppelde inkooporder lopen — bv.
 * contant gekochte tegels/lijm of een onderaannemer. Bedragen ex. BTW.
 */
/**
 * Producten die op een project zijn geleverd zónder aparte verkoopfactuur.
 *
 * De producten vallen binnen de aanneemsom, dus je factureert ze niet los. Ze
 * moeten wél van de voorraad af, hun kostprijs hoort in de projectkosten en hun
 * VERKOOPPRIJS in wat je doorbelast — anders lijkt zo'n levering een kale
 * kostenpost en klopt de marge op het project niet.
 *
 * Beide prijzen worden vastgelegd bij het leveren; een prijswijziging achteraf
 * verandert een afgeronde levering niet.
 */
export const projectDeliveries = pgTable(
  "project_deliveries",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    productId: uuid().references(() => products.id, { onDelete: "set null" }),
    /** Naam en SKU meegeschreven: een verwijderd product mag de historie niet wissen. */
    productName: text().notNull(),
    sku: text(),
    qty: numeric({ precision: 14, scale: 3 }).notNull(),
    unitCostEur: numeric({ precision: 14, scale: 2 }),
    totalCostEur: numeric({ precision: 14, scale: 2 }),
    unitPriceEur: numeric({ precision: 14, scale: 2 }),
    totalPriceEur: numeric({ precision: 14, scale: 2 }),
    date: date().notNull(),
    note: text(),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Meerwerk: telt bovenop de aanneemsom in plaats van erbinnen. */
    isExtra: boolean().notNull().default(false),
    /**
     * Wat er van deze levering nog besteld moet worden. Lag er te weinig op
     * voorraad, dan gaat eraf wat er wél lag en blijft de rest hier staan — de
     * levering weigeren zou betekenen dat een aan de klant beloofd product
     * nergens in de projectkosten opduikt.
     */
    toOrderQty: numeric({ precision: 14, scale: 3 }).notNull().default("0"),
    /** Teruggedraaid; de regel blijft staan als spoor. */
    reversedAt: timestamp({ withTimezone: true }),
    reversedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("project_deliveries_project_idx").on(t.projectId),
    index("project_deliveries_product_idx").on(t.productId),
  ],
);

export type ProjectDelivery = typeof projectDeliveries.$inferSelect;

/**
 * Meerwerk: afspraken BUITEN de aanneemsom.
 *
 * Komt op de eindafrekening bovenop de aanneemsom, als aparte regels die de
 * klant kan nalopen. `approvedAt` is er niet voor de sier: meerwerk zonder
 * akkoord is de klassieke ruzie aan het eind van een klus.
 */
export const projectExtras = pgTable(
  "project_extras",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    description: text().notNull(),
    /** Wat we de klant hiervoor rekenen, ex. btw. */
    amountEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    /** Wat het ons kost (optioneel) — voor de marge op meerwerk. */
    costEur: numeric({ precision: 14, scale: 2 }),
    date: date().notNull(),
    approvedAt: timestamp({ withTimezone: true }),
    approvedNote: text(),
    note: text(),
    /**
     * Zit al in het afgeboekte werk (regie/voorschot: de uren en materialen
     * staan al op het project). De regel laat zien WAT er buiten de begroting
     * viel, maar telt niet nog eens mee in omzet, voorschot of eindafrekening —
     * anders betaalt de klant het dubbel. Silvestre, Nick 03-12-2026.
     */
    includedInWork: boolean().notNull().default(false),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("project_extras_project_idx").on(t.projectId)],
);

export type ProjectExtra = typeof projectExtras.$inferSelect;

/** Customer-facing credits that increase project advance capacity without
 * pretending that cash was received or changing invoice turnover. Amounts are
 * stored ex VAT because advance coverage is calculated ex VAT. */
export const projectFundingAdjustments = pgTable(
  "project_funding_adjustments",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid().notNull().references(() => projects.id, { onDelete: "cascade" }),
    amountEur: numeric({ precision: 14, scale: 2 }).notNull(),
    description: text().notNull(),
    internalNote: text(),
    referenceKey: text().notNull(),
    effectiveDate: date().notNull(),
    ...timestamps,
  },
  (t) => [
    index("project_funding_adjustments_project_idx").on(t.projectId),
    uniqueIndex("project_funding_adjustments_reference_uidx").on(t.referenceKey),
  ],
).enableRLS();

export type ProjectFundingAdjustment = typeof projectFundingAdjustments.$inferSelect;

/**
 * Hoe anderen een werf noemen.
 *
 * Leveranciers gebruiken hun eigen woorden. Op de urenlijst van Pieter
 * Hoogendijk staan kolommen als "CHARLES IV", "cap. Negre" en "cata Gorg" —
 * dat zijn bij ons Villa Hans van Dalen, Finca Lisa en Pand gata de gorgos.
 * Wie een weekfactuur over de werven verdeelt, moet die vertaling uit zijn
 * hoofd doen, en daar is het één keer misgegaan: 28 uur (€ 630) kwam op de
 * showroom terecht en 6 uur op de verkeerde werf.
 *
 * Daarom staat de vertaling hier. `supplier` leeg = geldt voor iedereen; met
 * een leverancier erbij geldt de naam alleen voor diens facturen, want "cata
 * Gorg" van de een hoeft niet hetzelfde te zijn als van de ander.
 */
export const projectAliases = pgTable(
  "project_aliases",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** De naam zoals de ander hem schrijft, ongewijzigd bewaard. */
    label: text().notNull(),
    /** Leeg = voor elke leverancier. */
    supplier: text(),
    note: text(),
    ...timestamps,
  },
  (t) => [
    index("project_aliases_project_idx").on(t.projectId),
    // Eén betekenis per naam per leverancier: anders weet niemand welke werf
    // bedoeld is. Genormaliseerd, zodat "cata Gorg" en "Cata gorg" botsen.
    uniqueIndex("project_aliases_label_uidx").on(
      sql`lower(regexp_replace(${t.label}, '[^a-zA-Z0-9]', '', 'g'))`,
      sql`lower(coalesce(${t.supplier}, ''))`,
    ),
  ],
);

export const projectCosts = pgTable(
  "project_costs",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    date: date().notNull(),
    category: projectCostCategory().notNull().default("material"),
    description: text().notNull(),
    supplier: text(),
    /** Gezet als deze kostenregel het deel van een inkoopfactuur is dat op DIT
     *  project hoort. Een weekfactuur van een leverancier kan over meerdere
     *  werven lopen; de inkooporder blijft dan zelf ongekoppeld (anders telt het
     *  hele bedrag op één project) en de verdeling staat in deze regels. */
    purchaseOrderId: uuid().references((): AnyPgColumn => purchaseOrders.id, { onDelete: "set null" }),
    /** Bedrag ex. BTW. */
    amountEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    /** Doorbelaste klantprijs (ex. btw) voor deze post — wat de klant er echt
     *  voor betaalt (bv. kozijn-inkoop × 1,55 invoer/handling × 1,15 marge).
     *  Leeg → de standaardnorm kost ÷ (1 − marge%). Dit is wat het
     *  klantportaal toont; nooit de kale kost aan de klant laten zien. */
    chargeEur: numeric({ precision: 14, scale: 2 }),
    paymentMethod: paymentMethod().notNull().default("invoice"),
    paidAt: timestamp({ withTimezone: true }),
    note: text(),
    ...timestamps,
  },
  (t) => [
    index("project_costs_project_idx").on(t.projectId),
    index("project_costs_date_idx").on(t.date),
  ],
);

/**
 * Ontvangen betalingen van de klant op een project — los van de formele
 * facturatie (`documents`). Bedoeld om aanbetalingen/voorschotten en contante
 * ontvangsten vast te leggen die (nog) niet 1-op-1 op een Habitat-factuur staan.
 * Telt NIET mee in de omzet/marge (die blijft factuurgebaseerd); puur als
 * inzicht in wat de klant al heeft betaald. Bedragen incl. eventuele btw.
 */
export const projectPayments = pgTable(
  "project_payments",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    /** Datum van ontvangst (optioneel — niet altijd bekend). */
    date: date(),
    /** Ontvangen bedrag (incl. btw). */
    amountEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    method: receivedPaymentMethod().notNull().default("bank"),
    /** Omschrijving zoals de klant/boekhouding 'm noemt (bv. "factuur F26009 creadores"). */
    description: text(),
    note: text(),
    /**
     * De factuur/creditnota waar deze ontvangst uit voortkomt. Gezet zodra een
     * document op betaald gaat, zodat de ontvangst automatisch verschijnt én
     * verdwijnt als de betaling wordt teruggedraaid — en niet nog eens
     * handmatig geboekt wordt.
     */
    documentId: uuid().references(() => documents.id, { onDelete: "set null" }),
    /**
     * Het voorschotVERZOEK (de verstuurde brief) waar deze ontvangst bij hoort.
     * Een klant betaalt een voorschot soms in delen; hiermee is per verzoek te
     * zien wat er binnen is en wat nog openstaat.
     */
    advanceRequestId: uuid().references((): AnyPgColumn => sentEmails.id, { onDelete: "set null" }),
    /**
     * BTW-tarief op deze ontvangst. Leeg = het systeem beslist: contant 0%, een
     * ontvangst bij een factuur volgt die factuur, de rest 21%. Expliciet zetten
     * is nodig voor een voorschot zónder btw — dat is niet af te leiden.
     */
    vatRate: numeric({ precision: 6, scale: 3 }),
    /**
     * Btw-BEDRAG op deze ontvangst; wint van het tarief. Nodig bij een factuur
     * met gemengde tarieven (deels 21%, deels 10%), waar geen enkel percentage
     * op de cent uitkomt. Het bedrag staat op de factuur, dus dat leggen we vast.
     */
    vatAmountEur: numeric({ precision: 14, scale: 2 }),
    ...timestamps,
  },
  (t) => [
    index("project_payments_project_idx").on(t.projectId),
    uniqueIndex("project_payments_document_idx").on(t.documentId),
  ],
);

/**
 * Begroting per project: geraamde kosten (en optioneel prijs) per regel, vóór de
 * uitvoering. Som van de regels = begrote kosten; afgezet tegen de werkelijke
 * kosten (uren + inkoop + materiaal) en de aanneemprijs/offerte op het dashboard.
 * Bedragen ex. BTW.
 */
/**
 * Prijzenboek: eenheidsprijzen (m², stuk, punt, forfait) voor de
 * offerte-calculator. Elke post hangt aan een "driver" — een maat van de woning
 * (zie lib/price-book.ts) — zodat een offerte zichzelf uitrekent uit de intake.
 *
 * `priceEur` is de verkoopprijs per eenheid. De suggestie is kost ÷ (1 − marge),
 * maar hij is bewust apart opgeslagen: prijzen worden afgerond en soms
 * strategisch gezet, en een latere kostwijziging mag een gegeven offerteprijs
 * niet stil veranderen.
 */
export const priceBookItems = pgTable(
  "price_book_items",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    chapter: text().notNull(),
    name: text().notNull(),
    /** Wat is inbegrepen — komt als omschrijving op de offerteregel. */
    description: text(),
    unit: text().notNull().default("stuk"),
    /** Maat waar het aantal uit volgt; 'handmatig' = invullen in de wizard. */
    driver: text().notNull().default("handmatig"),
    factor: numeric({ precision: 10, scale: 3 }).notNull().default("1"),
    /**
     * Snijverlies in % op het aantal (10 = 10% erbij). Tegels, panelen en
     * plankvloeren worden op maat gezaagd; wie exact de netto m² bestelt komt
     * tekort. De wizard rekent dit automatisch bij het aantal op.
     */
    wastePct: numeric({ precision: 5, scale: 2 }).notNull().default("0"),
    /**
     * Kostopbouw per eenheid. Zijn beide gevuld, dan is `costEur` afgeleid:
     * uren × UURTARIEF_ONDERAANNEMER + materiaal. Zo verandert een wijziging
     * van het ploegtarief alle prijzen in één keer, in plaats van 76 losse
     * kostbedragen die stilletjes uit elkaar gaan lopen.
     */
    laborHours: numeric({ precision: 10, scale: 3 }),
    materialCostEur: numeric({ precision: 14, scale: 2 }),
    /** Onze kost per eenheid (arbeid + materiaal). */
    costEur: numeric({ precision: 14, scale: 2 }),
    /** Marge als % van de verkoopprijs (30 = ruim, keuze Nick 06-08-2026). */
    marginPct: numeric({ precision: 5, scale: 2 }).notNull().default("30"),
    priceEur: numeric({ precision: 14, scale: 2 }),
    /** Eigen product: kost/verkoop volgen de catalogus. */
    productId: uuid().references(() => products.id, { onDelete: "set null" }),
    /** Stelpost: gemiddelde kwaliteit inbegrepen, duurdere keuze = meerprijs. */
    isStelpost: boolean().notNull().default(false),
    stelpostNote: text(),
    /** Seed-prijzen zijn indicatief tot iemand ze bevestigt. */
    needsReview: boolean().notNull().default(true),
    sortOrder: integer().notNull().default(0),
    active: boolean().notNull().default(true),
    ...timestamps,
  },
  (t) => [uniqueIndex("price_book_chapter_name_idx").on(t.chapter, t.name)],
);

export type PriceBookItem = typeof priceBookItems.$inferSelect;

export const projectBudgetLines = pgTable(
  "project_budget_lines",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    category: budgetCategory().notNull().default("material"),
    /** Sectie/hoofdgroep (vrij), bv. "Woning" of "Buiten / zwembad / tuin". */
    section: text(),
    /** Fase waarin dit onderdeel valt (label-string, bv. "Fase 1"). Sluit aan op
     * de fase-facturatie (DocumentLineItem.phase). */
    phase: text(),
    /** Onderdeel/omschrijving, bv. "Sloop / strippen". */
    description: text().notNull(),
    /** Aantal (bv. geraamde uren of stuks) — optioneel. */
    quantity: numeric({ precision: 12, scale: 2 }),
    /** Prijs per eenheid (ex. BTW) — optioneel. */
    unitPriceEur: numeric({ precision: 14, scale: 2 }),
    /** Targetprijs / begroot bedrag (ex. BTW) — de verkoop-/aanneemkant. */
    amountEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    /** Geraamde kostprijs (ex. BTW) — interne kost → begrote marge = amount − cost. */
    estimatedCostEur: numeric({ precision: 14, scale: 2 }),
    /** Stelpost (richtwaarde, nog niet definitief). */
    isStelpost: boolean().notNull().default(false),
    sortOrder: integer().notNull().default(0),
    note: text(),
    ...timestamps,
  },
  (t) => [index("project_budget_lines_project_idx").on(t.projectId)],
);

/**
 * Fases van een (bouw)project: naam + omschrijving van wat er in die fase gebeurt,
 * plus volgorde en indicatieve duur. Begrotingsregels en offerteregels verwijzen
 * via de fase-naam; bij "offerte van begroting" worden deze fases meegegeven.
 */
export const projectPhases = pgTable(
  "project_phases",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** Omschrijving van de werkzaamheden in deze fase. */
    description: text(),
    /** Indicatieve duur/planning, vrij veld (bv. "Week 1–3 · 2 weken"). */
    plannedWeeks: text(),
    /** Voortgang 0–100% — de groene balk op het project en in de klant-PDF. */
    progressPct: integer().notNull().default(0),
    sortOrder: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [index("project_phases_project_idx").on(t.projectId)],
);

/* ----------------------------------------------- quote requests (van website) */

/**
 * Aanvragen die binnenkomen via "Vraag offerte aan" op habitat-one.
 * Status: pending → accepted | rejected. Bij accept maken we (optioneel)
 * een contact + offerte aan en wordt de klant gemaild.
 */
export const quoteRequests = pgTable(
  "quote_requests",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    name: text().notNull(),
    email: text().notNull(),
    phone: text(),
    company: text(),
    message: text(),
    /** Producten waar klant interesse in heeft, vrij overgenomen van de site. */
    productSkus: jsonb().$type<string[]>(),
    productNames: jsonb().$type<string[]>(),
    productSlugs: jsonb().$type<string[]>(),
    locale: text(), // nl/de/en/es waar request vandaan kwam
    source: text().notNull().default("website"),
    /** Soort aanvraag: quote (offerte) | appointment (showroombezoek) | contact. */
    kind: text().notNull().default("quote"),
    /** Door de klant gekozen voorkeursmoment (afspraak) — "YYYY-MM-DD" / "HH:MM". */
    appointmentDate: text(),
    appointmentTime: text(),
    /** Voorgestelde alternatieve tijdslots (afspraak) waaruit de klant kiest. */
    proposedSlots: jsonb().$type<{ date: string; time: string }[]>(),
    /** Token voor de publieke "kies een tijd"-pagina (/book/[token]). */
    bookingToken: text(),
    status: text().notNull().default("pending"), // pending|proposed|accepted|rejected
    /** Gekoppeld contact (gemaakt bij accepteren als nog niet bekend). */
    contactId: uuid().references((): AnyPgColumn => contacts.id, { onDelete: "set null" }),
    /** Gekoppeld offerte-document (optioneel). */
    documentId: uuid().references((): AnyPgColumn => documents.id, { onDelete: "set null" }),
    notes: text(), // interne notitie
    /**
     * Sleutel tegen dubbel opslaan, met een unieke index erop. Twee tikken op
     * de knop leverden twee regels op: beide verzoeken keken of de bezoeker al
     * bestond vóór de ander had opgeslagen, en zagen dus allebei niets. Een
     * controle vooraf kan dat niet oplossen — alleen de database kan twee
     * gelijktijdige schrijvers tegen elkaar beschermen.
     *
     * Gevuld voor beursinvoeren ("beurs:<e-mail>:<minuut>"); leeg voor al het
     * andere, en lege waarden botsen niet met elkaar.
     */
    dedupeKey: text(),
    acceptedAt: timestamp({ withTimezone: true }),
    rejectedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("quote_requests_status_idx").on(t.status),
    index("quote_requests_email_idx").on(t.email),
    index("quote_requests_created_idx").on(t.createdAt),
    uniqueIndex("quote_requests_dedupe_key_idx").on(t.dedupeKey),
  ],
);

/* ------------------------------------------- klantportal (accounts + prijzen) */

/**
 * Accountaanvraag vanaf de website habitat-one.com. De klant vult zijn gegevens
 * in; zakelijk vereist bedrijfsnaam + IVA/BTW. Habitat keurt goed (→ contact +
 * customer_account). Team wordt gemaild; review op /accounts.
 */
export const accountRequests = pgTable(
  "account_requests",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    name: text().notNull(),
    email: text().notNull(),
    phone: text(),
    /** Aanvraag voor de algemene website of het kozijnenportaal. */
    source: text().notNull().default("website"),
    kind: accountRequestKind().notNull().default("particulier"),
    businessName: text(),
    vatNumber: text(),
    address: text(),
    locale: language(),
    message: text(),
    status: accountRequestStatus().notNull().default("pending"),
    /** Gezet zodra goedgekeurd en aan een contact/account gekoppeld. */
    contactId: uuid().references(() => contacts.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("account_requests_status_idx").on(t.status),
    index("account_requests_email_idx").on(t.email),
  ],
);

/** Extra project access in the client portal; never changes the billing contact. */
export const projectPortalAccess = pgTable(
  "project_portal_access",
  {
    projectId: uuid().notNull().references(() => projects.id, { onDelete: "cascade" }),
    contactId: uuid().notNull().references(() => contacts.id, { onDelete: "cascade" }),
    reason: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.contactId] }),
    index("project_portal_access_contact_idx").on(t.contactId),
  ],
).enableRLS();

/**
 * Klant-/aannemer-account waarmee op de website prijzen zichtbaar zijn. Los van
 * de staff-`users`-tabel. `priceTier` bepaalt welke prijs de portal-API teruggeeft
 * (particulier → priceEur, aannemer → tradePriceEur).
 */
export const customerAccounts = pgTable(
  "customer_accounts",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    contactId: uuid().references(() => contacts.id, { onDelete: "set null" }),
    email: text().notNull(),
    passwordHash: text(),
    websiteAccess: boolean().notNull().default(true),
    priceTier: customerPriceTier().notNull().default("particulier"),
    status: customerAccountStatus().notNull().default("pending"),
    businessName: text(),
    vatNumber: text(),
    /** Eenmalige token voor het instellen van het wachtwoord (activatie/reset). */
    activationToken: text(),
    activationExpires: timestamp({ withTimezone: true }),
    verifiedAt: timestamp({ withTimezone: true }),
    lastLoginAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("customer_accounts_email_idx").on(t.email),
    index("customer_accounts_contact_idx").on(t.contactId),
    index("customer_accounts_status_idx").on(t.status),
  ],
);

/**
 * Aanbreng-relatie: `referrer` bracht `referee` binnen en verdient commissie op
 * diens orders. `commissionPct` = % van het orderbedrag (ex btw), instelbaar.
 * Bij scope `particulier` komt de commissie uit de particulier↔aannemer-gap en kan
 * `customerDiscountPct` als korting naar de klant gaan (rest = commissie).
 */
export const referrals = pgTable(
  "referrals",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    referrerContactId: uuid()
      .notNull()
      .references((): AnyPgColumn => contacts.id, { onDelete: "cascade" }),
    refereeContactId: uuid()
      .notNull()
      .references((): AnyPgColumn => contacts.id, { onDelete: "cascade" }),
    scope: referralScope().notNull().default("business"),
    commissionPct: numeric({ precision: 5, scale: 2 }).notNull().default("5"),
    /** Alleen scope=particulier: korting die de aannemer aan de klant geeft. */
    customerDiscountPct: numeric({ precision: 5, scale: 2 }).notNull().default("0"),
    active: boolean().notNull().default(true),
    note: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("referrals_pair_idx").on(t.referrerContactId, t.refereeContactId),
    index("referrals_referrer_idx").on(t.referrerContactId),
    index("referrals_referee_idx").on(t.refereeContactId),
  ],
);

/**
 * Verdiende commissie per factuur van een aangebrachte klant. Aangemaakt zodra
 * een factuur voor de `referee` wordt aangemaakt. Bedragen ex. btw.
 */
export const commissionEntries = pgTable(
  "commission_entries",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    referralId: uuid()
      .notNull()
      .references(() => referrals.id, { onDelete: "cascade" }),
    documentId: uuid().references((): AnyPgColumn => documents.id, { onDelete: "set null" }),
    baseAmountEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    pct: numeric({ precision: 5, scale: 2 }).notNull().default("0"),
    amountEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    status: commissionStatus().notNull().default("pending"),
    ...timestamps,
  },
  (t) => [
    index("commission_entries_referral_idx").on(t.referralId),
    uniqueIndex("commission_entries_document_idx").on(t.documentId),
  ],
);

/**
 * Afspraken / agenda — bv. een showroombezoek dat uit een aanvraag (kind=
 * appointment) wordt ingepland. Verschijnt op /agenda.
 */
export const appointments = pgTable(
  "appointments",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    title: text().notNull(),
    contactId: uuid().references((): AnyPgColumn => contacts.id, { onDelete: "set null" }),
    quoteRequestId: uuid().references((): AnyPgColumn => quoteRequests.id, { onDelete: "set null" }),
    startsAt: timestamp({ withTimezone: true }).notNull(),
    endsAt: timestamp({ withTimezone: true }),
    allDay: boolean().notNull().default(false),
    location: text(),
    notes: text(),
    /** scheduled | completed | cancelled */
    status: text().notNull().default("scheduled"),
    /** Wie de afspraak doet. Leeg = van de zaak, niemand in het bijzonder. */
    assigneeId: uuid().references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    /** Wie er verder bij is. Ziet de afspraak in zijn eigen agenda en krijgt de
     *  uitnodigingsmail, net als de verantwoordelijke. */
    attendeeIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** Afgevinkt op. Net als bij een taak: het moment zelf is de administratie,
     *  `status` blijft het label dat ook de agenda-feed leest. */
    completedAt: timestamp({ withTimezone: true }),
    createdBy: uuid().references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    index("appointments_starts_idx").on(t.startsAt),
    index("appointments_contact_idx").on(t.contactId),
    index("appointments_assignee_idx").on(t.assigneeId),
    index("appointments_attendees_idx").using("gin", t.attendeeIds),
  ],
);
/** One shared work calendar. Credentials never leave the server. */
export const appleCalendarConnections = pgTable("apple_calendar_connections", {
  id: text().primaryKey().default("team"),
  ownerId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
  appleAccount: text().notNull(),
  encryptedPassword: text(),
  calendarUrl: text().notNull(),
  enabled: boolean().notNull().default(false),
  lockToken: uuid(),
  lockUntil: timestamp({ withTimezone: true }),
  lastSyncedAt: timestamp({ withTimezone: true }),
  lastError: text(),
  ...timestamps,
});

/** Tombstones survive CRM deletion so that retries cannot recreate removed events. */
export const appleCalendarEvents = pgTable("apple_calendar_events", {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  connectionId: text().notNull().references(() => appleCalendarConnections.id, { onDelete: "cascade" }),
  appointmentId: uuid().references(() => appointments.id, { onDelete: "set null" }),
  taskId: uuid().references((): AnyPgColumn => activities.id, { onDelete: "set null" }),
  kind: text().notNull().default("appointment"),
  remoteUrl: text().notNull(),
  uid: text().notNull(),
  localHash: text(),
  remoteHash: text(),
  remoteDeleted: boolean().notNull().default(false),
  issue: text(),
  resolution: text(),
  ...timestamps,
}, (t) => [
  uniqueIndex("apple_calendar_events_remote_idx").on(t.connectionId, t.remoteUrl),
  uniqueIndex("apple_calendar_events_appointment_idx").on(t.connectionId, t.appointmentId),
  uniqueIndex("apple_calendar_events_task_idx").on(t.connectionId, t.taskId),
  check("apple_calendar_events_kind_check", sql`(${t.kind} = 'appointment' AND ${t.taskId} IS NULL) OR (${t.kind} = 'task' AND ${t.appointmentId} IS NULL)`),
  uniqueIndex("apple_calendar_events_uid_idx").on(t.connectionId, t.uid),
]);
/**
 * Een afspraakvoorstel aan een klant, met een link waarop hij reageert.
 *
 * Drie soorten:
 * - `fixed`  — één moment; de afspraak staat al in de agenda. De klant geeft
 *              akkoord of stelt een ander moment voor.
 * - `choice` — meerdere momenten; de klant kiest er één. Pas dán komt de
 *              afspraak in de agenda.
 * - `open`   — geen moment; de klant geeft door wanneer het hem uitkomt.
 *
 * Het token in de link geeft toegang tot precies dit ene voorstel, en alleen
 * tot reageren. Een link in een mail mag zelf niets vastleggen (mailscanners
 * openen links); de klant bevestigt altijd met een klik op de pagina.
 *
 * status: pending | accepted | chosen | proposed | cancelled
 */
export const appointmentInvites = pgTable(
  "appointment_invites",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    token: text().notNull().unique(),
    contactId: uuid().notNull().references((): AnyPgColumn => contacts.id, { onDelete: "cascade" }),
    /** De afspraak in de agenda, zodra er een moment vaststaat. */
    appointmentId: uuid().references((): AnyPgColumn => appointments.id, { onDelete: "set null" }),
    mode: text().notNull(),
    title: text().notNull(),
    location: text(),
    durationMinutes: integer().notNull().default(30),
    /** Interne notities — gaan niet naar de klant. */
    notes: text(),
    /** Persoonlijke tekst in de mail aan de klant. */
    message: text(),
    /** Voorgestelde momenten (ISO-tijden), leeg bij `open`. */
    slots: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    lang: text().notNull(),
    status: text().notNull().default("pending"),
    proposedStartsAt: timestamp({ withTimezone: true }),
    customerMessage: text(),
    respondedAt: timestamp({ withTimezone: true }),
    sentAt: timestamp({ withTimezone: true }),
    assigneeId: uuid().references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    createdBy: uuid().references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("appointment_invites_contact_idx").on(t.contactId), index("appointment_invites_status_idx").on(t.status)],
);
export type AppointmentInvite = typeof appointmentInvites.$inferSelect;

export type Appointment = typeof appointments.$inferSelect;
export type NewAppointment = typeof appointments.$inferInsert;

export type QuoteRequest = typeof quoteRequests.$inferSelect;
export type NewQuoteRequest = typeof quoteRequests.$inferInsert;

/* ----------------------------------------------------------------- activities */

export const activities = pgTable(
  "activities",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    type: activityType().notNull().default("note"),
    subject: text(),
    body: text(),
    /** For tasks: when it's due / whether it's done. */
    dueAt: timestamp({ withTimezone: true }),
    completedAt: timestamp({ withTimezone: true }),
    contactId: uuid().references(() => contacts.id, { onDelete: "cascade" }),
    companyId: uuid().references(() => companies.id, { onDelete: "cascade" }),
    dealId: uuid().references(() => deals.id, { onDelete: "cascade" }),
    propertyId: uuid().references(() => properties.id, { onDelete: "cascade" }),
    documentId: uuid().references(() => documents.id, { onDelete: "cascade" }),
    authorId: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Voor taken: aan wie is 'ie toegewezen (leeg = bij de maker zelf). */
    assigneeId: uuid().references(() => users.id, { onDelete: "set null" }),
    priority: taskPriority().notNull().default("middel"),
    ...timestamps,
  },
  (t) => [
    index("activities_contact_idx").on(t.contactId),
    index("activities_deal_idx").on(t.dealId),
    index("activities_due_idx").on(t.dueAt),
    index("activities_assignee_idx").on(t.assigneeId),
  ],
);

/* ------------------------------------------------------- Holded sync mapping */

export const holdedSyncMap = pgTable(
  "holded_sync_map",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    entityType: syncEntity().notNull(),
    localId: uuid().notNull(),
    holdedId: text().notNull(),
    lastSyncedAt: timestamp({ withTimezone: true }),
    lastSyncDirection: syncDirection(),
    /** Holded's `updateHash` / updatedAt — lets us skip no-op syncs. */
    holdedUpdatedAt: timestamp({ withTimezone: true }),
    payloadHash: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("holded_sync_local_idx").on(t.entityType, t.localId),
    uniqueIndex("holded_sync_holded_idx").on(t.entityType, t.holdedId),
  ],
);

/* ------------------------------------------------- inbound webhook event log */

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    source: text().notNull().default("holded"),
    eventType: text(), // e.g. "salesinvoice.created"
    payload: jsonb(),
    receivedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp({ withTimezone: true }),
    error: text(),
  },
  (t) => [
    index("webhook_events_received_idx").on(t.receivedAt),
    index("webhook_events_processed_idx").on(t.processedAt),
  ],
);

/**
 * Geplande leveringen. Een levering hoort bij een (verkoop)document — meestal een
 * factuur — en houdt de planning bij: wanneer gaat het de deur uit, is de klant
 * geïnformeerd, en is het geleverd. Soft links (geen harde FK) zodat verwijderen
 * niet cascadeert.
 */
export const deliveries = pgTable(
  "deliveries",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    documentId: uuid(),
    /** Gekoppelde pakbon (deliverynote) — klaargezet bij het inplannen. */
    deliveryNoteId: uuid(),
    contactId: uuid(),
    projectId: uuid(),
    plannedDate: date(),
    /** leveren (wij bezorgen) | ophalen (klant haalt op) | plaatsen (wij monteren) */
    method: text().notNull().default("leveren"),
    /** gepland | onderweg | geleverd */
    status: text().notNull().default("gepland"),
    notes: text(),
    /** Moment waarop de klant per e-mail is geïnformeerd over de levering. */
    notifiedAt: timestamp({ withTimezone: true }),
    /** Moment waarop de "morgen wordt geleverd"-herinnering is verstuurd. */
    reminderSentAt: timestamp({ withTimezone: true }),
    deliveredAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("deliveries_document_idx").on(t.documentId),
    index("deliveries_status_idx").on(t.status),
    index("deliveries_planned_idx").on(t.plannedDate),
    index("deliveries_project_idx").on(t.projectId),
    index("deliveries_contact_idx").on(t.contactId),
  ],
);

/* --------------------------------------------------------------- relations */

export const usersRelations = relations(users, ({ many }) => ({
  ownedContacts: many(contacts),
  ownedDeals: many(deals),
}));

export const companiesRelations = relations(companies, ({ one, many }) => ({
  owner: one(users, { fields: [companies.ownerId], references: [users.id] }),
  contacts: many(contacts),
  deals: many(deals),
  documents: many(documents),
}));

export const contactsRelations = relations(contacts, ({ one, many }) => ({
  company: one(companies, { fields: [contacts.companyId], references: [companies.id] }),
  owner: one(users, { fields: [contacts.ownerId], references: [users.id] }),
  deals: many(deals),
  documents: many(documents),
  activities: many(activities),
}));

export const propertiesRelations = relations(properties, ({ one, many }) => ({
  ownerContact: one(contacts, {
    fields: [properties.ownerContactId],
    references: [contacts.id],
  }),
  owner: one(users, { fields: [properties.ownerId], references: [users.id] }),
  deals: many(deals),
}));

export const dealsRelations = relations(deals, ({ one, many }) => ({
  contact: one(contacts, { fields: [deals.contactId], references: [contacts.id] }),
  company: one(companies, { fields: [deals.companyId], references: [companies.id] }),
  property: one(properties, { fields: [deals.propertyId], references: [properties.id] }),
  owner: one(users, { fields: [deals.ownerId], references: [users.id] }),
  documents: many(documents),
  activities: many(activities),
}));

export const documentsRelations = relations(documents, ({ one, many }) => ({
  contact: one(contacts, { fields: [documents.contactId], references: [contacts.id] }),
  company: one(companies, { fields: [documents.companyId], references: [companies.id] }),
  deal: one(deals, { fields: [documents.dealId], references: [deals.id] }),
  property: one(properties, { fields: [documents.propertyId], references: [properties.id] }),
  project: one(projects, { fields: [documents.projectId], references: [projects.id] }),
  activities: many(activities),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  owner: one(users, { fields: [projects.ownerId], references: [users.id] }),
  contact: one(contacts, { fields: [projects.contactId], references: [contacts.id] }),
  property: one(properties, { fields: [projects.propertyId], references: [properties.id] }),
  documents: many(documents),
  timeEntries: many(timeEntries),
  costs: many(projectCosts),
  budgetLines: many(projectBudgetLines),
  phases: many(projectPhases),
  purchaseOrders: many(purchaseOrders),
}));

export const projectBudgetLinesRelations = relations(projectBudgetLines, ({ one }) => ({
  project: one(projects, { fields: [projectBudgetLines.projectId], references: [projects.id] }),
}));

export const projectPhasesRelations = relations(projectPhases, ({ one }) => ({
  project: one(projects, { fields: [projectPhases.projectId], references: [projects.id] }),
}));

export const workersRelations = relations(workers, ({ many }) => ({
  timeEntries: many(timeEntries),
}));

export const timeEntriesRelations = relations(timeEntries, ({ one }) => ({
  project: one(projects, { fields: [timeEntries.projectId], references: [projects.id] }),
  worker: one(workers, { fields: [timeEntries.workerId], references: [workers.id] }),
}));

export const projectCostsRelations = relations(projectCosts, ({ one }) => ({
  project: one(projects, { fields: [projectCosts.projectId], references: [projects.id] }),
}));

export const purchaseOrdersRelations = relations(purchaseOrders, ({ one }) => ({
  project: one(projects, { fields: [purchaseOrders.projectId], references: [projects.id] }),
}));

export const brandsRelations = relations(brands, ({ many }) => ({
  products: many(products),
  variants: many(productVariants),
}));

export const productVariantsRelations = relations(productVariants, ({ one }) => ({
  product: one(products, { fields: [productVariants.productId], references: [products.id] }),
  brand: one(brands, { fields: [productVariants.brandId], references: [brands.id] }),
}));

export const activitiesRelations = relations(activities, ({ one }) => ({
  contact: one(contacts, { fields: [activities.contactId], references: [contacts.id] }),
  company: one(companies, { fields: [activities.companyId], references: [companies.id] }),
  deal: one(deals, { fields: [activities.dealId], references: [deals.id] }),
  property: one(properties, { fields: [activities.propertyId], references: [properties.id] }),
  document: one(documents, { fields: [activities.documentId], references: [documents.id] }),
  author: one(users, { fields: [activities.authorId], references: [users.id], relationName: "activityAuthor" }),
  assignee: one(users, { fields: [activities.assigneeId], references: [users.id], relationName: "activityAssignee" }),
}));

/* ----------------------------------------------------------------- exports */

export type User = typeof users.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type NewContact = typeof contacts.$inferInsert;
export type Property = typeof properties.$inferSelect;
export type Product = typeof products.$inferSelect;
export type NewProduct = typeof products.$inferInsert;
export type Brand = typeof brands.$inferSelect;
export type NewBrand = typeof brands.$inferInsert;
export type ProductVariant = typeof productVariants.$inferSelect;
export type NewProductVariant = typeof productVariants.$inferInsert;
/** Eén keuze-as van een product, bv. Kleur met zes waarden. */
export type ProductOptionAxis = NonNullable<Product["optionAxes"]>[number];
/** Eén regel in de afgeleide `products.additionalSizes`. */
export type ProductSizeRow = NonNullable<Product["additionalSizes"]>[number];
export type Deal = typeof deals.$inferSelect;
export type NewDeal = typeof deals.$inferInsert;
export type Document = typeof documents.$inferSelect;
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;
export type NewPurchaseOrder = typeof purchaseOrders.$inferInsert;
export type Project = typeof projects.$inferSelect;
export type NewProject = typeof projects.$inferInsert;
export type Worker = typeof workers.$inferSelect;
export type NewWorker = typeof workers.$inferInsert;
export type TimeEntry = typeof timeEntries.$inferSelect;
export type NewTimeEntry = typeof timeEntries.$inferInsert;
export type ProjectCost = typeof projectCosts.$inferSelect;
export type NewProjectCost = typeof projectCosts.$inferInsert;
export type ProjectBudgetLine = typeof projectBudgetLines.$inferSelect;
export type NewProjectBudgetLine = typeof projectBudgetLines.$inferInsert;
export type ProjectPhase = typeof projectPhases.$inferSelect;
export type NewProjectPhase = typeof projectPhases.$inferInsert;
export type Activity = typeof activities.$inferSelect;
export type HoldedSyncMap = typeof holdedSyncMap.$inferSelect;
export type WebhookEvent = typeof webhookEvents.$inferSelect;

/**
 * Inkomende mails vanuit Gmail. Wordt gevuld door cron-job (IMAP polling) en
 * kan manueel gelinkt worden aan een PO (leverancier-bevestiging) of offerte-
 * aanvraag (klant-vraag). Statussen: new → linked → archived.
 */
export const emailInbox = pgTable(
  "email_inbox",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    messageId: text().notNull(),
    imapUid: integer(),
    /** Gmail's X-GM-THRID — handig om in ons eigen scherm te groeperen, maar
     *  GEEN RFC-header: hiermee kun je niet threaden bij het beantwoorden. */
    threadId: text(),
    /** De RFC References-header van de binnenkomende mail. Nodig om een antwoord
     *  (bv. een afgekeurde inkoopfactuur) in dezelfde thread te laten landen. */
    referencesHeader: text(),
    fromEmail: text(),
    fromName: text(),
    toEmail: text(),
    ccEmail: text(),
    subject: text(),
    bodyText: text(),
    bodyHtml: text(),
    receivedAt: timestamp({ withTimezone: true }),
    attachments: jsonb().$type<Array<{
      filename: string;
      size: number;
      contentType: string;
      storagePath?: string;
    }>>(),
    status: text().notNull().default("new"),
    /** Gelezen in de gedeelde CRM-mailbox, los van verdere afhandeling. */
    readAt: timestamp({ withTimezone: true }),
    /**
     * Gezet zodra er een teammelding is uitgegaan dat een klant antwoordde op
     * onze opvolgmail. Zonder deze stempel zou elke poll-ronde dezelfde reactie
     * opnieuw melden; hij wordt gezet of de mail nu aankwam of niet — liever een
     * gemiste melding dan elke tien minuten hetzelfde bericht.
     */
    followupNotifiedAt: timestamp({ withTimezone: true }),
    linkedPurchaseOrderId: uuid().references(() => purchaseOrders.id, { onDelete: "set null" }),
    linkedQuoteRequestId: uuid().references(() => quoteRequests.id, { onDelete: "set null" }),
    notes: text(),
    /**
     * In welk postvak deze mail is binnengekomen (hi@, purchase@, teresa@).
     * Eerder werd dat geraden door het inkoopadres in To/Cc te zoeken, en dat
     * is fragiel: bij een BCC of een antwoord op een Reply-To staat het adres
     * er niet in. Nu legt het ophalen zelf vast waar de mail vandaan komt —
     * en dat is ook de basis voor een postvak dat maar één persoon ziet.
     * Leeg bij rijen van vóór deze kolom: die blijven voor iedereen zichtbaar.
     */
    mailboxUser: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("email_inbox_message_id_idx").on(t.messageId),
    index("email_inbox_status_idx").on(t.status),
    index("email_inbox_received_at_idx").on(t.receivedAt),
    // FK zonder index — de kostenanalyse joint hierop (lib/landed-cost.ts).
    index("email_inbox_linked_po_idx").on(t.linkedPurchaseOrderId),
    index("email_inbox_mailbox_idx").on(t.mailboxUser),
  ],
);

/** Singleton voor IMAP poll-state. */
export const emailSyncState = pgTable("email_sync_state", {
  id: text().primaryKey().default("singleton"),
  lastImapUid: integer().notNull().default(0),
  lastPolledAt: timestamp({ withTimezone: true }),
  errorMessage: text(),
  ...timestamps,
});

/**
 * Archief van UITGAANDE mails die het CRM zelf verstuurt (herinneringen,
 * aanmaningen, review-verzoeken, …) — zodat je later kunt terugzien wát er naar
 * de klant is gestuurd. Soft links (geen harde FK).
 */
export const sentEmails = pgTable(
  "sent_emails",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    /** reminder | review | document | other */
    kind: text().notNull().default("reminder"),
    toEmail: text(),
    subject: text(),
    html: text(),
    body: text(),
    contactId: uuid(),
    documentId: uuid(),
    /** Bij welk project deze mail hoort — zodat een voorschotverzoek terug te
     *  vinden is op de projectpagina en niet alleen op de klantkaart. */
    projectId: uuid(),
    /** Waar de mail over ging in geld (voorschotverzoek, aanmaning). */
    amountEur: numeric({ precision: 14, scale: 2 }),
    ...timestamps,
  },
  (t) => [
    index("sent_emails_contact_idx").on(t.contactId),
    index("sent_emails_created_idx").on(t.createdAt),
  ],
);

export type SentEmail = typeof sentEmails.$inferSelect;

export type EmailInbox = typeof emailInbox.$inferSelect;
export type NewEmailInbox = typeof emailInbox.$inferInsert;
export type EmailSyncState = typeof emailSyncState.$inferSelect;

/**
 * Doorzoekbaar archief van mail-bijlages — facturen, vrachtbrieven, DUA's, etc.
 * Elke bijlage uit email_inbox krijgt een eigen rij hier, met categorisatie en
 * link naar Supabase Storage.
 */
export const mailAttachments = pgTable(
  "mail_attachments",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    emailId: uuid()
      .notNull()
      .references(() => emailInbox.id, { onDelete: "cascade" }),
    filename: text().notNull(),
    contentType: text(),
    sizeBytes: integer(),
    /** Pad in Supabase Storage bucket `email-attachments` */
    storagePath: text().notNull(),
    publicUrl: text(),
    /**
     * Categorie — auto-detected op basis van afzender + naam + onderwerp.
     * Kan handmatig overschreven worden in UI.
     *  - supplier-invoice (Allpack/Yohome/KKR-factuur)
     *  - freight-invoice (Alianza/Galadtrans transport)
     *  - customs-dua (Spaanse DUA / Certificado de Importación)
     *  - commission (Teresa / España Trading)
     *  - bank-statement (Banco Sabadell etc.)
     *  - quote-proforma (PI / offertes)
     *  - certificate (CE, CITES, etc.)
     *  - other
     */
    category: text().notNull().default("other"),
    /** Gedetecteerde supplier/afzender naam (Allpack, Yohome, Alianza, Teresa, etc.). */
    supplierTag: text(),
    /** Datum van mail die de bijlage bevatte. */
    receivedAt: timestamp({ withTimezone: true }),
    /** Optioneel: extracted bedrag uit factuur (voor latere AI-OCR). */
    amountEur: numeric({ precision: 14, scale: 2 }),
    /** Vrije notitie. */
    notes: text(),
    ...timestamps,
  },
  (t) => [
    index("mail_attachments_email_idx").on(t.emailId),
    index("mail_attachments_category_idx").on(t.category),
    index("mail_attachments_supplier_idx").on(t.supplierTag),
    index("mail_attachments_received_idx").on(t.receivedAt),
  ],
);

export type MailAttachment = typeof mailAttachments.$inferSelect;
export type NewMailAttachment = typeof mailAttachments.$inferInsert;

/* ---------------------------------------- goedkeuringspoort inkoopfacturen */

/**
 * Wachtrij vóór de inkoopadministratie: elke binnengekomen factuurbijlage komt
 * hier eerst te staan met het AI-oordeel erbij. Pas bij GOEDKEURING ontstaat er
 * een rij in `purchase_orders` — daarvóór telt de factuur nergens mee (niet in
 * projectkosten, niet op het dashboard, niet naar Holded).
 *
 * Eén rij per BIJLAGE, niet per mail: een Allpack-mail bevat goederen, handling
 * en vracht als losse facturen die los beoordeeld moeten kunnen worden.
 *
 * De bijlage zelf blijft in de mail-bucket staan en wordt pas bij goedkeuring
 * naar de inkoop-bucket gekopieerd — afkeuren kan dus nooit een bestand
 * kwijtmaken. NB: deze rijen cascaden mee met `email_inbox`; niets in de
 * codebase verwijdert die rijen, en dat moet zo blijven.
 */
export const purchaseInvoiceReviews = pgTable(
  "purchase_invoice_reviews",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    emailId: uuid()
      .notNull()
      .references(() => emailInbox.id, { onDelete: "cascade" }),
    /** Uniek — dit is meteen de dedupe: de poll draait elke 15 min. */
    mailAttachmentId: uuid()
      .notNull()
      .references(() => mailAttachments.id, { onDelete: "cascade" }),
    /** pending | approved | rejected | ignored | superseded */
    status: text().notNull().default("pending"),
    /** auto (uit de mailpoll) of manual (iemand klikte 'maak inkooporder'). */
    source: text().notNull().default("auto"),

    /* Voorstel — wat de inkooporder wórdt bij goedkeuring. */
    proposedSupplier: text(),
    proposedReference: text(),
    proposedTotal: numeric({ precision: 14, scale: 2 }),
    /** Ex. btw, in EUR. */
    proposedSubtotal: numeric({ precision: 14, scale: 2 }),
    /** Valuta zoals op de factuur; bedragen hierboven staan altijd in EUR. */
    proposedCurrency: text(),
    proposedTotalOriginal: numeric({ precision: 14, scale: 2 }),
    fxRate: numeric({ precision: 14, scale: 6 }),
    proposedInvoiceDate: date(),
    suggestedProjectId: uuid().references((): AnyPgColumn => projects.id, { onDelete: "set null" }),
    /** labor | material */
    suggestedKind: text(),
    suggestedHours: numeric({ precision: 8, scale: 2 }),

    /* Oordeel. `aiFields` is de waarheid; `findings` is de momentopname van de
     * regels zoals ze golden toen we beoordeelden. De UI herberekent uit
     * aiFields (gratis), findings bewaren we om te kunnen zien wát we de
     * leverancier destijds hebben geschreven. */
    aiFields: jsonb(),
    /** false = de uitlezing zelf mislukte (geen sleutel, HTTP-fout) — dan NOOIT afkeuren. */
    aiReadOk: boolean(),
    aiError: text(),
    aiModel: text(),
    aiPromptVersion: integer(),
    aiCheckedAt: timestamp({ withTimezone: true }),
    aiAttempts: integer().notNull().default(0),
    /** ok | warn | reject | unreadable | pending */
    verdict: text().notNull().default("pending"),
    findings: jsonb(),
    duplicateOfPoId: uuid().references((): AnyPgColumn => purchaseOrders.id, { onDelete: "set null" }),

    /* Leverancier bereiken bij afkeuring. */
    supplierEmail: text(),
    /** Waar dat adres vandaan komt: invoice | company | contact | history | sender */
    supplierEmailSource: text(),

    /* Uitkomst. */
    purchaseOrderId: uuid().references((): AnyPgColumn => purchaseOrders.id, { onDelete: "set null" }),
    decidedBy: uuid().references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    decidedAt: timestamp({ withTimezone: true }),
    /** app | mail — besloten in het CRM of via de knop in de meldingsmail. */
    decidedVia: text(),
    decisionNote: text(),
    rejectMessageId: text(),

    /* Meldingen + de knop in de mail. */
    notifiedAt: timestamp({ withTimezone: true }),
    /** Token voor de bevestigingspagina in de meldingsmail (geen login nodig). */
    actionToken: text().unique(),
    actionTokenExpiresAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("purchase_invoice_reviews_attachment_idx").on(t.mailAttachmentId),
    index("purchase_invoice_reviews_status_idx").on(t.status),
    index("purchase_invoice_reviews_email_idx").on(t.emailId),
    index("purchase_invoice_reviews_reference_idx").on(t.proposedReference),
  ],
);

export type PurchaseInvoiceReview = typeof purchaseInvoiceReviews.$inferSelect;
export type NewPurchaseInvoiceReview = typeof purchaseInvoiceReviews.$inferInsert;

/* ============================================================================
 * Samplecatalogus (Magic Stone e.a.) — referentiecatalogus, GEEN voorraad.
 * Hiërarchie: collectie (serie) → product (item) → variant (kleur = sample) → maat.
 * Deze tabellen staan volledig los van `products` en tellen NOOIT mee in
 * voorraadtellingen of -waarde. Een variant kan optioneel naar een bestaand
 * product wijzen (existing_product_id) zodra we het al voeren.
 * ========================================================================== */

export const catalogVariantStatus = pgEnum("catalog_variant_status", [
  "sample_only", // alleen als sample binnen, (nog) niet leverbaar
  "available", // leverbaar op bestelling
  "discontinued",
]);

export const supplierOrderStatus = pgEnum("supplier_order_status", ["draft", "sent"]);

export const supplierOrderUnit = pgEnum("supplier_order_unit", ["stuk", "doos", "m2"]);

/** De series uit de leverancier-prijslijst, bv. "3D Big Panel Series". */
export const catalogCollections = pgTable(
  "catalog_collections",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    nameEn: text().notNull(),
    nameCn: text(),
    /** Bovenliggende groep voor de samplecatalogus-filter, bv. "Flexibel Stone" of "Vloeren". */
    category: text(),
    sortOrder: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [index("catalog_collections_sort_idx").on(t.sortOrder)],
);

/** Het item/type binnen een serie (品类), bv. "Travertine". */
export const catalogProducts = pgTable(
  "catalog_products",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    collectionId: uuid()
      .notNull()
      .references(() => catalogCollections.id, { onDelete: "cascade" }),
    nameEn: text().notNull(),
    nameCn: text(),
    sortOrder: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [index("catalog_products_collection_idx").on(t.collectionId)],
);

/** Een kleur = één fysiek sample. Drager van de (door ons gegenereerde) SKU. */
export const catalogVariants = pgTable(
  "catalog_variants",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    productId: uuid()
      .notNull()
      .references(() => catalogProducts.id, { onDelete: "cascade" }),
    /** Door ons gegenereerde, unieke SKU (op het label). Bij een gematcht
     *  bestaand product = de bestaande SKU; anders een nieuwe MS-#### code. */
    sku: text().notNull(),
    /** Bestaande SKU als we het product al voeren (= sku van het gekoppelde product). */
    legacySku: text(),
    /** FK naar de gewone productentabel; gevuld zodra we dit al voeren. */
    existingProductId: uuid().references(() => products.id, { onDelete: "set null" }),
    colorNameEn: text().notNull(),
    colorNameCn: text(),
    imageUrl: text(),
    /** Hebben we dit fysiek als sample in huis? */
    hasSample: boolean().notNull().default(false),
    /** Voeren/verkopen we dit al (true zodra gematcht aan een bestaand product)? */
    inRange: boolean().notNull().default(false),
    /** Fallback-verkoopprijs; bij voorkeur op maatniveau (catalog_variant_sizes). */
    salePrice: numeric({ precision: 14, scale: 2 }),
    supplierPrice: numeric({ precision: 14, scale: 2 }),
    currency: text().notNull().default("EUR"),
    status: catalogVariantStatus().notNull().default("sample_only"),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("catalog_variants_sku_idx").on(t.sku),
    index("catalog_variants_product_idx").on(t.productId),
    index("catalog_variants_existing_product_idx").on(t.existingProductId),
    index("catalog_variants_has_sample_idx").on(t.hasSample),
    index("catalog_variants_in_range_idx").on(t.inRange),
  ],
);

/** Beschikbare maten per variant — de prijs hoort hier (verschilt per maat). */
export const catalogVariantSizes = pgTable(
  "catalog_variant_sizes",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    variantId: uuid()
      .notNull()
      .references(() => catalogVariants.id, { onDelete: "cascade" }),
    productSize: text().notNull(), // bv. "1200x600", "2400x1200"
    thicknessMm: text(), // bv. "2.5~3.5"
    sqmPerBox: numeric({ precision: 14, scale: 3 }),
    pcsPerBox: integer(),
    kgPerBox: text(), // range, bv. "18~22"
    salePrice: numeric({ precision: 14, scale: 2 }),
    supplierPrice: numeric({ precision: 14, scale: 2 }),
    /** Hebben we deze specifieke maat fysiek op voorraad? */
    inStock: boolean().notNull().default(false),
    sortOrder: integer().notNull().default(0),
    ...timestamps,
  },
  (t) => [index("catalog_variant_sizes_variant_idx").on(t.variantId)],
);

export type CatalogCollection = typeof catalogCollections.$inferSelect;
export type CatalogProduct = typeof catalogProducts.$inferSelect;
export type CatalogVariant = typeof catalogVariants.$inferSelect;
export type CatalogVariantSize = typeof catalogVariantSizes.$inferSelect;

/* ----------------------------------------------- bestelbonnen naar leveranciers */

/**
 * Eén bestelbon per leverancier. Een winkelmandje met meerdere leveranciers
 * wordt bij genereren opgesplitst in één `supplier_orders`-record per leverancier.
 * Staat los van `purchaseOrders` (dat is het voorraad/betaal-systeem); een
 * verzonden bestelbon kan later handmatig naar een inkooporder gepromoot worden.
 */
export const supplierOrders = pgTable(
  "supplier_orders",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
    /** FK naar companies (type=supplier) indien bekend; anders alleen de naam. */
    supplierId: uuid().references(() => companies.id, { onDelete: "set null" }),
    /** Snapshot van de leveranciernaam (producten kunnen een vrije-tekst leverancier hebben). */
    supplierName: text().notNull(),
    supplierEmail: text(),
    /** Naam/ordernr. van de klant waarvoor besteld wordt (optioneel). */
    customerRef: text(),
    status: supplierOrderStatus().notNull().default("draft"),
    sentAt: timestamp({ withTimezone: true }),
    notes: text(),
    ...timestamps,
  },
  (t) => [
    index("supplier_orders_supplier_idx").on(t.supplierId),
    index("supplier_orders_status_idx").on(t.status),
  ],
);

/**
 * Regels van een bestelbon. Een regel wijst naar een catalogusvariant OF een
 * gewoon product (precies één van beide). SKU/omschrijving zijn een snapshot,
 * zodat de order reproduceerbaar blijft als prijzen/SKU's later wijzigen.
 */
export const supplierOrderItems = pgTable(
  "supplier_order_items",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    orderId: uuid()
      .notNull()
      .references(() => supplierOrders.id, { onDelete: "cascade" }),
    catalogVariantId: uuid().references(() => catalogVariants.id, { onDelete: "set null" }),
    productId: uuid().references(() => products.id, { onDelete: "set null" }),
    size: text(),
    qty: numeric({ precision: 14, scale: 3 }).notNull(),
    unit: supplierOrderUnit().notNull().default("stuk"),
    skuSnapshot: text().notNull(),
    description: text().notNull(),
    ...timestamps,
  },
  (t) => [
    index("supplier_order_items_order_idx").on(t.orderId),
    check(
      "supplier_order_items_one_target",
      sql`num_nonnulls(${t.catalogVariantId}, ${t.productId}) = 1`,
    ),
  ],
);

export type SupplierOrder = typeof supplierOrders.$inferSelect;
export type SupplierOrderItem = typeof supplierOrderItems.$inferSelect;

// ─────────────────────────────────────────────────────────────────────────────
// Leads generator — B2B prospecting + e-mailcampagnes.
// Prospects zijn koude, nog niet-gekwalificeerde bedrijven (gevonden via Google
// Places of geïmporteerd). Contacten blijven schoon; een prospect wordt pas een
// contact bij conversie. Alle verzendingen respecteren de suppressielijst en
// dragen een per-prospect afmeldtoken (AVG/LSSI).
// ─────────────────────────────────────────────────────────────────────────────

export const prospectCategory = pgEnum("prospect_category", [
  "architect",
  "aannemer",
  "makelaar",
  "interieur",
  "projectontwikkelaar",
  "hovenier",
  "overig",
]);

export const prospectStatus = pgEnum("prospect_status", [
  "new", // gevonden, nog niet benaderd
  "emailed", // campagne verstuurd
  "replied", // heeft gereageerd
  "bounced", // e-mail kwam niet aan
  "unsubscribed", // afgemeld
  "converted", // omgezet naar contact/klant
  "skipped", // handmatig overgeslagen
]);

export const prospectSource = pgEnum("prospect_source", ["google-places", "import", "manual"]);

export const prospects = pgTable(
  "prospects",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    companyName: text().notNull(),
    category: prospectCategory().notNull().default("overig"),
    email: text(),
    website: text(),
    phone: text(),
    addressLine: text(),
    city: text(),
    province: text(),
    country: text().default("ES"),
    source: prospectSource().notNull().default("manual"),
    sourceRef: text(), // google place_id of import-batch
    status: prospectStatus().notNull().default("new"),
    lawfulBasisNote: text(), // rechtsgrond/herkomst (AVG-verantwoording)
    unsubscribeToken: text().notNull().unique(),
    contactId: uuid().references((): AnyPgColumn => contacts.id, { onDelete: "set null" }),
    lastEmailedAt: timestamp({ withTimezone: true }),
    notes: text(),
    postalCode: text(),
    /** Vrije branchetekst uit het bestand — naast de vaste `category`. */
    sector: text(),
    /** Kolommen uit het bestand die geen eigen veld hebben ("50-100 medewerkers"). */
    tags: text().array(),
    /** Ingelezen maar bewust NIET als aanhef gebruikt: minder persoonsgegevens. */
    contactPersonName: text(),
    /** Uit welke upload deze rij komt — maakt "deze lijst terugdraaien" mogelijk. */
    importId: uuid().references((): AnyPgColumn => prospectImports.id, { onDelete: "set null" }),
    /** Hoe vaak dit adres al is gemaild, over campagnes heen (frequentiecap). */
    emailCount: integer().notNull().default(0),
    /** Niet mailen tot dit moment — handmatig of na een zachte bounce. */
    suppressUntil: timestamp({ withTimezone: true }),
    lastRepliedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // Hoofdletterongevoelig: Info@X.es en info@x.es zijn hetzelfde postvak.
    uniqueIndex("prospects_email_lower_uidx").on(sql`lower(${t.email})`),
    uniqueIndex("prospects_source_ref_uidx").on(t.sourceRef),
    index("prospects_status_idx").on(t.status),
    index("prospects_category_idx").on(t.category),
    index("prospects_city_idx").on(t.city),
    index("prospects_import_idx").on(t.importId),
    index("prospects_last_emailed_idx").on(t.lastEmailedAt),
  ],
);

export const prospectImportStatus = pgEnum("prospect_import_status", [
  "uploaded", // bestand staat in storage, kolommen nog niet gekozen
  "analyzed", // droogloop gedaan, wacht op bevestiging
  "applying", // wordt weggeschreven (kan meerdere rondes duren)
  "done",
  "failed",
]);

/**
 * Eén rij per upload. Twee redenen waarom dit een eigen tabel is en geen
 * tekstveld op de prospect:
 *
 *  - **Verantwoording.** Bij een gekochte of gescrapete lijst moet je kunnen
 *    laten zien waar die vandaan komt (AVG art. 5.2 / 30). `provenance`,
 *    `vendor` en `acquiredAt` zijn daarom verplicht in te vullen bij de upload.
 *  - **Terugdraaien.** `prospects.importId` wijst hierheen, dus een verkeerd
 *    ingelezen lijst is met één query weer weg.
 *
 * `processedRows` is tegelijk de hervat-cursor: 7.000 rijen wegschrijven kan
 * langer duren dan één serverless-verzoek mag, en dan gaat de volgende ronde
 * verder waar deze stopte.
 */
export const prospectImports = pgTable(
  "prospect_imports",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    label: text().notNull(),
    filename: text().notNull(),
    storagePath: text().notNull(),
    sheetName: text(),
    /** 1-gebaseerd, want dat is het rijnummer dat je in Excel ziet. */
    headerRow: integer().notNull().default(1),
    /** Per kolomindex het gekozen veld, zoals in lib/leads/prospect-columns.ts. */
    mapping: jsonb().$type<(string | null)[]>().notNull().default([]),
    defaultCategory: prospectCategory().notNull().default("overig"),
    language: text().notNull().default("es"),
    /** Waar komt deze lijst vandaan — verplicht, in gewone taal. */
    provenance: text().notNull(),
    vendor: text(),
    acquiredAt: timestamp({ withTimezone: true }),
    vendorRef: text(),
    totalRows: integer().notNull().default(0),
    processedRows: integer().notNull().default(0),
    insertedCount: integer().notNull().default(0),
    duplicateCount: integer().notNull().default(0),
    invalidCount: integer().notNull().default(0),
    skippedContactCount: integer().notNull().default(0),
    status: prospectImportStatus().notNull().default("uploaded"),
    error: text(),
    createdById: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("prospect_imports_status_idx").on(t.status)],
);

export const campaignStatus = pgEnum("campaign_status", ["draft", "queued", "sending", "paused", "sent"]);

export const emailCampaigns = pgTable(
  "email_campaigns",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text().notNull(),
    subject: text().notNull(),
    introText: text(),
    /** Verzendtaal van de mail: es (standaard) | nl | de | en. */
    language: text().notNull().default("es"),
    /** Productgroepen (collection-namen) die in de mail als tegels getoond worden. */
    groups: jsonb().$type<string[]>().notNull().default([]),
    /** Legacy: losse product-id's (niet meer gebruikt; groepen zijn de norm). */
    productIds: jsonb().$type<string[]>().notNull().default([]),
    audience: jsonb()
      .$type<{ categories: string[]; includeCustomers?: boolean; approvedMail?: { html: string; text: string }; explicitEmails?: string[] }>()
      .notNull()
      .default({ categories: [] }),
    status: campaignStatus().notNull().default("draft"),
    sentCount: integer().notNull().default(0),
    testSentAt: timestamp({ withTimezone: true }),
    sentAt: timestamp({ withTimezone: true }),
    createdById: uuid().references(() => users.id, { onDelete: "set null" }),
    /** Niet eerder beginnen dan dit moment. */
    scheduledAt: timestamp({ withTimezone: true }),
    /** Eigen dagcap; leeg = de algemene cap uit `bulk_mail_settings`. */
    dailyCap: integer(),
    /** Pauze tussen twee mails. Gelijkmatig druppelen is bij koude mail het punt. */
    throttleSeconds: integer().notNull().default(6),
    /** Verzendvenster in Madrid-tijd. */
    sendFromHour: integer().notNull().default(9),
    sendToHour: integer().notNull().default(18),
    weekdaysOnly: boolean().notNull().default(true),
    queuedCount: integer().notNull().default(0),
    failedCount: integer().notNull().default(0),
    /** Frequentiecap: niet naar wie binnen zoveel dagen al mail kreeg. */
    minDaysSinceLastEmail: integer().notNull().default(30),
    /** En nooit meer dan dit aantal mails per prospect, over campagnes heen. */
    maxEmailsPerProspect: integer().notNull().default(3),
    ...timestamps,
  },
  (t) => [index("email_campaigns_status_idx").on(t.status)],
);

/**
 * Eén rij met de instellingen voor het verzenden. In de database en niet in de
 * omgeving, zodat Teresa de cap kan verlagen en Nick in één klik alles kan
 * stilzetten zonder dat er iemand hoeft te deployen.
 */
export const bulkMailSettings = pgTable("bulk_mail_settings", {
  id: text().primaryKey().default("default"),
  /** Noodstop. Zet al het campagneverzenden stil, ook lopende campagnes. */
  paused: boolean().notNull().default(false),
  /** Waarom er gestopt is — door de noodrem gevuld. */
  pausedReason: text(),
  /** Eerste verzenddag; hieraan hangt het opwarmschema. */
  warmupStartedAt: timestamp({ withTimezone: true }),
  /** Handmatig plafond; mag omlaag en tot HARD_MAX omhoog. */
  dailyCapOverride: integer(),
  ...timestamps,
});

export const campaignSendStatus = pgEnum("campaign_send_status", [
  "queued", // staat in de wachtrij
  "sending", // door een ronde opgepakt
  "sent",
  "failed",
  "suppressed",
  "bounced",
  "complained",
]);

export const campaignRecipients = pgTable(
  "campaign_recipients",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    campaignId: uuid()
      .notNull()
      .references(() => emailCampaigns.id, { onDelete: "cascade" }),
    prospectId: uuid().references(() => prospects.id, { onDelete: "set null" }),
    email: text().notNull(),
    status: campaignSendStatus().notNull().default("queued"),
    error: text(),
    messageId: text(),
    /** Null zolang de mail nog in de wachtrij staat. */
    sentAt: timestamp({ withTimezone: true }),
    queuedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    attempts: integer().notNull().default(0),
    nextAttemptAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Wanneer een ronde deze rij oppakte — een rij die blijft hangen wordt na
     *  een kwartier door de onderhoudscron teruggezet. */
    lockedAt: timestamp({ withTimezone: true }),
    lastError: text(),
    /** Taal en naam waarmee de mail is opgemaakt, voor reproduceerbaarheid. */
    lang: text(),
    companyNameSnapshot: text(),
    /** Het token waarmee deze ontvanger zich kan afmelden. */
    unsubToken: text(),
    deliveredAt: timestamp({ withTimezone: true }),
    bouncedAt: timestamp({ withTimezone: true }),
    /** hard | soft | blocked — bepaalt of we het nog eens proberen. */
    bounceType: text(),
    complainedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index("campaign_recipients_campaign_idx").on(t.campaignId),
    uniqueIndex("campaign_recipients_campaign_email_uidx").on(t.campaignId, t.email),
    // Voor het oppakken van de volgende portie.
    index("campaign_recipients_claim_idx").on(t.status, t.nextAttemptAt),
    // Voor de dagteller: hoeveel is er vandaag over alle campagnes heen uit?
    index("campaign_recipients_sent_at_idx").on(t.sentAt),
    // Voor de webhook, die op het provider-id terugzoekt.
    index("campaign_recipients_message_idx").on(t.messageId),
  ],
);

export const suppressionReason = pgEnum("suppression_reason", [
  "unsubscribed",
  "bounced",
  "complaint",
  "manual",
]);

export const emailSuppressions = pgTable(
  "email_suppressions",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    email: text().notNull().unique(),
    reason: suppressionReason().notNull().default("unsubscribed"),
    note: text(),
    ...timestamps,
  },
);

export const prospectsRelations = relations(prospects, ({ one, many }) => ({
  contact: one(contacts, { fields: [prospects.contactId], references: [contacts.id] }),
  sends: many(campaignRecipients),
}));

export const emailCampaignsRelations = relations(emailCampaigns, ({ many }) => ({
  recipients: many(campaignRecipients),
}));

export const campaignRecipientsRelations = relations(campaignRecipients, ({ one }) => ({
  campaign: one(emailCampaigns, {
    fields: [campaignRecipients.campaignId],
    references: [emailCampaigns.id],
  }),
  prospect: one(prospects, {
    fields: [campaignRecipients.prospectId],
    references: [prospects.id],
  }),
}));

export type Prospect = typeof prospects.$inferSelect;
export type EmailCampaign = typeof emailCampaigns.$inferSelect;
export type CampaignRecipient = typeof campaignRecipients.$inferSelect;

/* --------------------------------------------------- infra: cache & limits */

/**
 * Mini key-value-cache, gedeeld over serverless-instances. Benaderd via raw
 * SQL in `lib/kv-cache.ts`; staat hier zodat drizzle-kit hem kent en `db:push`
 * hem nooit meer wil droppen.
 */
export const kvCache = pgTable("kv_cache", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * Flex-Surfaces: onze kostprijzen per variant voor bestellingen direct uit
 * China (FOB = fabrieksprijs + 15% handling; tot de haven + 40% vracht/invoer).
 * Staan bewust in de database en NIET in de code: de bron is intern. De vaste
 * verkoopprijzen staan wel in de code (lib/flex-surfaces/prijslijst.ts).
 * Ingelezen met scripts/flex-surfaces-kostprijzen.ts.
 */
export const flexCostPrices = pgTable(
  "flex_cost_prices",
  {
    ref: text().notNull(),
    lengthMm: integer().notNull(),
    widthMm: integer().notNull(),
    fobCost: numeric({ precision: 14, scale: 6 }),
    valenciaCost: numeric({ precision: 14, scale: 6 }),
    /** Datum van de bronlijst (yyyy-mm-dd). */
    priceListDate: date().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.ref, t.lengthMm, t.widthMm] })],
);

/** Vaste-venster-tellers voor `lib/rate-limit.ts` (raw SQL, zie hierboven). */
export const rateLimits = pgTable("rate_limits", {
  key: text().primaryKey(),
  windowStart: timestamp({ withTimezone: true }).notNull().defaultNow(),
  count: integer().notNull().default(1),
});

/* ============================================================ marketing-module
 *
 * Advertentiebeelden maken, naar Meta publiceren en terugmeten wat werkt.
 * Zie habitat-one-marketing-module-brief.pdf §4 (datamodel) en §8b (fase 5).
 * De CreativeSpec (JSON) is de waarheid; PNG's in Supabase Storage zijn een
 * afgeleide en altijd opnieuw te renderen. Soft links (geen harde FK's),
 * conform het `deliveries`-patroon elders in dit bestand.
 */

/** Herkomst van een beeld in de asset-bibliotheek. */
export const assetSource = pgEnum("asset_source", [
  "website",
  "instagram",
  "upload",
  "generated",
]);

/** Invalshoek van een tekstblok of creative. */
export const copyAngle = pgEnum("copy_angle", [
  "material",
  "price",
  "showroom",
  "project",
  "seasonal",
]);

/** Rol van een herbruikbaar tekstblok binnen een creative. */
export const copyRole = pgEnum("copy_role", ["eyebrow", "headline", "subline", "cta"]);

/** Pixelformaten voor Meta-plaatsingen: feed vierkant, feed portret, story. */
export const creativeFormat = pgEnum("creative_format", [
  "1080x1080",
  "1080x1350",
  "1080x1920",
]);

/** Levensloop van een CreativeSpec. `approved` kan alleen na validatie (fase 2). */
export const creativeStatus = pgEnum("creative_status", [
  "draft",
  "approved",
  "scheduled",
  "live",
  "archived",
]);

/**
 * Doelgroep-as voor targeting én de leerlaag (§8c): een sjabloon dat bij
 * Nederlandse kopers werkt hoeft bij Spaanse kopers niets te doen.
 */
export const audienceSegment = pgEnum("audience_segment", [
  "local_es",
  "expat_nl",
  "expat_en",
  "expat_de",
]);

/** Marktsegment van een gevolgde concurrent (fase 5). */
export const competitorSegment = pgEnum("competitor_segment", [
  "materials",
  "contractor",
  "architect",
  "estate_agent",
]);

/** Mediatype van een asset (U7): stilstaand beeld of video. */
export const assetMediaType = pgEnum("asset_media_type", ["image", "video"]);

/**
 * Elk bruikbaar beeld, ongeacht herkomst. Beelden worden bij ingest altijd
 * gekopieerd naar eigen Storage (`storagePath`) — bron-URL's (zeker die van
 * Instagram) verlopen; `sourceUrl` is alleen herkomst-administratie.
 */
/**
 * API-sleutels voor externe partijen (/api/v1). Alleen de SHA-256 van de sleutel
 * staat hier; de sleutel zelf zie je één keer bij aanmaken. Intrekken = revokedAt.
 */
export const apiKeys = pgTable("api_keys", {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  name: text().notNull(),
  keyHash: text().notNull(),
  /** Eerste tekens ("hab_3fK9…"), om de sleutel in de lijst te herkennen. */
  prefix: text().notNull(),
  scopes: text().array().notNull().default(sql`'{content:read,content:write}'::text[]`),
  createdBy: uuid().references(() => users.id, { onDelete: "set null" }),
  lastUsedAt: timestamp({ withTimezone: true }),
  revokedAt: timestamp({ withTimezone: true }),
  ...timestamps,
}, (t) => [uniqueIndex("api_keys_hash_idx").on(t.keyHash)]).enableRLS();

export const assets = pgTable(
  "assets",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    source: assetSource().notNull(),
    /** Beeld of video (U7). Video's hebben geen phash — dedupe op inhoudshash. */
    mediaType: assetMediaType().notNull().default("image"),
    /** Slug, IG-media-id of bestandsnaam — waarmee de bron het beeld aanduidt. */
    sourceRef: text(),
    /** Oorspronkelijke locatie; alleen herkomst, nooit als servebron gebruiken. */
    sourceUrl: text(),
    /** Onze eigen kopie in Storage — dé bron voor renderen en tonen. */
    storagePath: text().notNull(),
    width: integer(),
    height: integer(),
    /** Perceptuele hash voor duplicaatdetectie: duplicaat = bronnen samenvoegen. */
    phash: text(),
    /** Drie hexwaarden, voor paletvoorstellen in de editor. */
    dominantColors: jsonb().$type<string[]>(),
    /** Koppeling als het beeld bij een product hoort. */
    productId: uuid(),
    tags: text().array(),
    /** Organische IG-cijfers — alleen bij herkomst instagram. Hint, geen bewijs. */
    igMetrics: jsonb().$type<{ reach?: number; likes?: number; saved?: number }>(),
    /** Videoduur in seconden (browser-metadata bij upload); null bij beeld. */
    durationSeconds: numeric({ precision: 8, scale: 2 }),
    /** Eigen Storage-kopie van het posterframe; null bij beeld. */
    thumbnailPath: text(),
    ...timestamps,
  },
  (t) => [
    index("assets_source_idx").on(t.source),
    index("assets_product_idx").on(t.productId),
    index("assets_phash_idx").on(t.phash),
  ],
).enableRLS();

/**
 * Herbruikbare advertentietekst, per taal gelijkwaardig geschreven (§8c) —
 * dus géén vertaaltabel die aan het Engels hangt.
 */
export const copyBlocks = pgTable(
  "copy_blocks",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    angle: copyAngle().notNull(),
    locale: language().notNull(),
    role: copyRole().notNull(),
    text: text().notNull(),
    /** Null = generiek bruikbaar; anders productspecifiek. */
    productId: uuid(),
    /** Invulpatroon met tokens als {finish} of {price_from}; null = letterlijke tekst. */
    pattern: text(),
    ...timestamps,
  },
  (t) => [
    index("copy_blocks_locale_role_idx").on(t.locale, t.role),
    index("copy_blocks_product_idx").on(t.productId),
  ],
).enableRLS();

/**
 * De CreativeSpec is de waarheid; de PNG is een afgeleide (brief §3.2).
 * Wijzigen betekent dupliceren (§3.5): `parentId` wijst naar het origineel.
 */
export const creativeSpecs = pgTable(
  "creative_specs",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    productId: uuid(),
    assetId: uuid().notNull(),
    /** Sjabloonnaam uit de registry in lib/creatives/templates. */
    template: text().notNull(),
    /** Paletnaam uit lib/creatives/tokens.ts. */
    palette: text().notNull(),
    format: creativeFormat().notNull(),
    locale: language().notNull(),
    copy: jsonb().$type<{
      eyebrow?: string;
      headline: string;
      subline?: string;
      cta?: string;
      badge?: string;
    }>(),
    copyAngle: copyAngle(),
    status: creativeStatus().notNull().default("draft"),
    /** Gezet bij "Dupliceer en pas aan" — verwijst naar de bron-spec. */
    parentId: uuid().references((): AnyPgColumn => creativeSpecs.id),
    /**
     * Kaartvolgorde binnen een carrouselset (1..N, gegroepeerd via parentId;
     * de basis-spec is kaart 1). Null bij losse creatives en gewone sets.
     */
    carouselOrder: integer(),
    /** AI-voorstel voor de advertentietekst boven de carrousel — alleen op de basis-spec. */
    suggestedMessage: text(),
    createdBy: text(),
    ...timestamps,
  },
  (t) => [
    index("creative_specs_status_idx").on(t.status),
    index("creative_specs_product_idx").on(t.productId),
    index("creative_specs_asset_idx").on(t.assetId),
  ],
).enableRLS();

/**
 * Gerenderde PNG's per spec. Bij ongewijzigde `specHash` wordt de bestaande
 * render hergebruikt in plaats van opnieuw gerenderd.
 */
export const renders = pgTable(
  "renders",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    specId: uuid().notNull(),
    storagePath: text().notNull(),
    /** Hash over de genormaliseerde spec-JSON — cache-sleutel voor hergebruik. */
    specHash: text().notNull(),
    renderedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("renders_spec_hash_idx").on(t.specId, t.specHash)],
).enableRLS();

/**
 * Eigen campagne-records mét het Meta-object-id ernaast. `effectiveStatus` en
 * `reviewFeedback` worden bij elke statussync overschreven (brief §4).
 * Losse tabel naast `email_campaigns` (e-mailmarketing) — dit zijn Meta-ads.
 */
export const adCampaigns = pgTable(
  "campaigns",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text().notNull(),
    /** Meta-objective, bv. "OUTCOME_TRAFFIC" of "OUTCOME_LEADS". */
    objective: text(),
    metaId: text(),
    effectiveStatus: text(),
    reviewFeedback: jsonb(),
    lastSyncedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [uniqueIndex("campaigns_meta_idx").on(t.metaId)],
).enableRLS();

/**
 * Advertentiesets. Plannen gebeurt hier via `startTime`/`endTime`; dagdelen
 * (`dayparting`) vereisen een lifetime-budget — de UI valideert dat (§7).
 * Bedragen in euro's met cent-precisie (numeric, nooit floats).
 */
export const adSets = pgTable(
  "ad_sets",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    campaignId: uuid().notNull(),
    name: text().notNull(),
    metaId: text(),
    effectiveStatus: text(),
    reviewFeedback: jsonb(),
    startTime: timestamp({ withTimezone: true }),
    endTime: timestamp({ withTimezone: true }),
    dailyBudgetEur: numeric({ precision: 14, scale: 2 }),
    lifetimeBudgetEur: numeric({ precision: 14, scale: 2 }),
    /** Meta adset_schedule-blokken; alleen toegestaan mét lifetime-budget. */
    dayparting: jsonb(),
    /** Ruwe Meta-targeting zoals meegestuurd, voor reproduceerbaarheid. */
    targeting: jsonb(),
    /** Taal van de doelgroep — naast het segment de as waarlangs we leren. */
    locale: language(),
    /** Lokaal of expat (§8c) — verplicht vast te leggen bij aanmaken. */
    audienceSegment: audienceSegment(),
    lastSyncedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("ad_sets_campaign_idx").on(t.campaignId),
    uniqueIndex("ad_sets_meta_idx").on(t.metaId),
  ],
).enableRLS();

/**
 * Advertenties. `specId` is de brug tussen creatie en prestatie: via de spec
 * weet de leerlaag welke facetten (sjabloon, palet, taal, …) een ad had.
 * Meta-ads worden altijd gepauzeerd aangemaakt (§3.4).
 */
export const ads = pgTable(
  "ads",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    adSetId: uuid().notNull(),
    /** CreativeSpec (beeld-ads via de editor). Null bij video-ads (U7). */
    specId: uuid(),
    /**
     * Video-asset (U7). Precies één van specId/assetId is gevuld: de editor
     * is image-only, dus een video-ad verwijst direct naar het asset en
     * krijgt zijn copy uit copy_blocks in de publish-flow.
     */
    assetId: uuid(),
    name: text().notNull(),
    metaId: text(),
    /** Meta-id van de adcreative uit de publicatieketen (PNG → adimages → adcreatives). */
    metaCreativeId: text(),
    /** image_hash die Meta teruggeeft na upload — nodig voor de object_story_spec. */
    imageHash: text(),
    /**
     * Carrousel-advertentie: de spec-ids van álle kaartjes, in volgorde.
     * `specId` verwijst dan naar het eerste kaartje (de xor-check blijft
     * daardoor kloppen); een gewone beeld-ad laat dit veld null.
     */
    carouselSpecIds: jsonb().$type<string[]>(),
    effectiveStatus: text(),
    /** ad_review_feedback van Meta — afkeuringen prominent tonen in de lijst. */
    reviewFeedback: jsonb(),
    lastSyncedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    index("ads_ad_set_idx").on(t.adSetId),
    index("ads_spec_idx").on(t.specId),
    index("ads_asset_idx").on(t.assetId),
    uniqueIndex("ads_meta_idx").on(t.metaId),
    // Beeld-ad (spec) óf video-ad (asset) — nooit allebei, nooit geen van beide.
    check("ads_spec_xor_asset", sql`(spec_id is null) <> (asset_id is null)`),
  ],
).enableRLS();

/** Dagcijfers per advertentie; upsert op (adId, date) bij elke sync. */
export const adMetricsDaily = pgTable(
  "ad_metrics_daily",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    adId: uuid().notNull(),
    date: date().notNull(),
    impressions: integer().notNull().default(0),
    clicks: integer().notNull().default(0),
    /** Besteding in euro's, cent-precisie. */
    spend: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    leads: integer().notNull().default(0),
    reach: integer().notNull().default(0),
    frequency: numeric({ precision: 8, scale: 4 }),
  },
  (t) => [uniqueIndex("ad_metrics_daily_ad_date_idx").on(t.adId, t.date)],
).enableRLS();

/**
 * Uitvoer van de leerlaag (fase 4), nachtelijk volledig herbouwd. Per
 * facetwaarde geaggregeerde prestaties over de laatste 90 dagen, met de
 * statistiek uit de brief §8: Wilson lower bound voor CTR en empirical-Bayes-
 * gecorrigeerde kosten per lead. Onder de drempel (1.000 impressies én 7
 * dagen) toont de UI "nog te weinig data" — nooit een rauwe ranglijst.
 */
export const facetPerformance = pgTable(
  "facet_performance",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    /** Facetnaam: template | palette | format | locale | copy_angle |
     *  product_category | asset_source | has_price_badge |
     *  headline_length_bucket | audience_segment. */
    facet: text().notNull(),
    value: text().notNull(),
    impressions: integer().notNull().default(0),
    clicks: integer().notNull().default(0),
    spend: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
    leads: integer().notNull().default(0),
    /** Aantal onderscheiden advertenties waarop de uitspraak rust. */
    adCount: integer().notNull().default(0),
    /** Aantal advertentie-dagen — altijd tonen bij een oordeel. */
    adDays: integer().notNull().default(0),
    /** Wilson lower bound (95%) van de CTR — nooit het rauwe percentage tonen. */
    ctrWilsonLower: numeric({ precision: 8, scale: 6 }),
    /** Kosten per lead, met empirical Bayes naar het accountgemiddelde getrokken. */
    cplEbEur: numeric({ precision: 14, scale: 2 }),
    /** True zodra ≥ 1.000 impressies én ≥ 7 dagen looptijd. */
    meetsThreshold: boolean().notNull().default(false),
    computedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("facet_performance_facet_value_idx").on(t.facet, t.value)],
).enableRLS();

/** Gevolgde concurrent voor de advertentiemonitor (fase 5, ads_archive). */
export const competitors = pgTable(
  "competitors",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    name: text().notNull(),
    /**
     * Meta Page-ID. Null = prospect (U8): wel volgen op naam/website, page-id
     * nog opzoeken via de Ad Library-zoekactie; de wekelijkse sync slaat
     * prospects zonder id over. Uniek alleen op gevulde waarden.
     */
    metaPageId: text(),
    website: text(),
    segment: competitorSegment(),
    notes: text(),
    ...timestamps,
  },
  (t) => [uniqueIndex("competitors_page_idx").on(t.metaPageId)],
).enableRLS();

/**
 * Advertenties van concurrenten uit het publieke DSA-archief (ads_archive).
 * Alleen tekstvelden en verwijzingen — nooit beelden of video's van
 * concurrenten naar onze Storage (brief §8b, "Verboden en toegestaan").
 * Een gestopte advertentie krijgt `deliveryStop` en verdwijnt niet.
 */
export const competitorAds = pgTable(
  "competitor_ads",
  {
    id: uuid()
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    competitorId: uuid().notNull(),
    metaAdArchiveId: text().notNull(),
    firstSeen: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp({ withTimezone: true }).notNull().defaultNow(),
    deliveryStart: timestamp({ withTimezone: true }),
    deliveryStop: timestamp({ withTimezone: true }),
    /** ad_creative_bodies — feitelijke onderzoeksdata, nooit hergebruiken in eigen creatives. */
    bodies: jsonb().$type<string[]>(),
    /** ad_creative_link_titles. */
    titles: jsonb().$type<string[]>(),
    languages: text().array(),
    platforms: text().array(),
    euTotalReach: integer(),
    /** age_country_gender_reach_breakdown, ruw bewaard. */
    reachBreakdown: jsonb(),
    /** Verwijzing naar Meta's snapshot — bewust geen eigen kopie. */
    snapshotUrl: text(),
    /** Afgeleid: looptijd in dagen — dé proxy voor winstgevendheid van buitenaf. */
    daysRunning: integer(),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("competitor_ads_archive_idx").on(t.competitorId, t.metaAdArchiveId),
    index("competitor_ads_last_seen_idx").on(t.lastSeen),
  ],
).enableRLS();

/* ------------------------------------------------ marketing-module relations */

export const assetsRelations = relations(assets, ({ one, many }) => ({
  product: one(products, { fields: [assets.productId], references: [products.id] }),
  creativeSpecs: many(creativeSpecs),
}));

export const copyBlocksRelations = relations(copyBlocks, ({ one }) => ({
  product: one(products, { fields: [copyBlocks.productId], references: [products.id] }),
}));

export const creativeSpecsRelations = relations(creativeSpecs, ({ one, many }) => ({
  product: one(products, { fields: [creativeSpecs.productId], references: [products.id] }),
  asset: one(assets, { fields: [creativeSpecs.assetId], references: [assets.id] }),
  parent: one(creativeSpecs, {
    fields: [creativeSpecs.parentId],
    references: [creativeSpecs.id],
    relationName: "specParent",
  }),
  variants: many(creativeSpecs, { relationName: "specParent" }),
  renders: many(renders),
  ads: many(ads),
}));

export const rendersRelations = relations(renders, ({ one }) => ({
  spec: one(creativeSpecs, { fields: [renders.specId], references: [creativeSpecs.id] }),
}));

export const adCampaignsRelations = relations(adCampaigns, ({ many }) => ({
  adSets: many(adSets),
}));

export const adSetsRelations = relations(adSets, ({ one, many }) => ({
  campaign: one(adCampaigns, { fields: [adSets.campaignId], references: [adCampaigns.id] }),
  ads: many(ads),
}));

export const adsRelations = relations(ads, ({ one, many }) => ({
  adSet: one(adSets, { fields: [ads.adSetId], references: [adSets.id] }),
  spec: one(creativeSpecs, { fields: [ads.specId], references: [creativeSpecs.id] }),
  asset: one(assets, { fields: [ads.assetId], references: [assets.id] }),
  metricsDaily: many(adMetricsDaily),
}));

export const adMetricsDailyRelations = relations(adMetricsDaily, ({ one }) => ({
  ad: one(ads, { fields: [adMetricsDaily.adId], references: [ads.id] }),
}));

export const competitorsRelations = relations(competitors, ({ many }) => ({
  ads: many(competitorAds),
}));

export const competitorAdsRelations = relations(competitorAds, ({ one }) => ({
  competitor: one(competitors, {
    fields: [competitorAds.competitorId],
    references: [competitors.id],
  }),
}));

export type Asset = typeof assets.$inferSelect;
export type CopyBlock = typeof copyBlocks.$inferSelect;
export type CreativeSpec = typeof creativeSpecs.$inferSelect;
export type Render = typeof renders.$inferSelect;
export type AdCampaign = typeof adCampaigns.$inferSelect;
export type AdSet = typeof adSets.$inferSelect;
export type Ad = typeof ads.$inferSelect;
export type AdMetricsDaily = typeof adMetricsDaily.$inferSelect;
export type FacetPerformance = typeof facetPerformance.$inferSelect;
export type Competitor = typeof competitors.$inferSelect;
export type CompetitorAd = typeof competitorAds.$inferSelect;

/** CRM suggestions only: never executes mail actions or financial postings. */
export const inboxSuggestions = pgTable("inbox_suggestions", {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  emailId: uuid().notNull().references(() => emailInbox.id, { onDelete: "cascade" }),
  category: text().notNull().default("important"),
  needsReply: boolean().notNull().default(false),
  summary: text().notNull(),
  reason: text().notNull(),
  deadline: text(),
  draft: text(),
  draftSubject: text(),
  draftAttachments: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
  source: text().notNull().default("rules"),
  status: text().notNull().default("open"),
  reviewedBy: uuid().references(() => users.id, { onDelete: "set null" }),
  reviewedAt: timestamp({ withTimezone: true }),
  ...timestamps,
}, (t) => [uniqueIndex("inbox_suggestions_email_idx").on(t.emailId), index("inbox_suggestions_status_idx").on(t.status)]);

/* ---------------------------------------------------------------------------
   Nabellen na een campagne
--------------------------------------------------------------------------- */

export const prospectCallOutcome = pgEnum("prospect_call_outcome", [
  "geen-antwoord",
  "terugbellen",
  "interesse",
  "afspraak",
  "geen-interesse",
  "verkeerd-nummer",
]);

/**
 * Eén belpoging bij een prospect. Een eigen tabel en geen kolom op `prospects`,
 * omdat nabellen vaak twee of drie pogingen kost en je bij de tweede wil zien
 * wat er de eerste keer is gezegd.
 */
export const prospectCalls = pgTable(
  "prospect_calls",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    prospectId: uuid()
      .notNull()
      .references(() => prospects.id, { onDelete: "cascade" }),
    calledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    outcome: prospectCallOutcome().notNull(),
    note: text(),
    /** Wie er gebeld heeft — voor de terugkoppeling in het team. */
    userId: uuid().references(() => users.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [index("prospect_calls_prospect_idx").on(t.prospectId, t.calledAt)],
);

/** Interne presentatieafspraak; verandert geen dealerstatus of facturen. */
export const presentationAgreements = pgTable("presentation_agreements", {
  id: uuid().primaryKey().defaultRandom(),
  contactId: uuid().notNull().references(() => contacts.id, { onDelete: "restrict" }),
  version: integer().notNull().default(1),
  title: text().notNull(),
  mode: text().notNull(),
  valueEur: numeric({ precision: 14, scale: 2 }).notNull(),
  contributionEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
  costEur: numeric({ precision: 14, scale: 2 }),
  paidEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
  rate: numeric({ precision: 5, scale: 2 }).notNull().default("0"),
  minimumOrderEur: numeric({ precision: 14, scale: 2 }).notNull().default("0"),
  remainder: text().notNull().default("minimum"),
  expiresOn: date(),
  terms: text().notNull(),
  approvedBy: uuid().notNull().references(() => users.id),
  ...timestamps,
}, t => [uniqueIndex("presentation_agreements_contact_idx").on(t.contactId),
  check("presentation_agreements_mode_check", sql`${t.mode} in ('first_order', 'spread', 'free', 'contribution')`),
  check("presentation_agreements_amount_check", sql`${t.valueEur} > 0 and ${t.contributionEur} >= 0 and ${t.contributionEur} <= ${t.valueEur} and ${t.paidEur} >= 0 and ${t.paidEur} <= ${t.valueEur} - ${t.contributionEur} and (${t.costEur} is null or ${t.costEur} >= 0) and ${t.rate} between 0 and 100 and ${t.minimumOrderEur} >= 0`),
  check("presentation_agreements_remainder_check", sql`${t.remainder} in ('minimum', 'carry')`),
]);

/** Handmatig bevestigde verrekening op een bestaande order/factuur. */
export const presentationRedemptions = pgTable("presentation_redemptions", {
  id: uuid().primaryKey().defaultRandom(),
  agreementId: uuid().notNull().references(() => presentationAgreements.id, { onDelete: "restrict" }),
  reference: text().notNull(),
  orderEur: numeric({ precision: 14, scale: 2 }).notNull(),
  amountEur: numeric({ precision: 14, scale: 2 }).notNull(),
  bookedOn: date().notNull(),
  note: text(),
  createdBy: uuid().notNull().references(() => users.id),
  voidedAt: timestamp({ withTimezone: true }),
  voidedBy: uuid().references(() => users.id),
  voidReason: text(),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [index("presentation_redemptions_agreement_idx").on(t.agreementId),
  uniqueIndex("presentation_redemptions_reference_idx").on(t.agreementId, t.reference).where(sql`${t.voidedAt} is null`),
  check("presentation_redemptions_amount_check", sql`${t.amountEur} > 0 and ${t.orderEur} >= ${t.amountEur}`),
]);

/** Relatiedoel staat los van beroep/contacttype. */
export const partnerProfiles = pgTable("partner_profiles", {
  contactId: uuid().primaryKey().references(() => contacts.id, { onDelete: "restrict" }),
  version: integer().notNull().default(1),
  interest: text().notNull().default("unknown"),
  stage: text().notNull().default("new"),
  language: text().notNull().default("en-es"),
  ownerId: uuid().references(() => users.id),
  nextAction: text(), nextActionOn: date(),
  notes: text().notNull().default(""),
  active: boolean().notNull().default(false),
  published: boolean().notNull().default(false),
  activeContractId: uuid(),
  publicName: text(), publicAddress: text(), publicCity: text(), publicCountry: text(),
  publicEmail: text(), publicPhone: text(), publicWebsite: text(),
  latitude: numeric({ precision: 10, scale: 7 }), longitude: numeric({ precision: 10, scale: 7 }),
  ...timestamps,
}, t => [check("partner_profiles_interest_check", sql`${t.interest} in ('unknown','interested','candidate','not_interested')`),
  check("partner_profiles_stage_check", sql`${t.stage} in ('new','contacted','discussion','proposal','active','later','stopped')`),
  check("partner_profiles_public_check", sql`not ${t.published} or ${t.active}`)]);

/** Concepten én exact verzonden inhoud. Sending/unknown nooit automatisch opnieuw sturen. */
export const partnerMessages = pgTable("partner_messages", {
  id: uuid().primaryKey().defaultRandom(),
  contactId: uuid().notNull().references(() => contacts.id, { onDelete: "restrict" }),
  status: text().notNull().default("draft"),
  source: text().notNull().default("crm"),
  personal: boolean().notNull().default(true),
  mailboxUser: text().notNull(), toEmail: text().notNull(),
  subject: text().notNull(), body: text().notNull(), html: text(),
  messageId: text(), referencesHeader: text(),
  /** `catalogus` = pad in de PDF-bibliotheek (Catalogi); die wordt pas bij versturen opgehaald. */
  attachments: jsonb().$type<Array<{ name: string; size: number; catalogus?: string; catalogusLink?: string }>>().notNull().default(sql`'[]'::jsonb`),
  authorId: uuid().references(() => users.id),
  sentAt: timestamp({ withTimezone: true }),
  ...timestamps,
}, t => [index("partner_messages_contact_idx").on(t.contactId, t.sentAt),
  uniqueIndex("partner_messages_identity_idx").on(t.mailboxUser, t.messageId),
  check("partner_messages_status_check", sql`${t.status} in ('draft','sending','sent','unknown')`)]);

/** Iedere versie bewaart tekst, gebied en handmatig geverifieerd ondertekend bewijs. */
export const partnerContracts = pgTable("partner_contracts", {
  id: uuid().primaryKey().defaultRandom(),
  contactId: uuid().notNull().references(() => contacts.id, { onDelete: "restrict" }),
  version: integer().notNull(),
  body: text().notNull(),
  validFrom: date().notNull(), validUntil: date().notNull(),
  exclusive: boolean().notNull().default(false),
  latitude: numeric({ precision: 10, scale: 7 }), longitude: numeric({ precision: 10, scale: 7 }),
  radiusKm: numeric({ precision: 8, scale: 2 }),
  territoryTerms: text().notNull(),
  legalReviewed: boolean().notNull().default(false),
  signedPath: text(), signedHash: text(),
  habitatSigner: text(), partnerSigner: text(), signedOn: date(),
  verifiedBy: uuid().references(() => users.id), verifiedAt: timestamp({ withTimezone: true }),
  createdBy: uuid().notNull().references(() => users.id),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex("partner_contracts_version_idx").on(t.contactId, t.version),
  check("partner_contracts_dates_check", sql`${t.validUntil} >= ${t.validFrom}`),
  check("partner_contracts_radius_check", sql`not ${t.exclusive} or (${t.radiusKm} > 0 and ${t.latitude} between -90 and 90 and ${t.longitude} between -180 and 180)`)]);

/* ------------------------------------------------------- social media (weekplan) */

/** Soort social-post: carrousel, losse foto, uitleg/montage (carrousel) of video (Reel). */
export const socialPostKind = pgEnum("social_post_kind", ["carousel", "single", "howto", "video"]);

/**
 * Levenscyclus: `draft` (klaargezet, staat als concept in Zernio) → `approved`
 * (akkoord, inplannen nog niet gelukt) → `scheduled` (ingepland in Zernio) →
 * `published`. Er gaat NIETS online zonder akkoord van de eigenaar.
 */
export const socialPostStatus = pgEnum("social_post_status", [
  "draft",
  "approved",
  "scheduled",
  "published",
  "rejected",
  "failed",
]);

/**
 * Eén geplande Instagram/Facebook-post (lib/social). De wekelijkse cron zet de
 * posts voor de volgende week klaar; uniek op `plannedDate`, zodat opnieuw
 * draaien nooit een week dubbel aanmaakt.
 */
export const socialPosts = pgTable(
  "social_posts",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    /** Maandag van de week waar deze post bij hoort (Europe/Madrid). */
    weekStart: date().notNull(),
    plannedDate: date().notNull(),
    /** Publicatietijd, klok in Madrid ("19:00"). */
    publishTime: text().notNull().default("19:00"),
    /** Volgnummer binnen de week (0 = eerste postdag). */
    slot: integer().notNull(),
    /** Afgeleid thema (lib/social/themes.ts), bv. "shower" of "installation". */
    theme: text().notNull(),
    kind: socialPostKind().notNull(),
    caption: text().notNull().default(""),
    /** Gekozen beelden uit de bibliotheek, in carrouselvolgorde. */
    assetIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** Bronbeeld voor de AI-video (videopost). */
    videoSourceAssetId: uuid(),
    /** Video uit de bibliotheek (handmatig gekoppeld). */
    videoAssetId: uuid(),
    /** Publieke mp4-URL (Higgsfield-resultaat of handmatig geplakt). */
    videoUrl: text(),
    /** Prompt waarmee de video wordt/werd gegenereerd. */
    videoPrompt: text(),
    /** Lopende Higgsfield-job; null als er geen job loopt. */
    videoJob: jsonb().$type<{ requestId: string; statusUrl: string; submittedAt: string }>(),
    /** Bevat AI-gegenereerd beeld/video → Instagram-label "AI-gegenereerd". */
    aiGenerated: boolean().notNull().default(false),
    status: socialPostStatus().notNull().default("draft"),
    /** Zernio-post (één post met beide platforms). */
    zernioPostId: text(),
    /** Zernio-media-URL's van de voorbereide (bijgesneden) beelden/video. */
    zernioMediaUrls: jsonb().$type<string[]>(),
    /** Platform → Zernio-account-id waarop de post staat. */
    zernioAccounts: jsonb().$type<Record<string, string>>(),
    error: text(),
    approvedBy: uuid().references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp({ withTimezone: true }),
    /** Het moment waarop Zernio publiceert (na akkoord). */
    scheduledFor: timestamp({ withTimezone: true }),
    publishedAt: timestamp({ withTimezone: true }),
    /** Wanneer de eigenaar de weekmail over deze post kreeg. */
    notifiedAt: timestamp({ withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("social_posts_planned_date_idx").on(t.plannedDate),
    index("social_posts_week_idx").on(t.weekStart),
    index("social_posts_status_idx").on(t.status),
  ],
).enableRLS();

/**
 * Welk beeld wanneer in een social-post zat — de planner slaat recent
 * gebruikte beelden over. Afgewezen posts geven hun beelden weer vrij.
 */
export const socialAssetUsage = pgTable(
  "social_asset_usage",
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    assetId: uuid().notNull().references(() => assets.id, { onDelete: "cascade" }),
    postId: uuid().notNull().references(() => socialPosts.id, { onDelete: "cascade" }),
    usedOn: date().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("social_asset_usage_post_asset_idx").on(t.postId, t.assetId),
    index("social_asset_usage_asset_idx").on(t.assetId, t.usedOn),
  ],
).enableRLS();
