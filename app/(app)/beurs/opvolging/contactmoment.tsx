'use client';
import { useActionState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { PhoneCall } from 'lucide-react';
import { useT } from '@/components/taal-provider';
import { UITKOMSTEN } from '@/lib/contactmoment';
import { logContactmoment, type Result } from './actions';

/** Knop + venster om een belletje/WhatsApp/mail met de uitkomst vast te leggen. */
export function Contactmoment({ contactId, name }: { contactId: string; name: string }) {
  const t = useT();
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [state, submit, pending] = useActionState(async (prev: Result & { afspraak?: string }, data: FormData) => {
    try { return await logContactmoment(prev, data); }
    catch { return { error: 'Het contactmoment kon niet worden bewaard. Probeer opnieuw.' }; }
  }, {});
  useEffect(() => {
    if (!state.success) return;
    form.current?.reset();
    dialog.current?.close();
    if (state.afspraak) router.push(state.afspraak);
  }, [state, router]);
  const veld = 'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground';
  return <>
    <button type="button" onClick={() => dialog.current?.showModal()}
      className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium hover:bg-background">
      <PhoneCall size={14} aria-hidden />{t('Contactmoment')}
    </button>
    {state.success && <p role="status" className="mt-1 text-xs text-success">{t(state.success)}</p>}
    <dialog ref={dialog} className="m-auto w-[min(92vw,28rem)] rounded-xl border border-border bg-surface p-0 text-foreground backdrop:bg-black/40">
      <form ref={form} action={submit} className="space-y-4 p-5">
        <input type="hidden" name="contactId" value={contactId} />
        <div><h2 className="text-base font-semibold">{t('Contactmoment vastleggen')}</h2><p className="text-sm text-muted">{name}</p></div>
        <fieldset className="grid grid-cols-3 gap-2 text-sm">
          <legend className="mb-1 text-xs font-medium text-muted">{t('Hoe')}</legend>
          {([['telefoon', 'Gebeld'], ['whatsapp', 'WhatsApp'], ['mail', 'Gemaild']] as const).map(([v, l], i) =>
            <label key={v} className="flex items-center gap-2 rounded-lg border border-border px-2 py-2"><input type="radio" name="kanaal" value={v} defaultChecked={i === 0} className="accent-accent" />{t(l)}</label>)}
        </fieldset>
        <label className="grid gap-1 text-xs font-medium text-muted">{t('Uitkomst')}
          <select name="uitkomst" required defaultValue="" className={veld}>
            <option value="" disabled>{t('Kies…')}</option>
            {Object.entries(UITKOMSTEN).map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-medium text-muted">{t('Notitie')}
          <textarea name="notitie" rows={3} maxLength={4000} className={veld} placeholder={t('Wat wil de klant? Project, m², plaats, verkooppunt…')} />
        </label>
        <label className="grid gap-1 text-xs font-medium text-muted">{t('Opnieuw opvolgen op')}
          <input type="date" name="opnieuwOp" min="2000-01-01" max="2100-12-31" className={veld} />
          <span className="font-normal">{t('Leeg bij "Geen gehoor" = over twee dagen. Bij "Afspraak gemaakt" opent daarna de afspraakplanner.')}</span>
        </label>
        {state.error && <p role="alert" className="text-sm text-danger">{t(state.error)}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => dialog.current?.close()} className="rounded-lg border border-border px-4 py-2 text-sm">{t('Annuleren')}</button>
          <button disabled={pending} className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-foreground disabled:opacity-50">{pending ? t('Bewaren…') : t('Vastleggen')}</button>
        </div>
      </form>
    </dialog>
  </>;
}
