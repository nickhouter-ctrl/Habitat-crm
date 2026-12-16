"use client";

import { Plus, Trash2 } from "lucide-react";
import { useActionState, useMemo, useState } from "react";

import { createFlexQuote, type FlexQuoteState } from "@/app/(app)/flex-calculator/actions";
import { Combobox, type ComboOption } from "@/components/combobox";
import { useT } from "@/components/taal-provider";
import { Card, CardContent, Field, Input } from "@/components/ui";
import {
  DOELMARGE,
  MIN_M2_PER_KLEUR,
  calculate,
  sizeLabel,
  variantKey,
  type Levering,
} from "@/lib/flex-surfaces/calc";
import { FLEX_PRIJSLIJST, FLEX_PRIJSLIJST_DATUM } from "@/lib/flex-surfaces/prijslijst";
import type { FlexKosten } from "@/lib/flex-surfaces/types";

const PORTS = ["Valencia, Spain", "Marseille, France"];
const eur = (n: number | null | undefined) =>
  n == null ? "—" : new Intl.NumberFormat("nl-NL", { style: "currency", currency: "EUR" }).format(n);
const pct = (n: number | null | undefined) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);

type Row = { key: string; panels: string; price: string };

const VARIANT_OPTIONS: ComboOption[] = FLEX_PRIJSLIJST.map((v) => ({
  value: variantKey(v),
  label: `${v.ref} · ${v.model} · ${sizeLabel(v)}`,
  hint: v.valenciaPrice == null ? "on request" : `FOB ${eur(v.fobPrice)} · haven ${eur(v.valenciaPrice)}`,
}));

/** Verpakkingstekst als startpunt — alleen voor de bekende kist (3000 × 1200, 50 per kist). */
function packingSuggestion(rows: Row[]): string {
  const big = rows.filter((r) => r.key.endsWith("|3000x1200")).reduce((s, r) => s + (Number(r.panels) || 0), 0);
  if (!big) return "";
  const crates = Math.ceil(big / 50);
  const vol = big % 50 === 0;
  return `${crates} wooden crate${crates > 1 ? "s" : ""} containing up to 50 panels each. Outer crate dimensions are 3080 × 1280 × 680 mm.${
    vol ? ` Indicative packed weight is ${(1050 * crates).toLocaleString("en-GB")}–${(1150 * crates).toLocaleString("en-GB")} kg.` : ""
  }`;
}

