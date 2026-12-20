import { asc } from "drizzle-orm";

import { FlexCalculator } from "@/components/flex-calculator";
import { PageHeader } from "@/components/ui";
import { requireModuleRead } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { contacts } from "@/lib/db/schema";
import { loadFlexKosten } from "@/lib/flex-surfaces/kosten";
import { FLEX_PRIJSLIJST, FLEX_PRIJSLIJST_DATUM } from "@/lib/flex-surfaces/prijslijst";
import { tekst } from "@/lib/i18n/server";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  const t = await tekst();
  return { title: t("Flex-Surfaces calculator") };
}

/**
 * Flex-Surfaces calculator: offertes voor panelen direct uit China (FOB of tot
 * de haven) op de vaste prijslijst. Eigen calculator, los van onze voorraad en
 * de catalogusprijzen; het resultaat is een gewone CRM-offerte.
 */
export default async function Page() {
  const access = await requireModuleRead("verkoopprijzen");
  const t = await tekst();
  const kanMaken = access.heeftCap("schrijven") && access.magModule("verkoop");
  const klanten = kanMaken
    ? await db
        .select({ id: contacts.id, name: contacts.name, email: contacts.email })
        .from(contacts)
        .orderBy(asc(contacts.name))
    : [];
  const kosten = await loadFlexKosten();

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("Flex-Surfaces calculator")}
        subtitle={`${t("Direct uit China, niet uit voorraad. Vaste prijzen per paneel ex btw volgens de prijslijst van")} ${FLEX_PRIJSLIJST_DATUM} (${FLEX_PRIJSLIJST.length} ${t("varianten")}).`}
      />
      <FlexCalculator
        kosten={kosten}
        canCreate={kanMaken}
        customers={klanten.map((k) => ({ value: k.id, label: k.name, hint: k.email ?? undefined }))}
      />
    </div>
  );
}
