/**
 * Leeskoppeling (MCP, stdio) voor de Habitat-agents in Claude Code en Codex.
 *
 * - Alleen lezen. Eigen queries lopen in een `read only`-transactie, zodat een
 *   schrijfopdracht door de database zelf geweigerd wordt. `verzamelWeekcontrole`
 *   bevat uitsluitend selects (zelfde cijfers als de weekcontrole/projectpagina).
 * - Draait lokaal op de Mac van Nick:
 *   `npx tsx --conditions=react-server --env-file=.env.local scripts/agent-mcp.ts`
 *   (react-server-conditie: lib-modules importeren `server-only`).
 *   Geen AI op de server, geen extra kosten.
 * - Bedragen zijn ex btw tenzij de naam iets anders zegt.
 */
import postgres from "postgres";
import { createInterface } from "node:readline";
import { verzamelWeekcontrole } from "@/lib/weekcontrole";
import { zoekDubbeleFacturen } from "@/lib/dubbele-facturen";
import { gecrediteerdeParen } from "@/lib/credit-pairs";

const url = process.env.DATABASE_URL;
if (!url) {
  process.stderr.write("[agent-mcp] DATABASE_URL ontbreekt (start met --env-file=.env.local)\n");
  process.exit(1);
}
const pg = postgres(url, { max: 2, idle_timeout: 20, prepare: false, ssl: "require" });

/** Elke eigen query in een read-only transactie. */
async function lees<T extends Record<string, unknown>>(
  q: (sql: postgres.TransactionSql) => Promise<readonly T[]>,
): Promise<T[]> {
  return (await pg.begin("read only", (sql) => q(sql))) as unknown as T[];
}

const r2 = (n: unknown) => Math.round(Number(n ?? 0) * 100) / 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function zoekProject(project: string) {
  const rijen = await lees<{ id: string; naam: string; status: string }>((sql) =>
    UUID.test(project)
      ? sql`select id, name naam, status from projects where id = ${project}`
      : sql`select id, name naam, status from projects where name ilike ${"%" + project + "%"} order by status = 'active' desc, name limit 5`,
  );
  if (rijen.length === 0) throw new Error(`Geen project gevonden voor "${project}"`);
  if (rijen.length > 1 && !rijen.some((r) => r.naam.toLowerCase() === project.toLowerCase()))
    throw new Error(`Meerdere projecten: ${rijen.map((r) => `${r.naam} (${r.id})`).join(", ")} — geef het id`);
  return rijen.find((r) => r.naam.toLowerCase() === project.toLowerCase()) ?? rijen[0];
}

type Tool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties: false };
  run: (args: Record<string, unknown>) => Promise<unknown>;
};

const projectArg = { project: { type: "string", description: "Projectnaam (deel mag) of project-id" } };