export function FlexCalculator({ customers, canCreate, kosten }: { customers: ComboOption[]; canCreate: boolean; kosten: FlexKosten }) {
  const t = useT();
  const [delivery, setDelivery] = useState<Levering>("port");
  const [port, setPort] = useState(PORTS[0]);
  const [rows, setRows] = useState<Row[]>([{ key: "", panels: "", price: "" }]);
  const [notes, setNotes] = useState("");
  const [notesTouched, setNotesTouched] = useState(false);
  const [state, action, pending] = useActionState<FlexQuoteState, FormData>(createFlexQuote, undefined);

  const uitkomst = useMemo(
    () =>
      calculate(
        rows.map((r) => ({ key: r.key, panels: Number(r.panels) || 0, price: r.price === "" ? null : Number(r.price.replace(",", ".")) })),
        delivery,
        kosten,
      ),
    [rows, delivery, kosten],
  );
  const shownNotes = notesTouched ? notes : packingSuggestion(rows);

  const patch = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...p } : r)));

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="delivery" value={delivery} />
      <input type="hidden" name="port" value={delivery === "port" ? port : ""} />
      <input
        type="hidden"
        name="lines"
        value={JSON.stringify(rows.filter((r) => r.key).map((r) => ({ key: r.key, panels: Number(r.panels) || 0, price: r.price === "" ? null : Number(r.price.replace(",", ".")) })))}
      />
      <input type="hidden" name="notes" value={shownNotes} />

      <Card>
        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2">
          <Field label={t("Levering")}>
            <div className="flex flex-wrap gap-2">
              {(["port", "fob"] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDelivery(d)}
                  aria-pressed={delivery === d}
                  className={`rounded-md border px-3 py-1.5 text-sm ${delivery === d ? "border-accent bg-accent/10 font-medium text-accent" : "hover:bg-accent/5"}`}
                >
                  {d === "port" ? t("Tot de haven (zeevracht)") : t("FOB China")}
                </button>
              ))}
            </div>
          </Field>
          {delivery === "port" && (
            <Field label={t("Haven")} hint={t("Zelfde vaste prijs voor elke haven; alleen de tekst op de offerte verandert.")}>
              <Input list="flex-ports" value={port} onChange={(e) => setPort(e.target.value)} placeholder="Valencia, Spain" />
              <datalist id="flex-ports">
                {PORTS.map((p) => (
                  <option key={p} value={p} />
                ))}
              </datalist>
            </Field>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardContent className="space-y-3 pt-5">
          <div className="hidden grid-cols-[minmax(0,3fr)_90px_110px_32px] gap-2 text-xs font-medium text-muted sm:grid">
            <span>{t("Paneel (referentie · model · maat)")}</span>
            <span>{t("Panelen")}</span>
            <span>{t("Eigen prijs (optioneel)")}</span>
            <span />
          </div>
          {rows.map((r, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-[minmax(0,3fr)_90px_110px_32px]">
              <Combobox
                options={VARIANT_OPTIONS}
                defaultValue={r.key}
                placeholder={t("Zoek op MS-nummer, model of kleur…")}
                menuClassName="min-w-[28rem]"
                onSelect={(v) => patch(i, { key: v })}
              />
              <Input type="number" min={1} step={1} inputMode="numeric" value={r.panels} onChange={(e) => patch(i, { panels: e.target.value })} placeholder="50" aria-label={t("Panelen")} />
              <Input inputMode="decimal" value={r.price} onChange={(e) => patch(i, { price: e.target.value })} placeholder={t("lijstprijs")} aria-label={t("Eigen prijs (optioneel)")} />
              <button
                type="button"
                onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, k) => k !== i) : [{ key: "", panels: "", price: "" }]))}
                className="flex items-center justify-center rounded-md text-muted hover:bg-danger/10 hover:text-danger"
                aria-label={t("Regel verwijderen")}
              >
                <Trash2 className="size-4" />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setRows((rs) => [...rs, { key: "", panels: "", price: "" }])}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline"
          >
            <Plus className="size-4" />
            {t("Paneel toevoegen")}
          </button>
        </CardContent>
      </Card>

      {uitkomst.lines.length > 0 && (
        <Card>
          <CardContent className="space-y-3 pt-5">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="text-left text-xs text-muted">
                  <tr>
                    <th className="py-1.5 pr-2 font-medium">{t("Paneel")}</th>
                    <th className="py-1.5 pr-2 text-right font-medium">{t("Panelen")}</th>
                    <th className="py-1.5 pr-2 text-right font-medium">m²</th>
                    <th className="py-1.5 pr-2 text-right font-medium">{t("Prijs/paneel")}</th>
                    <th className="py-1.5 pr-2 text-right font-medium">{t("Totaal")}</th>
                    <th className="py-1.5 pr-2 text-right font-medium">{t("Kostprijs")}</th>
                    <th className="py-1.5 pr-2 text-right font-medium">{t("Marge")}</th>
                    <th className="py-1.5 text-right font-medium">{t("Minimumprijs")}</th>
                  </tr>
                </thead>
                <tbody>
                  {uitkomst.lines.map((l, i) => (
                    <tr key={i} className="border-t align-top">
                      <td className="py-2 pr-2">
                        <span className="font-medium">{l.variant.ref}</span> · {l.variant.model}
                        <span className="block text-xs text-muted">{sizeLabel(l.variant)} mm</span>
                        {l.underMinimum && (
                          <span className="block text-xs text-warning">
                            {t("Onder het fabrieksminimum van")} {MIN_M2_PER_KLEUR} m² {t("per kleur")}
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-2 text-right tabular-nums">{l.panels}</td>
                      <td className="py-2 pr-2 text-right tabular-nums">{l.m2.toLocaleString("nl-NL")}</td>
                      <td className="py-2 pr-2 text-right tabular-nums">
                        {l.unitPrice == null ? <span className="text-warning">on request</span> : eur(l.unitPrice)}
                        {l.unitPrice != null && l.listPrice != null && l.unitPrice !== l.listPrice && (
                          <span className="block text-xs text-muted">{t("lijst")} {eur(l.listPrice)}</span>
                        )}
                      </td>
                      <td className="py-2 pr-2 text-right tabular-nums">{eur(l.lineTotal)}</td>
                      <td className="py-2 pr-2 text-right tabular-nums text-muted">{eur(l.cost)}</td>
                      <td className={`py-2 pr-2 text-right tabular-nums ${l.belowTarget ? "font-medium text-danger" : ""}`}>{pct(l.margin)}</td>
                      <td className="py-2 text-right tabular-nums text-muted">{eur(l.minPrice)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t font-semibold">
                    <td className="py-2 pr-2">{t("Totaal ex btw")}</td>
                    <td />
                    <td className="py-2 pr-2 text-right tabular-nums">{uitkomst.m2.toLocaleString("nl-NL")}</td>
                    <td />
                    <td className="py-2 pr-2 text-right tabular-nums">{eur(uitkomst.total)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums text-muted">{eur(uitkomst.totalCost)}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{pct(uitkomst.margin)}</td>
                    <td className="py-2 text-right tabular-nums text-success">{eur(uitkomst.grossProfit)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="text-xs text-muted">
              {t("Intern — komt niet op de offerte. Kostprijs = fabrieksprijs + 15% handling")}
              {delivery === "port" ? t(" + 40% vracht en invoer") : ""}. {t("Minimumprijs = bij een doelmarge van")}{" "}
              {Math.round(DOELMARGE[delivery] * 100)}%. {t("Laatste kolom onderaan = brutowinst van de order.")}
            </p>
            {Object.keys(kosten).length === 0 && (
              <p role="status" className="rounded-md bg-warning/10 p-2.5 text-sm text-warning">
                {t("Kostprijzen zijn nog niet ingelezen: marge en minimumprijs ontbreken. De verkoopprijzen kloppen wel.")}
              </p>
            )}
            {uitkomst.lines.some((l) => l.belowTarget) && (
              <p role="alert" className="rounded-md bg-danger/10 p-2.5 text-sm text-danger">
                {t("Let op: een eigen prijs ligt onder de minimumprijs bij de doelmarge.")}
              </p>
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="grid gap-4 pt-5 sm:grid-cols-2">
          <Field label={t("Klant")}>
            <Combobox name="contactId" options={customers} placeholder={t("Zoek een contact…")} />
          </Field>
          <Field label={t("Verpakking en verzending (komt op de offerte, Engels)")} hint={t("Wordt voor 3000 × 1200 vooraf ingevuld (50 per kist). Pas gerust aan.")}>
            <textarea
              rows={3}
              value={shownNotes}
              onChange={(e) => {
                setNotesTouched(true);
                setNotes(e.target.value);
              }}
              className="w-full rounded-md border bg-surface px-3 py-2 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/20"
            />
          </Field>
          {state?.error && (
            <p role="alert" className="text-sm text-danger sm:col-span-2">
              {state.error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
            <button
              type="submit"
              disabled={!canCreate || pending || !uitkomst.lines.length}
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {pending ? t("Bezig…") : t("Maak offerte")}
            </button>
            <span className="text-xs text-muted">
              {t("Wordt een gewone offerte (concept) in de Flex-Surfaces-opmaak: daarna versturen, laten accepteren en factureren zoals altijd.")}{" "}
              {t("Prijslijst")} {FLEX_PRIJSLIJST_DATUM}.
            </span>
          </div>
        </CardContent>
      </Card>
    </form>
  );
}
