import { datumTaal } from "@/lib/i18n/server";
import { tekst as uiTranslation } from '@/lib/i18n/server';
/**
 * Meerwerk — wat er buiten de aanneemsom is afgesproken.
 *
 * Staat los van de aanneemsom en komt op de eindafrekening als aparte regels
 * erbovenop. Het vinkje "akkoord van de klant" is er niet voor de vorm:
 * meerwerk zonder akkoord is de klassieke discussie aan het eind van een klus,
 * en wie het wanneer heeft afgesproken is later niet meer te achterhalen.
 */
import { asc, eq } from "drizzle-orm";

import {
  Badge,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Field,
  Input,
  TBody,
  Table,
  Td,
  Th,
  THead,
  Tr,
} from "@/components/ui";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { SubmitButton } from "@/components/submit-button";
import { db } from "@/lib/db";
import { projectExtras } from "@/lib/db/schema";
import { formatEUR } from "@/lib/utils";
import { addProjectExtra, deleteProjectExtra, toggleProjectExtraApproved, toggleProjectExtraInWork } from "../actions";

export async function ProjectExtrasCard({ projectId }: { projectId: string }) {
  const uiDateLocale = await datumTaal();
  const uiT = await uiTranslation();
  const regels = await db
    .select()
    .from(projectExtras)
    .where(eq(projectExtras.projectId, projectId))
    .orderBy(asc(projectExtras.date));

  // Regels die al in het afgeboekte werk zitten tellen niet bovenop.
  const bovenop = regels.filter((r) => !r.includedInWork);
  const totaal = bovenop.reduce((s, r) => s + Number(r.amountEur ?? 0), 0);
  const kost = bovenop.reduce((s, r) => s + Number(r.costEur ?? 0), 0);
  const inWerk = regels.filter((r) => r.includedInWork).reduce((s, r) => s + Number(r.amountEur ?? 0), 0);
  const zonderAkkoord = regels.filter((r) => !r.approvedAt);

  return (
    <Card id="meerwerk" className="mb-5 scroll-mt-24">
      <CardHeader>
        <CardTitle>{uiT("Meerwerk")}</CardTitle>
        <span className="text-xs text-muted">
          {uiT("buiten de aanneemsom · komt op de eindafrekening bovenop")} {totaal > 0 ? uiT(" · {v0} ex. btw{v1}", { v0: formatEUR(totaal), v1: kost > 0 ? ` (kostprijs ${formatEUR(kost)})` : "" }) : ""}
          {inWerk > 0 ? uiT(" · {v0} zit al in het afgeboekte werk", { v0: formatEUR(inWerk) }) : ""}
        </span>
      </CardHeader>
      <CardContent className="space-y-4">
        {zonderAkkoord.length > 0 && (
          <p className="rounded-md bg-warning/10 p-3 text-sm">
            {zonderAkkoord.length} {zonderAkkoord.length === 1 ? uiT("regel") : uiT("regels")} {uiT("zonder akkoord van de klant, samen")}{" "}
            {formatEUR(zonderAkkoord.reduce((s, r) => s + Number(r.amountEur ?? 0), 0))}{uiT(". Leg dat vast vóór de eindafrekening — achteraf is het een discussie.")} </p>
        )}

        {regels.length > 0 && (
          <Table>
            <THead>
              <tr>
                <Th>{uiT("Datum")}</Th>
                <Th>{uiT("Wat")}</Th>
                <Th className="text-right">{uiT("Kostprijs")}</Th>
                <Th className="text-right">{uiT("Aan klant")}</Th>
                <Th>{uiT("Akkoord")}</Th>
                <Th />
              </tr>
            </THead>
            <TBody>
              {regels.map((r) => (
                <Tr key={r.id}>
                  <Td className="whitespace-nowrap text-muted">
                    {new Date(r.date).toLocaleDateString(uiDateLocale, { day: "numeric", month: "short" })}
                  </Td>
                  <Td>
                    <span className="font-medium">{r.description}</span>
                    {r.note ? <span className="block text-xs text-muted">{r.note}</span> : null}
                    <form action={toggleProjectExtraInWork.bind(null, projectId, r.id, !r.includedInWork)} className="mt-1">
                      <button type="submit" className="text-left" title={uiT("Wisselen: komt bovenop / zit al in het afgeboekte werk")}>
                        {r.includedInWork ? (
                          <Badge tone="neutral">{uiT("zit al in afgeboekt werk")}</Badge>
                        ) : (
                          <Badge tone="info">{uiT("komt bovenop")}</Badge>
                        )}
                      </button>
                    </form>
                  </Td>
                  <Td className="text-right tabular-nums text-muted">
                    {r.costEur != null ? formatEUR(Number(r.costEur)) : "—"}
                  </Td>
                  <Td className="text-right tabular-nums font-medium">{formatEUR(Number(r.amountEur ?? 0))}</Td>
                  <Td>
                    <form action={toggleProjectExtraApproved.bind(null, projectId, r.id, !r.approvedAt)}>
                      <button type="submit" className="text-left">
                        {r.approvedAt ? (
                          <Badge tone="success">{uiT("akkoord")}</Badge>
                        ) : (
                          <Badge tone="warning">{uiT("nog niet")}</Badge>
                        )}
                      </button>
                    </form>
                  </Td>
                  <Td className="text-right">
                    <form action={deleteProjectExtra.bind(null, projectId, r.id)}>
                      <ConfirmSubmit
                        message={uiT("\"{v0}\" verwijderen?", { v0: r.description })}
                        className="rounded p-1 text-xs text-muted transition-colors hover:bg-danger/10 hover:text-danger"
                      >
                        {uiT("×")} </ConfirmSubmit>
                    </form>
                  </Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        )}

        {/* grid-rows-subgrid: label, invoerveld en hint van élk veld staan op
            dezelfde regel. Zonder dat schuift een veld mét hint omhoog ten
            opzichte van een veld zonder, en staat de rij scheef. */}
        <form
          action={addProjectExtra.bind(null, projectId)}
          className="grid gap-x-3 gap-y-1 lg:grid-cols-[2fr_0.9fr_0.9fr_0.9fr_auto] lg:grid-rows-[auto_auto_auto] lg:items-end"
        >
          <Field className="lg:row-span-3 lg:grid lg:grid-rows-subgrid lg:gap-1.5" label={uiT("Wat is er afgesproken?")} htmlFor="mw-desc">
            <Input id="mw-desc" name="description" required placeholder={uiT("bijv. extra badkamer betegelen")} />
          </Field>
          <Field className="lg:row-span-3 lg:grid lg:grid-rows-subgrid lg:gap-1.5" label={uiT("Aan klant (€)")} htmlFor="mw-amount" hint={uiT("ex. btw")}>
            <Input id="mw-amount" name="amountEur" inputMode="decimal" required className="text-right" placeholder="0,00" />
          </Field>
          <Field className="lg:row-span-3 lg:grid lg:grid-rows-subgrid lg:gap-1.5" label={uiT("Kostprijs (€)")} htmlFor="mw-cost" hint={uiT("optioneel")}>
            <Input id="mw-cost" name="costEur" inputMode="decimal" className="text-right" placeholder="—" />
          </Field>
          <Field className="lg:row-span-3 lg:grid lg:grid-rows-subgrid lg:gap-1.5" label={uiT("Datum")} htmlFor="mw-date">
            <Input id="mw-date" name="date" type="date" defaultValue={new Date().toISOString().slice(0, 10)} />
          </Field>
          <div className="lg:row-span-3 lg:self-end">
            <SubmitButton variant="secondary" pendingLabel="…">
              {uiT("+ Meerwerk")} </SubmitButton>
          </div>
          <label className="mt-1 flex items-center gap-2 text-sm lg:col-span-5">
            <input type="checkbox" name="approved" />
            <span>{uiT("De klant is hiermee akkoord")}</span>
          </label>
          <label className="flex items-center gap-2 text-sm lg:col-span-5">
            <input type="checkbox" name="inWork" />
            <span>{uiT("Zit al in het afgeboekte werk (uren en materiaal staan al op het project) — niet nog eens rekenen")}</span>
          </label>
        </form>
      </CardContent>
    </Card>
  );
}