const tools: Tool[] = [
  {
    name: "weekcontrole",
    description:
      "Signalen (keurwachtrij, onbetaalde facturen, urenboekingen die afwijken, niet-verdeelde facturen, dubbele kosten, meerwerk zonder akkoord, kostenplafond) plus cijfers per actief project. Zelfde rekenwijze als het CRM.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async () => verzamelWeekcontrole(),
  },
  {
    name: "projecten_zoeken",
    description: "Zoek projecten op naam. Geeft id, naam, status, aanneemsom en klant.",
    inputSchema: { type: "object", properties: { zoek: { type: "string" } }, required: ["zoek"], additionalProperties: false },
    run: async ({ zoek }) =>
      lees((sql) => sql`
        select p.id, p.name naam, p.status, p.contract_price_eur::float8 aanneemsom, p.contract_is_budget begroting, c.name klant
        from projects p left join contacts c on c.id = p.contact_id
        where p.name ilike ${"%" + String(zoek) + "%"} order by p.status = 'active' desc, p.name limit 20`),
  },
  {
    name: "project_kosten",
    description:
      "Alle kosten van één project: inkoopfacturen (met wat er op dít project geboekt staat), losse kostenregels, uren per persoon/factuur en totalen (arbeid, inkoop, losse kosten) zoals de weekcontrole ze telt.",
    inputSchema: { type: "object", properties: projectArg, required: ["project"], additionalProperties: false },
    run: async ({ project }) => {
      const p = await zoekProject(String(project));
      const [inkoop, losse, uren, tot] = await Promise.all([
        lees((sql) => sql`
          select po.id, po.reference factuur, po.supplier leverancier, po.order_date::text datum, po.status,
                 po.count_as_labor telt_als_uren, po.payment_method betaalwijze,
                 po.subtotal::float8 subtotaal_ex, po.total::float8 totaal_incl, (po.project_id = ${p.id}) hele_factuur_op_project,
                 coalesce((select sum(t.hours*t.hourly_cost_eur) from time_entries t where t.purchase_order_id=po.id and t.project_id=${p.id}),0)::float8 uren_hier,
                 coalesce((select sum(c.amount_eur) from project_costs c where c.purchase_order_id=po.id and c.project_id=${p.id}),0)::float8 kosten_hier
          from purchase_orders po
          where po.project_id = ${p.id}
             or exists (select 1 from time_entries t where t.purchase_order_id=po.id and t.project_id=${p.id})
             or exists (select 1 from project_costs c where c.purchase_order_id=po.id and c.project_id=${p.id})
          order by po.order_date nulls last`),
        lees((sql) => sql`
          select id, date::text datum, category categorie, description omschrijving, supplier leverancier,
                 amount_eur::float8 bedrag, payment_method betaalwijze, note notitie
          from project_costs where project_id = ${p.id} and purchase_order_id is null order by date`),
        lees((sql) => sql`
          select coalesce(t.worker_name, w.name, '?') persoon, po.reference factuur, t.payment_method betaalwijze,
                 sum(t.hours)::float8 uren, sum(t.hours*t.hourly_cost_eur)::float8 bedrag,
                 min(t.date)::text van, max(t.date)::text tot
          from time_entries t left join workers w on w.id=t.worker_id left join purchase_orders po on po.id=t.purchase_order_id
          where t.project_id = ${p.id} and not (t.self_logged_at is not null and t.approved_at is null)
          group by 1,2,3 order by 1,2`),
        lees((sql) => sql`
          select
            (select coalesce(sum(t.hours*t.hourly_cost_eur),0) from time_entries t
              where t.project_id=${p.id} and not (t.self_logged_at is not null and t.approved_at is null))::float8 arbeid,
            (select coalesce(sum(coalesce(nullif(po.subtotal,0), case when coalesce(po.tax,0)<>0 then po.total-po.tax else po.total end,0)),0)
              from purchase_orders po where po.project_id=${p.id} and not po.count_as_labor)::float8 inkoop,
            (select coalesce(sum(c.amount_eur),0) from project_costs c where c.project_id=${p.id})::float8 losse`),
      ]);
      const t = tot[0] as { arbeid: number; inkoop: number; losse: number };
      return {
        project: p,
        totalen: { arbeid: r2(t.arbeid), inkoop: r2(t.inkoop), losse_kosten: r2(t.losse), samen: r2(t.arbeid + t.inkoop + t.losse) },
        inkoopfacturen: inkoop,
        losse_kosten_zonder_factuur: losse,
        uren: uren,
      };
    },
  },
  {
    name: "project_verkoop",
    description: "Verkoopkant van één project: offertes, facturen, creditnota's (ex en incl btw, betaald) en ontvangen betalingen.",
    inputSchema: { type: "object", properties: projectArg, required: ["project"], additionalProperties: false },
    run: async ({ project }) => {
      const p = await zoekProject(String(project));
      const [docs, betalingen] = await Promise.all([
        lees((sql) => sql`
          select doc_number nummer, kind soort, status, issue_date::text datum, due_date::text vervaldatum,
                 subtotal_eur::float8 ex_btw, total_eur::float8 incl_btw, paid_eur::float8 betaald, title titel
          from documents where project_id=${p.id} and status <> 'void' order by issue_date nulls last`),
        lees((sql) => sql`
          select pp.date::text datum, pp.amount_eur::float8 bedrag, pp.method methode, pp.vat_rate::float8 btw_pct, d.doc_number factuur
          from project_payments pp left join documents d on d.id=pp.document_id where pp.project_id=${p.id} order by pp.date`),
      ]);
      return { project: p, documenten: docs, betalingen };
    },
  },
  {
    name: "inkoop_wachtrij",
    description: "Inkoopfacturen die op goedkeuring wachten, met het voorstel (leverancier, nummer, bedragen, voorgesteld project, soort) en bevindingen.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async () =>
      lees((sql) => sql`
        select r.id, r.proposed_supplier leverancier, r.proposed_reference factuur, r.proposed_invoice_date::text datum,
               r.proposed_subtotal::float8 ex_btw, r.proposed_total::float8 incl_btw, p.name voorgesteld_project,
               r.suggested_kind soort, r.suggested_hours::float8 uren, r.verdict oordeel, r.findings bevindingen,
               extract(day from now()-r.created_at)::int wacht_dagen
        from purchase_invoice_reviews r left join projects p on p.id=r.suggested_project_id
        where r.status='pending' order by r.created_at`),
  },
  {
    name: "klantfacturen_open",
    description:
      "Verstuurde verkoopfacturen met een openstaand bedrag, met klant, project, vervaldatum en dagen te laat. Facturen die volledig door een creditnota zijn teruggedraaid staan er niet in (zelfde regel als het CRM).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async () => {
      const [open, paren] = await Promise.all([
        lees<{ id: string }>((sql) => sql`
          select d.id, d.doc_number nummer, c.name klant, c.email, c.preferred_language taal, p.name project,
                 d.issue_date::text datum, d.due_date::text vervaldatum, d.total_eur::float8 incl_btw, d.paid_eur::float8 betaald,
                 (coalesce(d.total_eur,0)-coalesce(d.paid_eur,0))::float8 open,
                 greatest(0, extract(day from now()-d.due_date::timestamp))::int dagen_te_laat
          from documents d left join contacts c on c.id=d.contact_id left join projects p on p.id=d.project_id
          where d.kind='invoice' and coalesce(d.is_external,false)=false and d.status in ('sent','overdue','partially_paid')
            and coalesce(d.total_eur,0)-coalesce(d.paid_eur,0) > 0.01
          order by dagen_te_laat desc, open desc`),
        lees<{ id: string; kind: string; status: string; docNumber: string | null; amount: string; items: unknown }>((sql) => sql`
          select id, kind, status, doc_number "docNumber", subtotal_eur::text amount, items
          from documents where kind in ('invoice','creditnote')`),
      ]);
      const gecrediteerd = gecrediteerdeParen(paren);
      return open.filter((d) => !gecrediteerd.has(d.id));
    },
  },
  {
    name: "dubbele_kosten",
    description: "Kostenregels die dezelfde factuur twee keer op een werf zetten (handmatige regel naast de regel uit de inkoopfactuur). Optioneel per project.",
    inputSchema: { type: "object", properties: { project: { type: "string" } }, additionalProperties: false },
    run: async ({ project }) => {
      const p = project ? await zoekProject(String(project)) : null;
      const regels = await lees<{ id: string; soort: "uren" | "kosten"; werf: string; datum: string; bedrag: number; tekst: string; gekoppeld: boolean }>((sql) => sql`
        select te.id, 'uren' soort, p.name werf, te.date::text datum, (te.hours*te.hourly_cost_eur)::float8 bedrag,
               concat_ws(' ', coalesce(te.note,''), coalesce(po.reference,'')) tekst, (te.purchase_order_id is not null) gekoppeld
          from time_entries te join projects p on p.id=te.project_id left join purchase_orders po on po.id=te.purchase_order_id
          where ${p ? sql`te.project_id = ${p.id}` : sql`true`}
        union all
        select pc.id, 'kosten', p.name, pc.date::text, pc.amount_eur::float8,
               concat_ws(' ', coalesce(pc.description,''), coalesce(po.reference,'')), (pc.purchase_order_id is not null)
          from project_costs pc join projects p on p.id=pc.project_id left join purchase_orders po on po.id=pc.purchase_order_id
          where ${p ? sql`pc.project_id = ${p.id}` : sql`true`}`);
      return zoekDubbeleFacturen(regels);
    },
  },
];

