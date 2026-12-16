"use client";
import { useDateLocale } from "@/components/taal-provider";
import { useT as useUiTranslation } from '@/components/taal-provider';

import { AlertTriangle, Plus, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button, Input, Select } from "@/components/ui";
import type { ProductOption } from "@/app/(app)/_options";
import type { DocumentLineItem } from "@/lib/db/schema";
import { documentSummary, lineDiscountAmount, lineGross, lineNet, lineTotalIncl, lineUnitPrice, orderDiscountEligible, orderDiscountPlan } from "@/lib/documents";
import { LINE_CATEGORIES, vatForCategory } from "@/lib/products";
import { cn, formatEUR } from "@/lib/utils";
import { catalogLineCost } from "@/lib/catalog-line-cost";

/** Eén uitvoering/maat van een product, zoals de kiezer die krijgt. */
type ProductMaat = NonNullable<ProductOption["additionalSizes"]>[number];

/** Below this margin a line is flagged amber; below 0 it's flagged red. */
const LOW_MARGIN_PCT = 15;

/** Rond een geldbedrag af op 2 decimalen (centen). */
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Bezorgtarief op basis van de enkele-reis afstand (km):
 * - €2,50/km tot 25 km, daarboven €1,80/km (oplopend/getrapt)
 * - enkele reis (roundTripFactor 1; zet op 2 voor heen + terug)
 * - starttarief €50 (minimum); pas als het km-bedrag hoger is, tellen de km
 */
const DELIVERY_PRICING = {
  baseFee: 50,
  ratePerKmUpTo25: 2.5,
  ratePerKmBeyond25: 1.8,
  tierKm: 25,
  roundTripFactor: 1,
};

function deliveryCostForKm(km: number): number {
  if (!(km > 0)) return 0;
  const oneWay =
    km <= DELIVERY_PRICING.tierKm
      ? km * DELIVERY_PRICING.ratePerKmUpTo25
      : DELIVERY_PRICING.tierKm * DELIVERY_PRICING.ratePerKmUpTo25 +
        (km - DELIVERY_PRICING.tierKm) * DELIVERY_PRICING.ratePerKmBeyond25;
  const trip = oneWay * DELIVERY_PRICING.roundTripFactor;
  return Math.max(DELIVERY_PRICING.baseFee, round2(trip));
}

type Row = {
  name: string;
  description: string;
  units: string;
  price: string;
  discount: string;
  taxRate: string;
  category: string;
  productId: string;
  phase: string;
  /** Eenheid (m², stuk, …) — alleen weergave, moet het opslaan overleven. */
  unit?: string;
  /** Kozijn-calculator: kostprijs/leveranciersprijs/marge blijven op de regel. */
  costEur?: string;
  pricingBasis?: "construction" | "catalog";
  supplierPriceEur?: string;
  marginPct?: string;
  /** Verwijzing naar het voorschot dat deze (negatieve) regel verrekent —
   * moet het opslaan overleven, anders wordt het voorschot nooit als
   * verrekend gemarkeerd en trekt een volgende factuur het nóg een keer af. */
  advanceRef?: string;
  /** Flex-Surfaces-regel (direct uit China): moet het opslaan overleven. */
  flex?: DocumentLineItem["flex"];
};

/** Kozijn-import: +15% handling en +40% invoer bovenop de leveranciersprijs. */
const KOZIJN_HANDLING_PCT = 15;
const KOZIJN_IMPORT_PCT = 40;
const KOZIJN_COST_FACTOR = 1 + (KOZIJN_HANDLING_PCT + KOZIJN_IMPORT_PCT) / 100; // 1,55

function emptyRow(category = "materiaal"): Row {
  return {
    name: "",
    description: "",
    units: "1",
    price: "",
    discount: "0",
    taxRate: String(vatForCategory(category)),
    category,
    productId: "",
    phase: "",
  };
}

function rowToItem(r: Row): DocumentLineItem {
  return {
    name: r.name.trim(),
    description: r.description.trim() || undefined,
    units: Number(r.units) || 0,
    price: Number(r.price) || 0,
    discount: Number(r.discount) || 0,
    taxRate: Number(r.taxRate) || 0,
    category: r.category || undefined,
    productId: r.productId || undefined,
    phase: r.phase.trim() || undefined,
    unit: r.unit || undefined,
    costEur: r.costEur != null && r.costEur !== "" ? Number(r.costEur) : undefined,
            pricingBasis: r.pricingBasis,
    supplierPriceEur:
      r.supplierPriceEur != null && r.supplierPriceEur !== "" ? Number(r.supplierPriceEur) : undefined,
    marginPct: r.marginPct != null && r.marginPct !== "" ? Number(r.marginPct) : undefined,
  };
}

/** Volgorde van de hoofdgroepen (collecties) in de product-pop-up. */
const COLLECTION_ORDER = [
  "Wandpanelen",
  "Badkamer",
  "Badkamer accessoires",
  "Binnen en buiten deuren",
  "Tuinmeubilair",
];

