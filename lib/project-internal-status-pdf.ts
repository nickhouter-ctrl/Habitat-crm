import "server-only";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { projects } from "@/lib/db/schema";
import { pdfDateStamp } from "@/lib/pdf-shared";
import { loadProjectFunding } from "@/lib/project-funding";
import { deriveInternalStatus } from "@/lib/project-internal-status";
import { renderReportPdf } from "@/lib/report-pdf";
import { formatEUR } from "@/lib/utils";

/** Interne PDF "Stand intern": echte kosten naast doorberekend. Nooit naar de klant. */
export async function renderInternalStatusPdf(projectId: string): Promise<{ buffer: Buffer; filename: string } | null> {
  const project = await db.query.projects.findFirst({ where: eq(projects.id, projectId), columns: { name: true } });
  if (!project) return null;
  const [funding, [gain]] = await Promise.all([
    loadProjectFunding(projectId, true),
    // Zelfde urenselectie als het voorschot: portaaluren pas na goedkeuring.
    db.execute<{ gain: string; hours: string }>(sql`select
        coalesce(sum(hours * (hourly_cost_eur - actual_hourly_cost_eur)), 0)::text gain,
        coalesce(sum(hours) filter (where actual_hourly_cost_eur is not null), 0)::text hours
      from time_entries where project_id = ${projectId} and actual_hourly_cost_eur is not null
        and not (self_logged_at is not null and approved_at is null)`),
  ]);
  const current = funding.get(projectId);
  if (!current) return null;
  const s = deriveInternalStatus({
    cover: current.cover, margins: current.margins,
    ownProductCost: current.own.bookedCost, laborRateGain: Number(gain?.gain ?? 0),
  });
  const E = formatEUR;
  const gainHours = Number(gain?.hours ?? 0);
  const has = (n: number) => Math.abs(n) >= 0.01;
  const profit = s.prefinancedClient - s.prefinancedReal;
  const statusRows: string[][] = [
    [gainHours > 0 ? `Arbeid (${gainHours.toLocaleString("nl-NL")} uur tegen werkelijk betaald tarief)` : "Arbeid", E(s.labor.cost), E(s.labor.charged)],
    ["Bouwmaterialen en inkoop derden", E(s.materials.cost), E(s.materials.charged)],
    ["Overige diensten (onderaannemers, huur, vervoer)", E(s.other.cost), E(s.other.charged)],
    ...(has(s.permits.cost) ? [["Architect, landmeting en vergunning (tegen kostprijs)", E(s.permits.cost), E(s.permits.charged)]] : []),
    ["Totaal werk", E(s.work.cost), E(s.work.charged)],
    ["Eigen producten (sanitair, deuren, verlichting e.d.)", E(s.products.cost), E(s.products.charged)],
    ...(has(s.credit) ? [["Tegoed dat we de klant gaven", E(0), E(-s.credit)]] : []),
    ["Totaal", E(s.totalCost), E(s.totalCharged)],
    ["Ontvangen van de klant", E(s.received), E(s.received)],
    // Positief = geld over, negatief = voorgeschoten. Links echt, rechts volgens voorschotoverzicht.
    ["Over (+) of voorgeschoten (-)", E(-s.prefinancedReal), E(-s.prefinancedClient)],
  ];
  const diffRows: string[][] = [
    ["Opslag op uren, materiaal en diensten", E(s.markup)],
    ["Uurtarief: doorberekend min echt betaald", E(s.laborRateGain)],
    ...(has(s.productGain) ? [["Winst op eigen producten", E(s.productGain)]] : []),
    ...(has(s.credit) ? [["Tegoed dat we de klant gaven", E(-s.credit)]] : []),
    ...(has(s.adjustments) ? [["Overige verrekeningen", E(s.adjustments)]] : []),
    ["Winst tot nu toe", E(profit)],
  ];
  const buffer = await renderReportPdf({
    title: `${project.name}: stand intern`,
    subtitle: "Alleen voor intern gebruik · niet naar de klant · bedragen ex. btw",
    generatedAt: new Date(),
    typography: "readable",
    kpis: [
      { label: "Winst tot nu toe", value: E(profit), hint: "doorberekend min onze kosten" },
      s.prefinancedReal > 0
        ? { label: "Echt voorgeschoten", value: E(s.prefinancedReal), hint: "onze kosten min ontvangen" }
        : { label: "Netto in kas", value: E(-s.prefinancedReal), hint: "ontvangen min onze kosten" },
      s.prefinancedClient > 0
        ? { label: "Nog te ontvangen", value: E(s.prefinancedClient), hint: "volgens voorschotoverzicht" }
        : { label: "Voorschot van de klant over", value: E(-s.prefinancedClient), hint: "nog niet verdiend" },
    ],
    tables: [
      {
        title: "Echte kosten tegenover doorberekend",
        subtitle: "Bron: uren, inkoopfacturen, projectkosten en eigen producten in het CRM. Uren tegen wat de arbeider echt kreeg.",
        columns: [{ header: "Post", flex: 3.2 }, { header: "Onze kosten", flex: 1.5, align: "right" }, { header: "Doorberekend", flex: 1.5, align: "right" }],
        rows: statusRows,
        emphasizeRow: (r) => r === statusRows.length - 1,
      },
      {
        title: "Opbouw van de winst tot nu toe",
        subtitle: "Doorberekend min onze kosten. Voorschot dat de klant nog over heeft is nog niet verdiend en telt niet mee.",
        columns: [{ header: "Omschrijving", flex: 4 }, { header: "Bedrag", flex: 1.5, align: "right" }],
        rows: diffRows,
        emphasizeRow: (r) => r === diffRows.length - 1,
      },
    ],
  });
  return { buffer, filename: `stand-intern-${project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${pdfDateStamp()}.pdf` };
}
