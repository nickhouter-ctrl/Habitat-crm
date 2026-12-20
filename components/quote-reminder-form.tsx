"use client";
import { useT as useUiTranslation } from "@/components/taal-provider";

import { Bell } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { sendQuoteReminderNow } from "@/app/(app)/documents/actions";

/**
 * Herinnering bij een verstuurde offerte: "goed ontvangen? nog vragen?" met de
 * link naar de offerte. Klapt open tot een klein formulier — ontvanger, geldig
 * tot (verlengen kan hier) en een eigen regel — en vraagt bevestiging vóór het
 * versturen.
 */
export function QuoteReminderForm({
  documentId,
  email,
  defaultValidUntil,
  expired,
  previous,
}: {
  documentId: string;
  email: string;
  /** yyyy-mm-dd: de huidige geldig-tot, of over twee weken als die verlopen is. */
  defaultValidUntil: string;
  /** De huidige geldig-tot ligt al achter ons. */
  expired: boolean;
  /** Eerder verstuurde herinneringen (aantal + laatste datum, opgemaakt). */
  previous: { count: number; last: string | null };
}) {
  const uiT = useUiTranslation();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; error?: string; count?: number } | null>(null);

  const submit = (fd: FormData) => {
    if (!window.confirm(uiT("Herinnering nu naar de klant e-mailen?"))) return;
    setResult(null);
    startTransition(async () => {
      const r = await sendQuoteReminderNow(documentId, fd);
      setResult(r);
      if (r.ok) {
        setOpen(false);
        router.refresh();
      }
    });
  };

  const veld =
    "w-full rounded-md border bg-surface px-2.5 py-1.5 text-sm outline-none focus:border-ring focus:ring-2 focus:ring-ring/20";

  return (
    <div className="rounded-md bg-background px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-muted">{uiT("Herinnering aan de klant")}</p>
          <p className="text-[11px] text-muted">
            {previous.count > 0
              ? `${previous.count}× ${uiT("verstuurd")}${previous.last ? ` · ${uiT("laatst")} ${previous.last}` : ""}`
              : uiT("Nog geen herinnering verstuurd.")}
          </p>
        </div>
        {!open && (
          <button
            type="button"
            onClick={() => {
              setOpen(true);
              setResult(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-accent/10 hover:text-accent"
          >
            <Bell className="size-3.5" />
            {uiT("Herinnering sturen")}
          </button>
        )}
      </div>

      {result?.ok && (
        <p className="mt-2 text-xs font-medium text-success">
          {uiT("✓ Herinnering verstuurd.")}
        </p>
      )}

      {open && (
        <form action={submit} className="mt-3 space-y-2.5">
          <p className="text-[11px] text-muted">
            {uiT("De klant krijgt in zijn eigen taal de vraag of de offerte goed is aangekomen en of er nog vragen zijn, met de knop om de offerte te bekijken en te accepteren.")}
          </p>
          <label className="block text-xs text-muted">
            {uiT("Aan")}
            <input name="to" type="email" required defaultValue={email} className={`mt-1 ${veld}`} />
          </label>
          <label className="block text-xs text-muted">
            {uiT("Geldig tot")}
            <input name="validUntil" type="date" defaultValue={defaultValidUntil} className={`mt-1 ${veld}`} />
            {expired && (
              <span className="mt-1 block text-[11px] text-warning">
                {uiT("De offerte is verlopen — met deze datum verleng je 'm (ook de klant-link).")}
              </span>
            )}
          </label>
          <label className="block text-xs text-muted">
            {uiT("Eigen regel (optioneel)")}
            <textarea
              name="note"
              rows={3}
              maxLength={2000}
              placeholder={uiT("Bijv. de prijs houden we tot eind van de maand vast; transport regelen we graag.")}
              className={`mt-1 ${veld}`}
            />
          </label>
          {result && !result.ok && <p className="text-xs text-danger">{result.error}</p>}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={pending}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              <Bell className="size-3.5" />
              {pending ? uiT("Versturen…") : uiT("Verstuur herinnering")}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="px-2 text-xs text-muted hover:text-foreground">
              {uiT("Annuleren")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
