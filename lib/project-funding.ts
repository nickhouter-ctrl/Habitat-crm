import { loadCatalogLineCost } from "@/lib/catalog-costs";
import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { deriveAdvanceCover, deriveProjectMargins } from "@/lib/project-financials";
import { projectReceiptShares, splitProjectReceipts } from "@/lib/receipts";
import { projectCostStreams, projectOwnProducts } from "@/lib/project-cost-streams";
import { clientDeliveredProducts, clientFundingProducts } from "@/lib/client-funding-products";
import { gecrediteerdeParen } from "@/lib/credit-pairs";
import { clientFundingPayments, type ClientPaymentLike } from "@/lib/client-funding-report";
import { clientWorkRows, type WorkLaborEntry } from "@/lib/client-funding-work";

/** One funding calculation for the start screen, project list and detail.
 * Pending invoice reviews are not purchase orders and are deliberately absent.
 * Amounts are booked costs, not assertions about payments to suppliers.
 */
export async function loadProjectFunding(projectId?:string, includeClosed = false) {
  const [rows,productCostOf]=await Promise.all([
    db.execute<{
      id:string;name:string;labor:string;laborEntries:WorkLaborEntry[];laborPct:string|null;purchasePct:string|null;
      payments:ClientPaymentLike[];docs:{id:string;docNumber:string|null;kind:string;status:string;items:unknown;subtotal:string;total:string|null;paid:string|null;date:string|null}[];
      purchases:(Parameters<typeof projectCostStreams>[0][number]&{date?:string|null;reference?:string|null})[]; costs:(Parameters<typeof projectCostStreams>[1][number]&{date?:string|null})[];
      deliveries:(Record<string,unknown>&{date?:string|null})[];extras:{date:string|null;description:string;amountEur:string}[];extraRevenue:string;extraCost:string;
      advanceCredit:string;advanceCreditDescription:string|null;
    }>(sql`select p.id,p.name,p.labor_margin_pct "laborPct",p.purchase_margin_pct "purchasePct",
      coalesce((select sum(t.hours*t.hourly_cost_eur) from time_entries t where t.project_id=p.id
        and not(t.self_logged_at is not null and t.approved_at is null)),0)::text labor,
      coalesce((select jsonb_agg(jsonb_build_object('date',t.date,'crew',coalesce(w.name,t.worker_name),'hours',t.hours,'cost',t.hours*t.hourly_cost_eur,
        'invoiceId',po.id,'invoiceDate',coalesce(po.order_date,po.created_at::date),'invoiceRef',po.reference,'supplier',po.supplier))
        from time_entries t left join workers w on w.id=t.worker_id left join purchase_orders po on po.id=t.purchase_order_id where t.project_id=p.id
        and not(t.self_logged_at is not null and t.approved_at is null)),'[]'::jsonb) "laborEntries",
      coalesce((select jsonb_agg(jsonb_build_object('documentId',r.document_id,'advanceRequestId',r.advance_request_id,'amountEur',r.amount_eur,'method',r.method,'vatRate',r.vat_rate,
        'vatAmountEur',r.vat_amount_eur,'docSubtotal',d.subtotal_eur,'docTotal',d.total_eur,'date',r.date,'docNumber',d.doc_number))
        from project_payments r left join documents d on d.id=r.document_id where r.project_id=p.id),'[]'::jsonb) payments,
      coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'docNumber',d.doc_number,'kind',d.kind,'status',d.status,'items',d.items,'subtotal',d.subtotal_eur,'total',d.total_eur,'paid',d.paid_eur,'date',d.issue_date)) from documents d
        where d.project_id=p.id),'[]'::jsonb) docs,
      coalesce((select jsonb_agg(jsonb_build_object('supplier',po.supplier,'currency',po.currency,'notes',po.notes,'items',po.items,
        'subtotal',po.subtotal,'tax',po.tax,'total',po.total,'date',coalesce(po.order_date,po.created_at::date),'reference',po.reference)) from purchase_orders po where po.project_id=p.id and not po.count_as_labor),'[]'::jsonb) purchases,
      coalesce((select jsonb_agg(jsonb_build_object('description',c.description,'category',c.category,'note',c.note,'supplier',c.supplier,'amountEur',c.amount_eur,'date',c.date,
        'source',case when po.id is null then null else jsonb_build_object('supplier',po.supplier,'notes',po.notes,'items',po.items,'countAsLabor',po.count_as_labor) end))
        from project_costs c left join purchase_orders po on po.id=c.purchase_order_id where c.project_id=p.id),'[]'::jsonb) costs,
      coalesce((select jsonb_agg(jsonb_build_object('name',d.product_name,'productId',d.product_id,'description',d.sku,'category','eigen_producten',
        'units',d.qty,'price',coalesce(d.total_price_eur/nullif(d.qty,0),0),'costEur',d.total_cost_eur/nullif(d.qty,0),'date',d.date))
        from project_deliveries d where d.project_id=p.id and d.reversed_at is null),'[]'::jsonb) deliveries,
      coalesce((select jsonb_agg(jsonb_build_object('date',e.date,'description',e.description,'amountEur',e.amount_eur)) from project_extras e where e.project_id=p.id and not e.included_in_work),'[]'::jsonb) extras,
      coalesce((select sum(e.amount_eur) from project_extras e where e.project_id=p.id and not e.included_in_work),0)::text "extraRevenue",
      coalesce((select sum(e.cost_eur) from project_extras e where e.project_id=p.id and not e.included_in_work),0)::text "extraCost",
      coalesce((select sum(a.amount_eur) from project_funding_adjustments a where a.project_id=p.id),0)::text "advanceCredit",
      (select string_agg(a.description, '; ' order by a.effective_date, a.created_at) from project_funding_adjustments a where a.project_id=p.id) "advanceCreditDescription"
      from projects p where ${projectId?sql`p.id=${projectId}`:includeClosed?sql`true`:sql`p.status='active'`}`),
    loadCatalogLineCost(),
  ]);
  return new Map(rows.map(p=>{
    const ownShareByDoc = projectReceiptShares(p.docs, p.payments,
      productCostOf);
    const receipts = splitProjectReceipts(p.payments, ownShareByDoc);
    const costs = projectCostStreams(p.purchases,p.costs);
    const own = projectOwnProducts([...p.docs,{kind:"invoice",status:"paid",items:p.deliveries}],costs.groups,
      productCostOf);
    own.revenue += Number(p.extraRevenue);
    own.totalRevenue += Number(p.extraRevenue);
    own.cost += Number(p.extraCost);
    own.bookedCost += Number(p.extraCost);
    const margins=deriveProjectMargins({laborCost:Number(p.labor),purchaseCost:costs.material,otherCost:costs.other,permitCost:costs.permits,
      productCost:own.cost,productRevenue:own.revenue,uncostedProductRevenue:own.uncosted,
      laborMarginPct:p.laborPct==null?null:Number(p.laborPct),purchaseMarginPct:p.purchasePct==null?null:Number(p.purchasePct)});
    // Openstaand ex. btw, zonder facturen die met een creditnota volledig zijn teruggedraaid.
    const gecrediteerd = gecrediteerdeParen(p.docs.map(d => ({ ...d, amount: d.subtotal })));
    const openInvoicedEx = Math.round(p.docs.reduce((sum, d) => {
      if (d.kind !== "invoice" || ["draft","void","paid"].includes(d.status) || gecrediteerd.has(d.id)) return sum;
      const total = Number(d.total ?? 0), paid = Number(d.paid ?? 0);
      return total > paid && total > 0 ? sum + Number(d.subtotal ?? 0) * ((total - paid) / total) : sum;
    }, 0) * 100) / 100;
    const cover=deriveAdvanceCover({openInvoicedEx,laborCost:Number(p.labor),purchaseCost:costs.material+costs.other,
      coverReceivedEx:receipts.liquidReceived,ownProductReceivedEx:receipts.ownProductReceived,ownProductCost:own.bookedCost,
      requiredRevenue:margins.laborRevenue+margins.purchaseRevenue+margins.otherRevenue,advanceCreditEx:Number(p.advanceCredit),advanceCreditDescription:p.advanceCreditDescription});
    const productReceipts = clientFundingProducts(p.docs, p.payments, ownShareByDoc,
      productCostOf);
    const deliveredProducts = clientDeliveredProducts({docs:p.docs,credited:gecrediteerd,deliveries:p.deliveries,extras:p.extras,productCost:productCostOf});
    const paymentRows = clientFundingPayments(p.payments);
    const workRows = clientWorkRows({labor:p.laborEntries,purchases:p.purchases,costs:p.costs,
      laborRevenue:margins.laborRevenue,purchaseRevenue:margins.purchaseRevenue,otherRevenue:margins.otherRevenue});
    return [p.id,{id:p.id,name:p.name,openInvoicedEx,cover,ownShareByDoc,costs,own,margins,productReceipts,paymentRows,workRows,deliveredProducts}] as const;
  }));
}