export function LineItemsEditor({
  name = "items",
  initialItems,
  products = [],
  onDistance,
  onSuggest,
  onDistanceCoords,
}: {
  name?: string;
  initialItems?: DocumentLineItem[] | null;
  products?: ProductOption[];
  /** Server-action: berekent km showroom → het ingevulde leveradres (tekst). */
  onDistance?: (address: string) => Promise<number | null>;
  /** Server-action: adres-suggesties (autocomplete). */
  onSuggest?: (query: string) => Promise<{ label: string; lng: number; lat: number }[]>;
  /** Server-action: km showroom → exacte coördinaten van een gekozen suggestie. */
  onDistanceCoords?: (lng: number, lat: number) => Promise<number | null>;
}) {
  const uiDateLocale = useDateLocale();
  const uiT = useUiTranslation();
  const [rows, setRows] = useState<Row[]>(() =>
    initialItems && initialItems.length > 0
      ? initialItems.map((it) => ({
          name: it.name,
          description: it.description ?? "",
          units: String(it.units),
          price: String(round2(Number(it.price) || 0)),
          discount: String(it.discount ?? 0),
          taxRate: String(it.taxRate ?? 21),
          category: it.category ?? "materiaal",
          productId: it.productId ?? "",
          phase: it.phase ?? "",
          unit: it.unit ?? undefined,
          costEur: it.costEur != null ? String(it.costEur) : undefined,
          pricingBasis: it.pricingBasis,
          supplierPriceEur: it.supplierPriceEur != null ? String(it.supplierPriceEur) : undefined,
          marginPct: it.marginPct != null ? String(it.marginPct) : undefined,
          advanceRef: it.advanceRef ?? undefined,
          flex: it.flex,
        }))
      : [emptyRow()],
  );

  // Klanttype bepaalt welke prijs we trekken uit de productcatalogus.
  // 'particulier' = showroom-prijs (priceEur); 'aannemer' = B2B (tradePriceEur,
  // valt terug op priceEur als die leeg is).
  const [audience, setAudience] = useState<"particulier" | "aannemer">("particulier");

  const totals = documentSummary(rows.map(rowToItem).filter((r) => r.name.length > 0));

  // Korting op de hele order: één keer invullen i.p.v. regel voor regel.
  const [orderDiscount, setOrderDiscount] = useState("");
  const [orderDiscountMode, setOrderDiscountMode] = useState<"pct" | "eur">("pct");
  const applyOrderDiscount = () => {
    const value = Number(String(orderDiscount).replace(",", "."));
    if (!Number.isFinite(value) || value < 0) return;
    if (orderDiscountMode === "pct" || value === 0) {
      const pct = Math.min(100, value);
      setRows((rs) => rs.map((row) => (orderDiscountEligible(rowToItem(row)) ? { ...row, discount: String(pct) } : row)));
      return;
    }
    // € ex. btw: lege regels tellen niet mee in de verdeling.
    setRows((rs) => {
      const telt = rs.map((row) => row.name.trim().length > 0);
      const plan = orderDiscountPlan(rs.map((row, i) => (telt[i] ? rowToItem(row) : { ...rowToItem(row), price: 0 })), value);
      if (!plan) return rs;
      return rs.map((row, i) => (plan[i] == null ? row : { ...row, discount: String(plan[i]) }));
    });
  };
  const productCostOf = catalogLineCost(products);
  /** Kostprijs van een regel: eigen costEur (kozijn), anders via productId of SKU. */
  const costOfRow = (r: Row): number | null => {
    if (r.costEur != null && r.costEur !== "") return Number(r.costEur);
    return productCostOf(r) ?? null;
  };

  const priceFor = (p: { priceEur: string | null; tradePriceEur: string | null }) =>
    audience === "aannemer" && p.tradePriceEur ? p.tradePriceEur : p.priceEur;

  // Productkeuze-scherm (pop-up): zoeken + filteren op collectie (hoofdgroep).
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerCol, setPickerCol] = useState("all");
  const [addedIds, setAddedIds] = useState<Set<string>>(new Set());
  /** Welke productregels hun uitvoeringen laten zien. Een merkassortiment heeft
   *  er tot 112 per product; die allemaal uitklappen maakt de lijst onleesbaar. */
  const [openMaten, setOpenMaten] = useState<Set<string>>(new Set());
  const toggleMaten = (id: string) =>
    setOpenMaten((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const productCollections = Array.from(
    new Set(products.map((p) => p.collection?.trim() || "Overig")),
  ).sort((a, b) => {
    const ia = COLLECTION_ORDER.indexOf(a);
    const ib = COLLECTION_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  const pickerProducts = products.filter((p) => {
    const col = p.collection?.trim() || "Overig";
    if (pickerCol !== "all" && col !== pickerCol) return false;
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return true;
    if (`${p.name} ${p.sku ?? ""} ${p.category ?? ""} ${col}`.toLowerCase().includes(q)) return true;
    // Ook op de uitvoering zoeken. Een merkassortiment heeft de prijs per
    // uitvoering ("Mat zwart", "BRA-5-S-159"); wie daarop zoekt vond eerder
    // niets, want alleen de productnaam werd doorzocht.
    return (p.additionalSizes ?? []).some((m) =>
      `${m.label ?? ""} ${m.sku ?? ""}`.toLowerCase().includes(q),
    );
  });
  /** De uitvoeringen van dit product, met de zoekterm erop toegepast. */
  const matenVoor = (p: ProductOption) => {
    const alle = (p.additionalSizes ?? []).filter((m) => m.label);
    const q = pickerQuery.trim().toLowerCase();
    if (!q) return { zichtbaar: alle, totaal: alle.length, gefilterd: false };
    const raak = alle.filter((m) => `${m.label} ${m.sku ?? ""}`.toLowerCase().includes(q));
    return raak.length
      ? { zichtbaar: raak, totaal: alle.length, gefilterd: raak.length < alle.length }
      : { zichtbaar: alle, totaal: alle.length, gefilterd: false };
  };
  /** Laagste uitvoeringsprijs — zodat een product met alleen uitvoeringen geen
   *  streepje toont maar "vanaf € …". */
  const vanafPrijs = (p: ProductOption) => {
    const prijzen = (p.additionalSizes ?? [])
      .map((m) => (m.priceEur != null ? Number(m.priceEur) : null))
      .filter((v): v is number => v != null && v > 0);
    return prijzen.length ? Math.min(...prijzen) : null;
  };
  // Binnen de resultaten groeperen op categorie (producten staan al op categorie gesorteerd).
  const pickerGroups: { cat: string; items: typeof pickerProducts }[] = [];
  for (const p of pickerProducts) {
    const cat = p.category?.trim() || "Overig";
    const last = pickerGroups[pickerGroups.length - 1];
    if (!last || last.cat !== cat) pickerGroups.push({ cat, items: [p] });
    else last.items.push(p);
  }
  const openPicker = () => {
    setAddedIds(new Set());
    setPickerQuery("");
    setPickerCol("all");
    setPickerOpen(true);
  };

  const patchRow = (i: number, patch: Partial<Row>) =>
    setRows((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const addRow = () => setRows((rs) => [...rs, emptyRow()]);
  const removeRow = (i: number) =>
    setRows((rs) => (rs.length > 1 ? rs.filter((_, idx) => idx !== i) : rs));

  const addFromProduct = (productId: string, size?: ProductMaat) => {
    const p = products.find((x) => x.id === productId);
    if (!p) return;
    // Een gekozen uitvoering moet een eigen bevestigde verkoopprijs hebben.
    const basePrice = priceFor(p);
    const sizePrice = size ? (size.priceEur ?? null) : (basePrice ? Number(basePrice) : null);
    if (!(Number(sizePrice) > 0)) return; // Unpriced variants require a confirmed catalogue price.
    const row: Row = {
      name: size ? `${p.name} — ${size.label}` : p.name,
      // De uitvoeringscode erbij: dát is wat er straks op de bestelling naar de
      // leverancier moet, en zonder die code is "Mat zwart" niet te bestellen.
      description: size
        ? size.sku
          ? `${size.label} · ${size.sku}`
          : size.label
        : p.category
          ? p.category
          : "",
      units: "1",
      price: sizePrice != null ? String(round2(sizePrice)) : "",
      discount: "0",
      taxRate: String(p.vatRate ?? 21),
      category: "materiaal",
      productId: p.id,
      // Snapshot the selected size's cost so saving/reopening keeps its margin.
      costEur: size ? (size.costEur != null ? String(size.costEur) : undefined) : p.costEur ?? undefined,
      phase: "",
    };
    setRows((rs) =>
      rs.length === 1 && !rs[0].name.trim() && !rs[0].productId ? [row] : [...rs, row],
    );
  };

  // --- Kozijn-calculator (import China): leverancier × 1,55 + marge ---
  const [kozijnOpen, setKozijnOpen] = useState(false);
  const [koz, setKoz] = useState({ name: "", units: "1", supplier: "", margin: "30", currency: "USD", rate: "0.92" });
  const kozSupplier = Number(koz.supplier) || 0; // in de gekozen valuta
  const kozRate = Number(koz.rate) || 1;
  const kozIsUsd = koz.currency === "USD";
  // Leveranciersprijs (evt. USD) → EUR vóór de import-opslag + marge.
  const kozSupplierEur = round2(kozIsUsd ? kozSupplier * kozRate : kozSupplier);
  const kozUnits = Number(koz.units) || 1;
  const kozCost = round2(kozSupplierEur * KOZIJN_COST_FACTOR);
  const kozMargin = Number(koz.margin) || 0;
  const kozSale = round2(kozCost * (1 + kozMargin / 100));
  // Live USD→EUR-koers ophalen zodra de calculator opengaat (koers blijft aanpasbaar).
  useEffect(() => {
    if (!kozijnOpen) return;
    let alive = true;
    fetch("/api/fx/usd")
      .then((r) => r.json())
      .then((d) => {
        if (alive && d?.rate) setKoz((k) => ({ ...k, rate: String(d.rate) }));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [kozijnOpen]);
  const addKozijn = () => {
    if (kozSupplier <= 0) return;
    const row: Row = {
      ...emptyRow("materiaal"),
      name: koz.name.trim() || "Kozijn op maat (import)",
      // BEWUST geen kostprijs/marge in de omschrijving — die is klant-zichtbaar op
      // de offerte. De inkoop/marge blijven intern op de regel (costEur e.d.).
      description: "",
      units: String(kozUnits),
      price: String(kozSale),
      taxRate: "21",
      costEur: String(kozCost),
      supplierPriceEur: String(kozSupplierEur),
      marginPct: String(kozMargin),
    };
    setRows((rs) => (rs.length === 1 && !rs[0].name.trim() && !rs[0].productId ? [row] : [...rs, row]));
    setKozijnOpen(false);
    setKoz((k) => ({ ...k, name: "", units: "1", supplier: "", margin: "30" }));
  };

  // --- Bezorgkosten: afstand showroom → klantadres × tarief, als regel ---
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryKm, setDeliveryKm] = useState("");
  const [calcBusy, setCalcBusy] = useState(false);
  const [calcMsg, setCalcMsg] = useState<string | null>(null);
  const deliveryFee = deliveryCostForKm(Number(deliveryKm) || 0);
  const [suggestions, setSuggestions] = useState<{ label: string; lng: number; lat: number }[]>([]);
  const [selectedCoords, setSelectedCoords] = useState<{ lng: number; lat: number } | null>(null);
  const [anchorLabel, setAnchorLabel] = useState<string | null>(null);
  const suggTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onAddressChange = (v: string) => {
    setDeliveryAddress(v);
    setCalcMsg(null);
    if (!v.trim()) {
      setSelectedCoords(null);
      setAnchorLabel(null);
    }
    if (suggTimer.current) clearTimeout(suggTimer.current);
    // Huisnummer aan het eind weglaten voor de zoekopdracht — ORS vindt straten/plaatsen
    // betrouwbaarder dan losse huisnummers.
    const q = v.replace(/[\s,]+\d+[a-z]?\s*$/i, "").trim();
    if (!onSuggest || q.length < 3) {
      setSuggestions([]);
      return;
    }
    suggTimer.current = setTimeout(async () => {
      const list = await onSuggest(q).catch(() => []);
      setSuggestions(list);
    }, 300);
  };

  // Een suggestie zet het afstand-ankerpunt (coördinaten). Je getypte adres
  // (mét huisnummer) blijft staan en komt op de offerte.
  const pickSuggestion = (s: { label: string; lng: number; lat: number }) => {
    setSelectedCoords({ lng: s.lng, lat: s.lat });
    setAnchorLabel(s.label);
    setSuggestions([]);
    setDeliveryAddress((cur) => (cur.trim() ? cur : s.label));
  };

  // Zet (of vervang) de bezorgregel op basis van een aantal km.
  const setDeliveryLine = (km: number) => {
    const fee = deliveryCostForKm(km);
    const line: Row = {
      name: km > 0 ? `Bezorgkosten (${km} km)` : "Bezorgkosten",
      description: deliveryAddress.trim() ? `Leveradres: ${deliveryAddress.trim()}` : "",
      units: "1",
      price: String(fee),
      discount: "0",
      taxRate: "21",
      category: "transport",
      productId: "",
      phase: "",
    };
    // Vervang een eventuele bestaande bezorgregel (geen dubbeltelling).
    setRows((rs) => [...rs.filter((r) => !r.name.startsWith("Bezorgkosten")), line]);
  };

  // Bereken de afstand uit het leveradres (indien ingevuld) en zet meteen de regel.
  const calcAndAdd = async () => {
    let km = Number(deliveryKm) || 0;
    const useCoords = selectedCoords && onDistanceCoords;
    const useText = !useCoords && onDistance && deliveryAddress.trim();
    if (useCoords || useText) {
      setCalcBusy(true);
      setCalcMsg(null);
      const got = useCoords
        ? await onDistanceCoords!(selectedCoords!.lng, selectedCoords!.lat).catch(() => null)
        : await onDistance!(deliveryAddress).catch(() => null);
      setCalcBusy(false);
      if (got != null) {
        km = got;
        setDeliveryKm(String(got));
      } else if (km <= 0) {
        setCalcMsg("Afstand niet gevonden — kies een adres uit de lijst of vul de km handmatig in.");
        return;
      }
    }
    if (km <= 0) {
      setCalcMsg("Vul een leveradres of de afstand (km) in.");
      return;
    }
    setCalcMsg(null);
    setDeliveryLine(km);
  };

  const setCategory = (i: number, category: string) => {
    patchRow(i, { category, taxRate: String(vatForCategory(category)) });
  };

  // Margin info for a row that's linked to a product with a known cost.
  // "marge" = winst als % van de verkoopprijs (zoals in de productcatalogus).
  const marginFor = (r: Row) => {
    const cost = costOfRow(r);
    if (cost == null || cost <= 0) return null;
    const unit = lineUnitPrice({ price: Number(r.price) || 0, discount: Number(r.discount) || 0 });
    const listPrice = Number(r.price) || 0;
    const pct = unit > 0 ? ((unit - cost) / unit) * 100 : -100;
    const breakEvenDiscount = listPrice > 0 ? Math.max(0, (1 - cost / listPrice) * 100) : 0;
    return { cost, pct, breakEvenDiscount };
  };

  const anyLoss = rows.some((r) => {
    const m = marginFor(r);
    return m != null && m.pct < 0;
  });

  // Totale (interne) marge over de regels met een bekende kostprijs.
  let marginRevenue = 0;
  let marginCost = 0;
  let costedCount = 0;
  let productLineCount = 0;
  for (const r of rows) {
    const isProductLine = !!r.productId || productCostOf(r) != null;
    if (!isProductLine) continue;
    productLineCount++;
    const cost = costOfRow(r);
    if (cost == null || cost <= 0) continue;
    marginRevenue += lineNet(rowToItem(r));
    marginCost += cost * (Number(r.units) || 0);
    costedCount++;
  }
  const totalMargin = marginRevenue - marginCost;
  const totalMarginPct = marginRevenue > 0 ? (totalMargin / marginRevenue) * 100 : null;

  return (
    <div className="space-y-3">
      <input
        type="hidden"
        name={name}
        value={JSON.stringify(
          rows.map((r) => ({
            name: r.name.trim(),
            description: r.description.trim(),
            units: Number(r.units),
            price: round2(Number(r.price) || 0),
            discount: Number(r.discount) || 0,
            taxRate: Number(r.taxRate),
            category: r.category,
            productId: r.productId,
            phase: r.phase.trim() || undefined,
            // Stille-datavelden meesturen — anders wist elke UI-save de
            // kostprijzen (marge!) en de voorschot-verrekening uit de regels.
            costEur: r.costEur != null && r.costEur !== "" ? Number(r.costEur) : undefined,
            pricingBasis: r.pricingBasis,
            supplierPriceEur:
              r.supplierPriceEur != null && r.supplierPriceEur !== "" ? Number(r.supplierPriceEur) : undefined,
            marginPct: r.marginPct != null && r.marginPct !== "" ? Number(r.marginPct) : undefined,
            advanceRef: r.advanceRef || undefined,
            flex: r.flex,
          })),
        )}
      />
      <datalist id="doc-phase-suggestions">
        {Array.from(new Set(rows.map((r) => r.phase.trim()).filter(Boolean))).map((p) => (
          <option key={p} value={p} />
        ))}
      </datalist>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-center gap-3">
          <h3 className="text-sm font-semibold">{uiT("Regels")}</h3>
          <div className="flex items-center overflow-hidden rounded-md border border-border text-xs">
            <button
              type="button"
              onClick={() => setAudience("particulier")}
              className={cn(
                "px-3 py-1.5",
                audience === "particulier" ? "bg-accent/15 font-medium text-accent" : "hover:bg-background-soft",
              )}
              title={uiT("Showroom-prijzen voor particulieren")}
            >
              {uiT("👤 Particulier")} </button>
            <button
              type="button"
              onClick={() => setAudience("aannemer")}
              className={cn(
                "border-l border-border px-3 py-1.5",
                audience === "aannemer" ? "bg-accent/15 font-medium text-accent" : "hover:bg-background-soft",
              )}
              title={uiT("Aannemers-/architectenprijs (~20% lager)")}
            >
              {uiT("🔨 Aannemer")} </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {products.length > 0 && (
            <Button type="button" size="sm" onClick={openPicker}>
              <Plus className="size-4" /> {uiT("Product uit catalogus")} </Button>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={() => setKozijnOpen(true)}>
            <Plus className="size-4" /> {uiT("Kozijn (import)")} </Button>
          <Button type="button" variant="secondary" size="sm" onClick={addRow}>
            <Plus className="size-4" /> {uiT("Lege regel")} </Button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[1020px] text-sm">
          <thead className="text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-1 py-1.5">{uiT("Omschrijving")}</th>
              <th className="w-36 px-1 py-1.5">{uiT("Categorie")}</th>
              <th className="w-16 px-1 py-1.5 text-right">{uiT("Aantal")}</th>
              <th className="w-24 px-1 py-1.5 text-right">{uiT("Prijs (ex.)")}</th>
              <th className="w-20 px-1 py-1.5 text-right">{uiT("Korting%")}</th>
              <th className="w-20 px-1 py-1.5 text-right">{uiT("BTW%")}</th>
              <th className="w-28 px-1 py-1.5 text-right">{uiT("Netto (ex.)")}</th>
              <th className="w-28 px-1 py-1.5 text-right">{uiT("Incl. btw")}</th>
              <th className="w-8 px-1 py-1.5" />
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((r, i) => {
              const m = marginFor(r);
              const loss = m != null && m.pct < 0;
              const low = m != null && m.pct >= 0 && m.pct < LOW_MARGIN_PCT;
              const hasDiscount = (Number(r.discount) || 0) > 0;
              return (
                <tr key={i} className="align-top">
                  <td className="px-1 py-2">
                    <Input
                      value={r.name}
                      // De naam aanpassen ("+ 10% snijverlies") houdt de productkoppeling:
                      // anders boekt de factuur geen voorraad af (FAC-2026-0044).
                      onChange={(e) => patchRow(i, { name: e.target.value })}
                      placeholder={uiT("Artikel of werkzaamheid")}
                      className="mb-1"
                    />
                    <Input
                      value={r.description}
                      onChange={(e) => patchRow(i, { description: e.target.value })}
                      placeholder={uiT("Extra omschrijving (optioneel)")}
                      className="text-xs"
                    />
                    <Input
                      value={r.phase}
                      onChange={(e) => patchRow(i, { phase: e.target.value })}
                      placeholder={uiT("Fase (optioneel, bv. 1 — Sloop)")}
                      className="mt-1 text-xs"
                      list="doc-phase-suggestions"
                    />
                    {r.productId && (
                      <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                        {uiT("Gekoppeld aan {product}", { product: products.find((p) => p.id === r.productId)?.sku ?? products.find((p) => p.id === r.productId)?.name ?? uiT("product") })}
                        <button type="button" className="text-accent hover:underline" onClick={() => patchRow(i, { productId: "" })}>{uiT("ontkoppelen")}</button>
                      </p>
                    )}
                    {m == null && r.productId && <p className="mt-1 text-xs text-warning">{uiT("Kostprijs ontbreekt — marge onbekend.")}</p>}
                    {r.productId && !(Number(r.price) > 0) && <p className="mt-1 text-xs text-danger">{uiT("Verkoopprijs ontbreekt — controleer vóór verzending.")}</p>}
                    {m != null && (
                      <p
                        className={cn(
                          "mt-1 flex items-center gap-1 text-xs",
                          loss ? "font-medium text-danger" : low ? "text-warning" : "text-muted",
                        )}
                      >
                        {(loss || low) && <AlertTriangle className="size-3 shrink-0" />}
                        {uiT("Kostprijs")} {formatEUR(m.cost)} {uiT("· marge")} {m.pct.toFixed(0)}%
                        {loss && uiT(" — verlies!")}
                        {(loss || low) &&
                          uiT(" · max. korting zonder verlies: {v0}%", { v0: m.breakEvenDiscount.toFixed(0) })}
                      </p>
                    )}
                  </td>
                  <td className="px-1 py-2">
                    <Select value={r.category} onChange={(e) => setCategory(i, e.target.value)}>
                      {LINE_CATEGORIES.map((c) => (
                        <option key={c.value} value={c.value}>
                          {uiT(c.label)} ({c.vat}%)
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td className="px-1 py-2">
                    <div className="flex items-center gap-1">
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={r.units}
                        onChange={(e) => patchRow(i, { units: e.target.value })}
                        className="text-right"
                      />
                      {r.unit ? <span className="shrink-0 text-xs text-muted">{r.unit}</span> : null}
                    </div>
                  </td>
                  <td className="px-1 py-2">
                    <Input
                      type="number"
                      step="any"
                      title={uiT("Negatief bedrag mag — bijv. een aanbetaling/korting (reeds betaald −€1.000)")}
                      value={r.price}
                      onChange={(e) => patchRow(i, { price: e.target.value })}
                      onBlur={(e) =>
                        patchRow(i, {
                          price:
                            e.target.value === ""
                              ? ""
                              : String(round2(Number(e.target.value) || 0)),
                        })
                      }
                      className="text-right"
                    />
                  </td>
                  <td className="px-1 py-2">
                    <Input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      value={r.discount}
                      onChange={(e) => patchRow(i, { discount: e.target.value })}
                      className={cn("text-right", (loss || low) && "border-warning")}
                    />
                    {hasDiscount && (
                      <span className="mt-0.5 block text-right text-xs tabular-nums text-muted">
                        −{formatEUR(lineDiscountAmount(rowToItem(r)))}
                      </span>
                    )}
                  </td>
                  <td className="px-1 py-2">
                    <Input
                      type="number"
                      step="1"
                      min="0"
                      max="100"
                      value={r.taxRate}
                      onChange={(e) => patchRow(i, { taxRate: e.target.value })}
                      className="text-right"
                    />
                  </td>
                  <td className="px-1 py-2 text-right tabular-nums">
                    {formatEUR(lineNet(rowToItem(r)))}
                    {hasDiscount && (
                      <span className="block text-xs text-muted line-through" title={uiT("Zonder korting")}>
                        {formatEUR(lineGross(rowToItem(r)))}
                      </span>
                    )}
                  </td>
                  <td className="px-1 py-2 text-right tabular-nums font-medium">
                    {formatEUR(lineTotalIncl(rowToItem(r)))}
                  </td>
                  <td className="px-1 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => removeRow(i)}
                      title={uiT("Regel verwijderen")}
                      className={cn(
                        "rounded p-1 text-muted transition-colors hover:bg-background hover:text-danger",
                        rows.length <= 1 && "invisible",
                      )}
                    >
                      <Trash2 className="size-4" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {anyLoss && (
        <p className="flex items-center gap-1.5 rounded-md bg-danger/10 px-3 py-2 text-sm font-medium text-danger">
          <AlertTriangle className="size-4" /> {uiT("Eén of meer regels staan onder de kostprijs — controleer de korting.")} </p>
      )}

      {onDistance && (
        <div className="space-y-2.5 rounded-md border border-border bg-background-soft px-3 py-3">
          <p className="text-xs font-medium text-muted">{uiT("🚚 Bezorgkosten")}</p>
          <div>
            <label htmlFor="leveradres" className="block text-[11px] text-muted">
              {uiT("Leveradres — typ het volledige adres mét huisnummer; kies de juiste plaats uit de lijst")} </label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Input
                  id="leveradres"
                  value={deliveryAddress}
                  onChange={(e) => onAddressChange(e.target.value)}
                  placeholder={uiT("bv. Avenida de Alicante 5, Jávea")}
                  autoComplete="off"
                />
                {suggestions.length > 0 && (
                  <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-md border border-border bg-surface text-sm shadow-lg">
                    {suggestions.map((s, i) => (
                      <li key={i}>
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => pickSuggestion(s)}
                          className="block w-full px-3 py-2 text-left hover:bg-background"
                        >
                          {s.label}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <Button type="button" size="sm" onClick={calcAndAdd} disabled={calcBusy}>
                {calcBusy ? uiT("Berekenen…") : uiT("Bereken & voeg toe")}
              </Button>
            </div>
            {anchorLabel && (
              <p className="text-[11px] text-success">
                {uiT("📍 Afstand berekend t.o.v.")} <strong>{anchorLabel}</strong>{" "}
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCoords(null);
                    setAnchorLabel(null);
                  }}
                  className="text-muted underline"
                >
                  {uiT("wissen")} </button>
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="block text-[11px] text-muted">{uiT("Afstand (km, enkele reis)")}</label>
              <Input
                type="number"
                step="0.1"
                min="0"
                value={deliveryKm}
                onChange={(e) => setDeliveryKm(e.target.value)}
                className="w-28 text-right"
              />
            </div>
            <span className="mb-1 text-sm text-muted">
              {uiT("Bezorgkosten:")} <strong className="text-foreground">{formatEUR(deliveryFee)}</strong>
              <span className="block text-[11px]">
                {uiT("€2,50/km tot 25 km, daarna €1,80 · enkele reis · min. €50")} </span>
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setDeliveryLine(Number(deliveryKm) || 0)}
              className="mb-0.5"
            >
              {uiT("Bijwerken")} </Button>
          </div>
          {calcMsg && <p className="text-xs text-warning">{calcMsg}</p>}
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-4 border-t pt-3">
        <div className="space-y-1.5" data-order-discount>
          <p className="text-xs font-medium text-muted">{uiT("Korting op de hele order")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="number"
              step="any"
              min="0"
              value={orderDiscount}
              onChange={(e) => setOrderDiscount(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyOrderDiscount();
                }
              }}
              placeholder={orderDiscountMode === "pct" ? "10" : "500"}
              className="w-28 text-right"
            />
            <Select value={orderDiscountMode} onChange={(e) => setOrderDiscountMode(e.target.value as "pct" | "eur")} className="w-20">
              <option value="pct">%</option>
              <option value="eur">€</option>
            </Select>
            <Button type="button" variant="secondary" size="sm" onClick={applyOrderDiscount}>
              {uiT("Toepassen op alle regels")}
            </Button>
          </div>
          <p className="text-[11px] text-muted">
            {orderDiscountMode === "eur"
              ? uiT("Bedrag ex. btw, verdeeld naar rato over alle regels. Verrekenregels blijven buiten de korting.")
              : uiT("Overschrijft de korting op elke regel. Daarna kun je per regel nog aanpassen.")}
          </p>
        </div>
      <div className="ml-auto w-full max-w-xs space-y-1 text-sm">
        {totals.discount > 0.005 && (
          <>
            <div className="flex justify-between">
              <span className="text-muted">{uiT("Totaal zonder korting")}</span>
              <span className="tabular-nums">{formatEUR(totals.gross)}</span>
            </div>
            <div className="flex justify-between text-success">
              <span>{uiT("Korting")}{totals.gross > 0 ? ` (${((totals.discount / totals.gross) * 100).toFixed(1).replace(".", ",")}%)` : ""}</span>
              <span className="tabular-nums">−{formatEUR(totals.discount)}</span>
            </div>
          </>
        )}
        <div className="flex justify-between">
          <span className="text-muted">{uiT("Subtotaal (ex. btw)")}</span>
          <span className="tabular-nums">{formatEUR(totals.subtotal)}</span>
        </div>
        {totals.taxByRate.length > 1 ? (
          totals.taxByRate.map((t) => (
            <div key={t.rate} className="flex justify-between">
              <span className="text-muted">{uiT("BTW {v0}% over {v1}", { v0: t.rate, v1: formatEUR(t.base) })}</span>
              <span className="tabular-nums">{formatEUR(t.tax)}</span>
            </div>
          ))
        ) : (
          <div className="flex justify-between">
            <span className="text-muted">{uiT("BTW")}{totals.taxByRate[0] ? ` ${totals.taxByRate[0].rate}%` : ""}</span>
            <span className="tabular-nums">{formatEUR(totals.tax)}</span>
          </div>
        )}
        <div className="flex justify-between border-t pt-1 font-semibold">
          <span>{uiT("Totaal incl. btw")}</span>
          <span className="tabular-nums">{formatEUR(totals.total)}</span>
        </div>
        {costedCount > 0 && (
          <div
            className={cn(
              "mt-1 flex justify-between border-t pt-1 text-xs",
              totalMargin < 0
                ? "text-danger"
                : totalMarginPct != null && totalMarginPct < LOW_MARGIN_PCT
                  ? "text-warning"
                  : "text-muted",
            )}
            title={uiT("Interne brutomarge — niet zichtbaar voor de klant")}
          >
            <span>{uiT("Marge (intern)")}{costedCount < productLineCount ? uiT(" · {v0}/{v1} regels", { v0: costedCount, v1: productLineCount }) : ""}</span>
            <span className="tabular-nums font-medium">
              {formatEUR(totalMargin)}
              {totalMarginPct != null ? ` · ${totalMarginPct.toFixed(0)}%` : ""}
            </span>
          </div>
        )}
      </div>
      </div>

      {kozijnOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setKozijnOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-lg border border-border bg-background shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b px-5 py-3">
              <h3 className="font-semibold">{uiT("Kozijn op maat — importberekening")}</h3>
              <button type="button" onClick={() => setKozijnOpen(false)} className="text-muted hover:text-foreground">
                <X className="size-4" />
              </button>
            </div>
            <div className="space-y-3 px-5 py-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted">{uiT("Omschrijving")}</label>
                <Input
                  value={koz.name}
                  onChange={(e) => setKoz((k) => ({ ...k, name: e.target.value }))}
                  placeholder={uiT("Bv. Kozijn schuifpui 3000×2100")}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted">{uiT("Aantal")}</label>
                  <Input
                    type="number"
                    min="1"
                    value={koz.units}
                    onChange={(e) => setKoz((k) => ({ ...k, units: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-muted">{uiT("Leveranciersprijs (p/st, ex. btw)")}</label>
                  <div className="flex gap-1.5">
                    <Select
                      value={koz.currency}
                      onChange={(e) => setKoz((k) => ({ ...k, currency: e.target.value }))}
                      className="w-20"
                    >
                      <option value="USD">USD $</option>
                      <option value="EUR">EUR €</option>
                    </Select>
                    <Input
                      type="number"
                      inputMode="decimal"
                      value={koz.supplier}
                      onChange={(e) => setKoz((k) => ({ ...k, supplier: e.target.value }))}
                      placeholder="0,00"
                      className="flex-1 text-right"
                    />
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {kozIsUsd && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-muted">{uiT("Koers USD → EUR")}</label>
                    <Input
                      type="number"
                      inputMode="decimal"
                      step="0.0001"
                      value={koz.rate}
                      onChange={(e) => setKoz((k) => ({ ...k, rate: e.target.value }))}
                      className="text-right"
                    />
                  </div>
                )}
                <div className={kozIsUsd ? "" : "col-span-2"}>
                  <label className="mb-1 block text-xs font-medium text-muted">{uiT("Marge (% op kostprijs)")}</label>
                  <Input
                    type="number"
                    inputMode="decimal"
                    value={koz.margin}
                    onChange={(e) => setKoz((k) => ({ ...k, margin: e.target.value }))}
                    className="text-right"
                  />
                </div>
              </div>

              <div className="rounded-md border border-border bg-background-soft px-4 py-3 text-sm">
                <div className="flex justify-between text-muted">
                  <span>{uiT("Leveranciersprijs")}{kozIsUsd ? uiT(" (USD)") : ""}</span>
                  <span className="tabular-nums">
                    {kozIsUsd ? `$ ${kozSupplier.toLocaleString(uiDateLocale, { minimumFractionDigits: 2 })}` : formatEUR(kozSupplier)}
                  </span>
                </div>
                {kozIsUsd && (
                  <div className="flex justify-between text-muted">
                    <span>{uiT("× koers")} {kozRate.toLocaleString(uiDateLocale, { maximumFractionDigits: 4 })} {uiT("→ EUR")}</span>
                    <span className="tabular-nums">{formatEUR(kozSupplierEur)}</span>
                  </div>
                )}
                <div className="flex justify-between text-muted">
                  <span>+ {KOZIJN_HANDLING_PCT}{uiT("% handling")}</span>
                  <span className="tabular-nums">{formatEUR(round2(kozSupplierEur * (KOZIJN_HANDLING_PCT / 100)))}</span>
                </div>
                <div className="flex justify-between text-muted">
                  <span>+ {KOZIJN_IMPORT_PCT}{uiT("% invoer")}</span>
                  <span className="tabular-nums">{formatEUR(round2(kozSupplierEur * (KOZIJN_IMPORT_PCT / 100)))}</span>
                </div>
                <div className="mt-1 flex justify-between border-t border-border pt-1 font-medium">
                  <span>{uiT("Kostprijs (×")}{KOZIJN_COST_FACTOR.toLocaleString(uiDateLocale)})</span>
                  <span className="tabular-nums">{formatEUR(kozCost)}</span>
                </div>
                <div className="flex justify-between text-muted">
                  <span>{uiT("+ marge")} {kozMargin}%</span>
                  <span className="tabular-nums">{formatEUR(round2(kozSale - kozCost))}</span>
                </div>
                <div className="mt-1 flex justify-between border-t border-border pt-1 text-base font-semibold text-accent">
                  <span>{uiT("Verkoopprijs p/st")}</span>
                  <span className="tabular-nums">{formatEUR(kozSale)}</span>
                </div>
                {kozUnits > 1 && (
                  <div className="flex justify-between text-xs text-muted">
                    <span>{uiT("×")} {kozUnits} {uiT("stuks")}</span>
                    <span className="tabular-nums">{formatEUR(round2(kozSale * kozUnits))}</span>
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 border-t px-5 py-3">
              <Button type="button" variant="secondary" size="sm" onClick={() => setKozijnOpen(false)}>
                {uiT("Annuleren")} </Button>
              <Button type="button" size="sm" onClick={addKozijn} disabled={kozSupplier <= 0}>
                <Plus className="size-4" /> {uiT("Toevoegen")} </Button>
            </div>
          </div>
        </div>
      )}

      {pickerOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[8vh]"
          onClick={() => setPickerOpen(false)}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-surface shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b px-5 py-3">
              <h3 className="text-sm font-semibold">
                {uiT("Product uit catalogus —")}{" "}
                <span className="text-muted">
                  {audience === "aannemer" ? uiT("aannemersprijs") : uiT("showroomprijs")}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setPickerOpen(false)}
                className="rounded p-1 text-muted hover:text-foreground"
                title={uiT("Sluiten")}
              >
                <X className="size-5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3">
              <Input
                autoFocus
                value={pickerQuery}
                onChange={(e) => setPickerQuery(e.target.value)}
                placeholder={uiT("Zoek op naam of SKU…")}
                className="min-w-48 flex-1"
              />
              <Select value={pickerCol} onChange={(e) => setPickerCol(e.target.value)} className="w-56">
                {productCollections.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
                <option value="all">{uiT("Alle producten (")}{products.length})</option>
              </Select>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {pickerProducts.length === 0 ? (
                <p className="px-5 py-10 text-center text-sm text-muted">{uiT("Geen producten gevonden.")}</p>
              ) : (
                <ul>
                  {pickerGroups.map((g) => (
                    <li key={g.cat}>
                      <p className="sticky top-0 z-10 bg-background px-5 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
                        {g.cat}
                      </p>
                      <ul className="divide-y">
                        {g.items.map((p) => {
                          const price = priceFor(p);
                          const added = addedIds.has(p.id);
                          // Producten met maten/uitvoeringen: kies er verplicht één
                          // (voorkomt regels zonder maat en zonder prijs).
                          const maten = matenVoor(p);
                          const hasSizes = maten.totaal > 0;
                          // Korte lijsten staan gewoon open; een merkassortiment met
                          // tientallen uitvoeringen pas na een klik of een zoekterm.
                          const toonMaten =
                            hasSizes && (maten.totaal <= 6 || maten.gefilterd || openMaten.has(p.id));
                          // Met uitvoeringen: de laagste uitvoeringsprijs tonen, niet de basisprijs —
                          // die hoort vaak bij de grootste maat (Milan Travertine: € 231 = 2900×1200,
                          // terwijl 1200×600 € 43,76 is; Nick 25-11-2026).
                          const vanaf = hasSizes ? vanafPrijs(p) : price ? null : vanafPrijs(p);
                          return (
                            <li key={p.id}>
                              <button
                                type="button"
                                disabled={!hasSizes && !(Number(price) > 0)}
                                onClick={() => {
                                  if (hasSizes) {
                                    toggleMaten(p.id);
                                    return;
                                  }
                                  addFromProduct(p.id);
                                  setAddedIds((prev) => new Set(prev).add(p.id));
                                }}
                                className="flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left hover:bg-background"
                              >
                                <span className="min-w-0">
                                  <span className="font-medium">{p.name}</span>
                                  {p.sku && <span className="ml-2 text-xs text-muted">{p.sku}</span>}
                                </span>
                                <span className="flex shrink-0 items-center gap-3">
                                  <span className="tabular-nums">
                                    {vanaf != null ? (
                                      <span className="text-muted">{uiT("vanaf")} {formatEUR(vanaf)}</span>
                                    ) : price ? (
                                      formatEUR(price)
                                    ) : (
                                      "—"
                                    )}
                                  </span>
                                  <span
                                    className={cn(
                                      "rounded px-2 py-0.5 text-xs font-medium",
                                      hasSizes
                                        ? "bg-background text-muted"
                                        : added
                                          ? "bg-success/15 text-success"
                                          : "bg-accent/10 text-accent",
                                    )}
                                  >
                                    {hasSizes
                                      ? toonMaten
                                        ? uiT("{v0} uitvoeringen ↑", { v0: maten.totaal })
                                        : uiT("{v0} uitvoeringen ↓", { v0: maten.totaal })
                                      : added
                                        ? uiT("✓ toegevoegd")
                                        : !(Number(price) > 0) ? uiT("Prijs op aanvraag") : uiT("+ toevoegen")}
                                  </span>
                                </span>
                              </button>
                              {toonMaten && (
                                <ul className="max-h-72 overflow-y-auto border-t bg-background/40 pl-8">
                                  {maten.gefilterd && (
                                    <li className="px-5 py-1 text-xs text-muted">
                                      {maten.zichtbaar.length} {uiT("van")} {maten.totaal} {uiT("uitvoeringen passen bij \"")}{pickerQuery.trim()}&quot;
                                    </li>
                                  )}
                                  {maten.zichtbaar.map((s) =>
                                    s.label ? (
                                      <li key={s.sku || s.label}>
                                        <button
                                          type="button"
                                          disabled={!(Number(s.priceEur) > 0)}
                                          onClick={() => {
                                            addFromProduct(p.id, s);
                                            setAddedIds((prev) => new Set(prev).add(p.id));
                                          }}
                                          className="flex w-full items-center justify-between gap-3 px-5 py-1.5 text-left text-sm hover:bg-background"
                                        >
                                          <span className="flex items-center gap-2">
                                            <span className="tabular-nums">{s.label.replace(/\*/g, "×")}</span>
                                            {s.sku ? (
                                              <span className="font-mono text-xs text-muted">{s.sku}</span>
                                            ) : null}
                                            {(() => {
                                              const inStock = s.inStock || (s.stockQty ?? 0) > 0;
                                              const qty = s.stockQty;
                                              return (
                                                <span
                                                  className={cn(
                                                    "inline-flex items-center gap-1 text-xs",
                                                    inStock ? "text-success" : "text-muted/70",
                                                  )}
                                                >
                                                  <span>{inStock ? "●" : "○"}</span>
                                                  {inStock
                                                    ? qty != null
                                                      ? uiT("{v0} op voorraad", { v0: qty.toLocaleString(uiDateLocale) })
                                                      : uiT("op voorraad")
                                                    : uiT("niet op voorraad")}
                                                </span>
                                              );
                                            })()}
                                          </span>
                                          <span className="flex shrink-0 items-center gap-3 text-xs">
                                            <span className="tabular-nums">
                                              {Number(s.priceEur) > 0 ? formatEUR(s.priceEur!) : uiT("Prijs op aanvraag")}
                                            </span>
                                            <span className="rounded bg-accent/10 px-2 py-0.5 font-medium text-accent">
                                              {Number(s.priceEur) > 0 ? uiT("+ toevoegen") : uiT("Prijs ontbreekt")} </span>
                                          </span>
                                        </button>
                                      </li>
                                    ) : null,
                                  )}
                                </ul>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex items-center justify-between border-t px-5 py-3">
              <span className="text-xs text-muted">
                {addedIds.size > 0
                  ? uiT(addedIds.size === 1 ? "{n} product toegevoegd" : "{n} producten toegevoegd", { n: addedIds.size })
                  : uiT("Klik op een product om toe te voegen")}
              </span>
              <Button type="button" onClick={() => setPickerOpen(false)}>
                {uiT("Klaar")} </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