/* ── Minimale MCP-server over stdio (JSON-RPC 2.0, één bericht per regel) ── */
const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");

createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
  try {
    msg = JSON.parse(line);
  } catch {
    return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  }
  const { id, method, params } = msg;
  if (id === undefined) return; // notificaties (bv. notifications/initialized)
  try {
    if (method === "initialize") {
      return send({
        jsonrpc: "2.0", id,
        result: {
          protocolVersion: (params?.protocolVersion as string) ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "habitat-crm-lezen", version: "1.0.0" },
          instructions: "Alleen-lezen toegang tot Habitat CRM. Bedragen ex btw tenzij anders vermeld.",
        },
      });
    }
    if (method === "ping") return send({ jsonrpc: "2.0", id, result: {} });
    if (method === "tools/list") {
      return send({
        jsonrpc: "2.0", id,
        result: {
          tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })),
        },
      });
    }
    if (method === "tools/call") {
      const tool = tools.find((t) => t.name === params?.name);
      if (!tool) return send({ jsonrpc: "2.0", id, error: { code: -32602, message: `Onbekende tool ${String(params?.name)}` } });
      try {
        const out = await tool.run((params?.arguments as Record<string, unknown>) ?? {});
        return send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(out, null, 1) }] } });
      } catch (e) {
        return send({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: (e as Error).message }] } });
      }
    }
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Methode niet ondersteund: ${method}` } });
  } catch (e) {
    send({ jsonrpc: "2.0", id, error: { code: -32603, message: (e as Error).message } });
  }
});
