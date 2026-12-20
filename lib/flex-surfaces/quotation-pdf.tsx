/* Server-only: Flex-Surfaces-offerte (Engels) voor een bestelling direct uit
   China — FOB China of zeevracht tot een haven. Opzet volgt de voorbeeldofferte
   van 16-12-2026: donkere kop, productblok, aantallen, totaal, adviesprijs,
   verpakking, wat wel/niet inbegrepen is en het fabrieksminimum. Wordt gebruikt
   voor elke CRM-offerte met Flex-Surfaces-regels (zie renderDocumentPdf). */
import path from "node:path";

import { Document, Font, Image as PdfImage, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";

import { MIN_M2_PER_KLEUR } from "./calc";

const FONTS = path.join(process.cwd(), "public", "fonts");
const LOGO = path.join(process.cwd(), "public", "brand", "flex-surfaces-logo-sub-cream.png");

Font.register({
  family: "Sora",
  fonts: [
    { src: path.join(FONTS, "sora", "Sora-Regular.ttf"), fontWeight: 400 },
    { src: path.join(FONTS, "sora", "Sora-Medium.ttf"), fontWeight: 500 },
    { src: path.join(FONTS, "sora", "Sora-SemiBold.ttf"), fontWeight: 600 },
  ],
});
Font.register({
  family: "Cormorant",
  fonts: [{ src: path.join(FONTS, "cormorant", "CormorantGaramond-Medium.ttf"), fontWeight: 500 }],
});

const C = { ink: "#2B2622", cream: "#FBF8F3", panel: "#F1EEE8", accent: "#B4532A", muted: "#7A736C", line: "#DDD8D0" };

const s = StyleSheet.create({
  page: { backgroundColor: C.cream, fontFamily: "Sora", fontSize: 9, color: C.ink, paddingBottom: 60 },
  head: { backgroundColor: C.ink, paddingHorizontal: 40, paddingTop: 26, paddingBottom: 18 },
  logo: { width: 180, height: 49, marginBottom: 10, marginLeft: -6 },
  headRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end" },
  title: { fontFamily: "Cormorant", fontSize: 40, color: C.cream },
  headMeta: { alignItems: "flex-end", marginBottom: 8 },
  headMetaT: { color: C.cream, fontSize: 9, marginTop: 2 },
  body: { paddingHorizontal: 40, paddingTop: 16 },
  sub: { flexDirection: "row", justifyContent: "space-between", marginBottom: 10 },
  route: { color: C.accent, fontSize: 8.5, fontWeight: 600, letterSpacing: 0.3 },
  confirm: { color: C.muted, fontSize: 8 },
  parties: { flexDirection: "row", marginBottom: 10 },
  partyCol: { flex: 1 },
  partyLabel: { fontSize: 7, color: C.muted, fontWeight: 500, letterSpacing: 0.4, marginBottom: 3 },
  partyT: { fontSize: 8.5, lineHeight: 1.4 },
  product: { backgroundColor: C.panel, borderRadius: 6, padding: 11, flexDirection: "row", marginBottom: 8, alignItems: "center" },
  img: { width: 120, height: 60, objectFit: "cover", marginRight: 18 },
  pName: { fontSize: 13, fontWeight: 600, marginBottom: 4 },
  pColour: { color: C.accent, fontSize: 9.5, marginBottom: 4 },
  pSpec: { fontSize: 9, marginBottom: 3 },
  pM2: { fontSize: 8, color: C.muted },
  thRow: { flexDirection: "row", borderBottomWidth: 0.6, borderBottomColor: C.line, paddingBottom: 6, marginTop: 10 },
  th: { fontSize: 7.5, color: C.muted, fontWeight: 500, letterSpacing: 0.3 },
  tr: { flexDirection: "row", paddingVertical: 6, borderBottomWidth: 0.4, borderBottomColor: C.line },
  cQty: { flex: 1.8 },
  cUnit: { flex: 1, textAlign: "right" },
  cTot: { flex: 1, textAlign: "right" },
  td: { fontSize: 10 },
  tdSub: { fontSize: 7.5, color: C.muted, marginTop: 2 },
  sumRow: { flexDirection: "row", justifyContent: "flex-end", marginTop: 6 },
  sumL: { fontSize: 8.5, color: C.muted, width: 150, textAlign: "right", marginRight: 16 },
  sumV: { fontSize: 9.5, width: 90, textAlign: "right" },
  total: { backgroundColor: C.ink, borderRadius: 4, flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingHorizontal: 18, paddingVertical: 12, marginTop: 10 },
  totalLabel: { color: C.cream, fontSize: 8.5, fontWeight: 600, letterSpacing: 0.3 },
  totalAmt: { color: C.cream, fontFamily: "Cormorant", fontSize: 20 },
  rrp: { backgroundColor: C.panel, borderRadius: 4, padding: 10, marginTop: 10, flexDirection: "row", justifyContent: "space-between" },
  rrpT: { fontSize: 8.5, fontWeight: 600, marginBottom: 2 },
  rrpS: { fontSize: 8, color: C.muted },
  h: { fontSize: 9.5, fontWeight: 600, marginTop: 9, marginBottom: 2 },
  p: { fontSize: 8.5, lineHeight: 1.4 },
  foot: { position: "absolute", left: 40, right: 40, bottom: 26, borderTopWidth: 0.4, borderTopColor: C.line, paddingTop: 8, flexDirection: "row", justifyContent: "space-between", fontSize: 7, color: C.muted },
});

const eur = (n: number) => `€ ${n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const m2 = (n: number) => n.toLocaleString("en-GB", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
const fdate = (d: string | Date) =>
  new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Madrid" });

export type FlexQuotationLine = {
  ref: string;
  collection: string;
  colour: string | null;
  /** "3000 × 1200" */
  size: string;
  m2PerPanel: number;
  panels: number;
  /** Stukprijs na eventuele regelkorting, ex btw. */
  unitPrice: number;
  lineTotal: number;
  imageUrl?: { data: Buffer; format: "jpg" | "png" } | null;
  /** Adviesverkoopprijs per paneel ex btw (catalogusprijs, alleen gelezen). */
  rrpEx?: number | null;
  thickness?: string | null;
};

export type FlexQuotationInput = {
  docNumber: string | null;
  issueDate: string | Date | null;
  validUntil: string | Date | null;
  delivery: "fob" | "port";
  /** "Valencia, Spain" — alleen bij levering tot de haven. */
  port: string | null;
  customer: {
    company: string | null;
    name: string | null;
    addressLine: string | null;
    region: string | null;
    vat: string | null;
  };
  /** Ons bedrijf (afzender), uit lib/company. */
  seller: { name: string; lines: string[] };
  lines: FlexQuotationLine[];
  /** Overige regels die er met de hand bij zijn gezet (bv. transport). */
  otherLines: { name: string; description: string | null; units: number; unitPrice: number; lineTotal: number }[];
  subtotal: number;
  tax: number;
  total: number;
  vatReverseCharge: boolean;
  /** Verpakking & verzending — de notitie van de offerte. */
  notes: string | null;
};

function routeLabel(i: FlexQuotationInput) {
  return i.delivery === "fob" ? "FOB CHINA" : `SEA FREIGHT TO THE PORT OF ${(i.port ?? "").toUpperCase()}`;
}

function QuotationDoc({ i }: { i: FlexQuotationInput }) {
  const datum = fdate(i.issueDate ?? new Date());
  const portCity = (i.port ?? "").split(",")[0].trim();
  const m2Total = i.lines.reduce((s, l) => s + l.m2PerPanel * l.panels, 0);
  // Fabrieksminimum: welke kleuren blijven onder 200 m²?
  const perRef = new Map<string, number>();
  for (const l of i.lines) perRef.set(l.ref, (perRef.get(l.ref) ?? 0) + l.m2PerPanel * l.panels);
  const onder = [...perRef.entries()].filter(([, v]) => v < MIN_M2_PER_KLEUR - 1e-9).map(([r]) => r);
  const rrps = i.lines.filter((l) => l.rrpEx);
  const enkel = i.lines.length === 1 && i.otherLines.length === 0;
  const klant = [i.customer.company, i.customer.name].filter(Boolean);
  // Dubbele namen (bedrijf = contact) één keer.
  const klantNamen = [...new Set(klant)];

  return (
    <Document title={`Flex-Surfaces quotation ${i.docNumber ?? ""}`.trim()} author="Flex-Surfaces by Habitat-One">
      <Page size="A4" style={s.page}>
        <View style={s.head}>
          <PdfImage src={LOGO} style={s.logo} />
          <View style={s.headRow}>
            <Text style={s.title}>Quotation</Text>
            <View style={s.headMeta}>
              {i.docNumber ? <Text style={[s.headMetaT, { fontWeight: 600 }]}>{i.docNumber}</Text> : null}
              <Text style={s.headMetaT}>{datum}</Text>
            </View>
          </View>
        </View>

        <View style={s.body}>
          <View style={s.sub}>
            <Text style={s.route}>{routeLabel(i)}</Text>
            <Text style={s.confirm}>Subject to factory and freight confirmation</Text>
          </View>

          <View style={s.parties}>
            <View style={s.partyCol}>
              <Text style={s.partyLabel}>PREPARED FOR</Text>
              {klantNamen.map((n, k) => (
                <Text key={k} style={[s.partyT, k === 0 ? { fontWeight: 600 } : {}]}>{n}</Text>
              ))}
              {i.customer.addressLine ? <Text style={s.partyT}>{i.customer.addressLine}</Text> : null}
              {i.customer.region ? <Text style={s.partyT}>{i.customer.region}</Text> : null}
              {i.customer.vat ? <Text style={s.partyT}>VAT / Tax ID {i.customer.vat}</Text> : null}
            </View>
            <View style={s.partyCol}>
              <Text style={s.partyLabel}>FROM</Text>
              <Text style={[s.partyT, { fontWeight: 600 }]}>{i.seller.name}</Text>
              {i.seller.lines.map((l, k) => (
                <Text key={k} style={s.partyT}>{l}</Text>
              ))}
            </View>
            <View style={[s.partyCol, { flex: 0.7 }]}>
              <Text style={s.partyLabel}>VALID UNTIL</Text>
              <Text style={s.partyT}>{i.validUntil ? fdate(i.validUntil) : "30 days"}</Text>
            </View>
          </View>

          {i.lines.map((l, idx) => (
            <View key={idx} style={s.product} wrap={false}>
              {l.imageUrl ? <PdfImage src={l.imageUrl} style={s.img} /> : null}
              <View style={{ flex: 1 }}>
                <Text style={s.pName}>{l.collection}</Text>
                <Text style={s.pColour}>{[l.colour, l.ref].filter(Boolean).join(" · ")}</Text>
                <Text style={s.pSpec}>
                  {l.size} mm{l.thickness ? ` · ${l.thickness} thick` : ""}
                </Text>
                <Text style={s.pM2}>
                  {m2(l.m2PerPanel)} m² per panel · {m2(l.m2PerPanel * l.panels)} m² total
                </Text>
              </View>
            </View>
          ))}

          <View style={s.thRow}>
            <Text style={[s.th, s.cQty]}>{enkel ? "QUANTITY" : "PRODUCT · QUANTITY"}</Text>
            <Text style={[s.th, s.cUnit]}>UNIT PRICE EXCL. VAT</Text>
            <Text style={[s.th, s.cTot]}>LINE TOTAL EXCL. VAT</Text>
          </View>
          {i.lines.map((l, idx) => (
            <View key={idx} style={s.tr} wrap={false}>
              <View style={s.cQty}>
                <Text style={s.td}>{l.panels} panels</Text>
                {!enkel ? <Text style={s.tdSub}>{`${l.ref} · ${l.colour ?? l.collection} · ${l.size} mm`}</Text> : null}
              </View>
              <Text style={[s.td, s.cUnit]}>{eur(l.unitPrice)}</Text>
              <Text style={[s.td, s.cTot]}>{eur(l.lineTotal)}</Text>
            </View>
          ))}
          {i.otherLines.map((l, idx) => (
            <View key={`o${idx}`} style={s.tr} wrap={false}>
              <View style={s.cQty}>
                <Text style={s.td}>{l.units !== 1 ? `${l.units} × ${l.name}` : l.name}</Text>
                {l.description ? <Text style={s.tdSub}>{l.description}</Text> : null}
              </View>
              <Text style={[s.td, s.cUnit]}>{eur(l.unitPrice)}</Text>
              <Text style={[s.td, s.cTot]}>{eur(l.lineTotal)}</Text>
            </View>
          ))}

          {i.tax > 0 ? (
            <View wrap={false}>
              <View style={s.sumRow}>
                <Text style={s.sumL}>Total excluding VAT</Text>
                <Text style={s.sumV}>{eur(i.subtotal)}</Text>
              </View>
              <View style={s.sumRow}>
                <Text style={s.sumL}>VAT</Text>
                <Text style={s.sumV}>{eur(i.tax)}</Text>
              </View>
              <View style={s.total}>
                <Text style={s.totalLabel}>TOTAL INCLUDING VAT</Text>
                <Text style={s.totalAmt}>{eur(i.total)}</Text>
              </View>
            </View>
          ) : (
            <View style={s.total} wrap={false}>
              <Text style={s.totalLabel}>TOTAL EXCLUDING VAT</Text>
              <Text style={s.totalAmt}>{eur(i.subtotal)}</Text>
            </View>
          )}
          {i.vatReverseCharge ? (
            <Text style={[s.rrpS, { marginTop: 6 }]}>VAT reverse charge: VAT to be accounted for by the recipient.</Text>
          ) : null}

          {rrps.length > 0 && (
            <View style={s.rrp} wrap={false}>
              <View>
                <Text style={s.rrpT}>Recommended retail price per panel</Text>
                {rrps.map((l, k) => (
                  <Text key={k} style={s.rrpS}>
                    {rrps.length > 1 ? `${l.ref} ${l.size}: ` : ""}
                    {eur(l.rrpEx!)} excl. VAT · {eur(Math.round(l.rrpEx! * 121) / 100)} incl. 21% reference VAT
                  </Text>
                ))}
              </View>
              <Text style={s.rrpS}>Non-binding</Text>
            </View>
          )}

          {i.notes ? (
            <View wrap={false}>
              <Text style={s.h}>Packing and shipment</Text>
              <Text style={s.p}>{i.notes}</Text>
            </View>
          ) : null}

          <View wrap={false}>
            <Text style={s.h}>Included</Text>
            <Text style={s.p}>
              {i.delivery === "fob"
                ? "The quoted price includes the panels, export packing and delivery free on board (FOB) at the port of shipment in China, including export clearance."
                : `The quoted price includes the panels and consolidated sea freight to the Port of ${i.port}.`}
            </Text>
          </View>

          <View wrap={false}>
            <Text style={s.h}>Excluded and payable by the buyer</Text>
            <Text style={s.p}>
              {i.delivery === "fob"
                ? "Sea freight and insurance from the port of shipment, import customs clearance, customs duties, other import levies, import VAT, destination port and terminal charges and onward transport."
                : `Import customs clearance, customs duties, other import levies, import VAT, ${portCity} port and terminal charges (including handling and cargo release) and onward transport from the port.`}
            </Text>
          </View>

          <View wrap={false}>
            <Text style={s.h}>Order and shipment confirmation</Text>
            <Text style={s.p}>
              {`This order covers ${m2(m2Total)} m². The factory minimum is ${MIN_M2_PER_KLEUR} m² per colour`}
              {onder.length && perRef.size > 1 ? ` (below the minimum: ${onder.join(", ")})` : ""}
              {`. Factory acceptance, ${i.delivery === "fob" ? "production and shipping date" : "sea freight and transit time"} are subject to confirmation before the order is placed.`}
            </Text>
          </View>
        </View>

        <View style={s.foot} fixed>
          <Text>FLEX-SURFACES BY HABITAT-ONE{i.docNumber ? `  ·  ${i.docNumber}` : ""}</Text>
          <Text render={({ pageNumber, totalPages }) => `${datum}${totalPages > 1 ? `  ·  ${pageNumber}/${totalPages}` : ""}`} />
        </View>
      </Page>
    </Document>
  );
}

export function renderFlexQuotationPdf(i: FlexQuotationInput): Promise<Buffer> {
  return renderToBuffer(<QuotationDoc i={i} />);
}
