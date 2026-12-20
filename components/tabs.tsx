"use client";

/**
 * Lichte, herbruikbare tabs voor drukke detailpagina's. Compound-API zodat de
 * server-gerenderde secties gewoon als children in een <TabPanel> kunnen blijven
 * staan (geen data opnieuw ophalen — alles wordt server-side gerenderd en client-
 * side alleen getoond/verborgen).
 *
 *   <TabsRoot defaultTab="overzicht" ids={["overzicht","gegevens"]}>
 *     … altijd-zichtbare content (bv. KPI-tegels) …
 *     <TabsBar tabs={[{ id, label, icon?, badge? }]} />
 *     <TabPanel id="overzicht"> … </TabPanel>
 *     <TabPanel id="gegevens"> … </TabPanel>
 *   </TabsRoot>
 *
 * De actieve tab wordt in de URL-hash bijgehouden (deep-links + server-actions die
 * met #tab terugkeren blijven op de juiste tab).
 *
 * Genest gebruik: geef de BINNENSTE tabs een `param` mee. Ze schrijven hun keuze
 * dan in een zoekparameter (`?lijst=kosten`) in plaats van in de hash, zodat de
 * buitenste tabs eigenaar van de hash blijven — anders overschrijft de binnenste
 * de hash en valt de buitenste na een herlaad terug op zijn standaardtab.
 * Schakelen blijft client-side (alleen `replaceState`), dus zonder serverronde.
 */
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

type TabsCtx = { active: string; setActive: (id: string) => void; prefix: string };

/**
 * Terugkeren op dezelfde tab na opslaan of filteren (Nick 08-12-2026: "dit
 * gebeurt vaker"). Een server-action die `redirect("/x/123?saved=1")` doet, of
 * een filterlink zonder ?section=…, liet je steeds op de eerste tab landen.
 * Daarom onthouden we vlak vóór een formulierverzending of een link naar
 * dezelfde pagina welke tab open stond; komt de pagina binnen twee minuten
 * terug zónder eigen tabkeuze in de URL, dan openen we die tab weer.
 * Een expliciete tab in de URL wint altijd.
 */
const TERUG_MS = 2 * 60_000;
const terugSleutel = (param: string | undefined, ids: string[] | undefined) =>
  `tabs-terug:${window.location.pathname}:${param ?? "#"}:${(ids ?? []).join(",")}`;
function onthoudTab(param: string | undefined, ids: string[] | undefined, tab: string) {
  try { sessionStorage.setItem(terugSleutel(param, ids), JSON.stringify({ tab, t: Date.now() })); } catch { /* geen opslag: gewoon de standaardtab */ }
}
function haalOnthoudenTab(param: string | undefined, ids: string[] | undefined): string | null {
  try {
    const key = terugSleutel(param, ids);
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    sessionStorage.removeItem(key);
    const { tab, t } = JSON.parse(raw) as { tab?: string; t?: number };
    return tab && t && Date.now() - t < TERUG_MS && (!ids || ids.includes(tab)) ? tab : null;
  } catch { return null; }
}
const Ctx = createContext<TabsCtx | null>(null);

export function TabsRoot({
  defaultTab,
  ids,
  children,
  className,
  param,
}: {
  defaultTab: string;
  /** Geldige tab-id's — nodig om de URL-hash te valideren. */
  ids?: string[];
  children: ReactNode;
  className?: string;
  /** Zoekparameter i.p.v. de hash (voor geneste tabs), bv. "lijst". */
  param?: string;
}) {
  const [active, setActive] = useState(defaultTab);
  const prefix = useId();
  const activeRef = useRef(active);
  useEffect(() => { activeRef.current = active; }, [active]);

  // Bij binnenkomst met een #hash (deep-link of terugkeer van een server-action)
  // de bijbehorende tab openen.
  useEffect(() => {
    const applyLocation = (url: URL, herstel = false) => {
      let gevraagd: string | null = null;
      try { gevraagd = param ? url.searchParams.get(param) : decodeURIComponent(url.hash.replace(/^#/, "")); } catch { /* malformed link: keep the default */ }
      // Is de hash de naam van een tab van de BUITENSTE tabs (#uren), dan is het
      // geen anker voor ons. Anders wint een kaart met toevallig hetzelfde id in
      // een andere sub-tab van ?lijst=kosten, en sprong je na elk filter of elke
      // opslag terug naar "Uren — arbeid" (Nick 08-12-2026).
      let buitensteTab = false;
      if (param && url.hash) {
        try {
          const naam = decodeURIComponent(url.hash.slice(1));
          buitensteTab = [...document.querySelectorAll<HTMLElement>("[data-tab-panel]")]
            .some((el) => el.getAttribute("data-tab-panel") === naam && el.getAttribute("data-tab-owner") !== prefix);
        } catch { /* malformed anchor: treat as a normal anchor */ }
      }
      // Older links can still point to an element inside a newly grouped tab.
      if (url.hash && !buitensteTab) {
        try {
          const target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
          const panel = target?.closest(`[data-tab-owner="${CSS.escape(prefix)}"]`);
          gevraagd = panel?.getAttribute("data-tab-panel") ?? gevraagd;
        } catch { /* malformed anchor: keep the default */ }
      }
      if (gevraagd && (!ids || ids.includes(gevraagd))) { setActive(gevraagd); return; }
      // Geen (geldige) tab in de URL: kwamen we net terug van opslaan of filteren?
      const terug = herstel ? haalOnthoudenTab(param, ids) : null;
      if (terug) {
        setActive(terug);
        // Ook in de URL zetten, zodat herladen en volgende rondes op deze tab blijven.
        const nu = new URL(window.location.href);
        if (param) nu.searchParams.set(param, terug); else if (!nu.hash) nu.hash = terug;
        history.replaceState(history.state, "", `${nu.pathname}${nu.search}${nu.hash}`);
        return;
      }
      setActive(defaultTab);
    };
    const read = () => applyLocation(new URL(window.location.href), true);
    // Next's client navigation can update an anchor with pushState, which does
    // not emit hashchange. Reveal its destination before the link navigates.
    const clicked = (event: MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
      if (!anchor || anchor.target && anchor.target !== "_self" || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href);
      if (url.origin !== window.location.origin || url.pathname !== window.location.pathname) return;
      // Link naar dezelfde pagina zonder eigen tabkeuze (filter, sortering,
      // bewerken): na de navigatie op de huidige tab terugkomen.
      const eigenKeuze = param ? url.searchParams.has(param) : !!url.hash;
      if (!eigenKeuze) onthoudTab(param, ids, activeRef.current);
      if (url.hash) applyLocation(url);
    };
    read();
    window.addEventListener("hashchange", read);
    window.addEventListener("popstate", read);
    document.addEventListener("click", clicked, true);
    return () => { window.removeEventListener("hashchange", read); window.removeEventListener("popstate", read); document.removeEventListener("click", clicked, true); };
  }, [ids, param, prefix, defaultTab]);

  const change = useCallback(
    (id: string) => {
      setActive(id);
      if (typeof window === "undefined") return;
      if (param) {
        const url = new URL(window.location.href);
        url.searchParams.set(param, id);
        try {
          const target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
          const panel = target?.closest(`[data-tab-owner="${CSS.escape(prefix)}"]`);
          if (panel && panel.getAttribute("data-tab-panel") !== id) {
            url.hash = panel.parentElement?.closest("[data-tab-panel]")?.getAttribute("data-tab-panel") ?? "";
          }
        } catch { /* malformed anchor does not prevent changing tabs */ }
        history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      } else {
        history.replaceState(null, "", `#${id}`);
      }
    },
    [param, prefix],
  );

  // Formulier verzonden (server-action, GET-filter): onthoud de tab voor de terugweg.
  const opVerzenden = useCallback(() => onthoudTab(param, ids, activeRef.current), [param, ids]);

  return <div className={className} onSubmitCapture={opVerzenden}><Ctx.Provider value={{ active, setActive: change, prefix }}>{children}</Ctx.Provider></div>;
}

export type TabItem = { id: string; label: string; icon?: ReactNode; badge?: ReactNode };

export function TabsBar({ tabs, className }: { tabs: TabItem[]; className?: string }) {
  const ctx = useContext(Ctx);
  if (!ctx) return null;
  return (
    <div role="tablist" className={cn("mb-6 flex gap-0.5 overflow-x-auto border-b border-border", className)}>
      {tabs.map((t, index) => {
        const on = ctx.active === t.id;
        return (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`${ctx.prefix}-tab-${t.id}`}
            tabIndex={on ? 0 : -1}
            aria-selected={on}
            onClick={() => ctx.setActive(t.id)}
            onKeyDown={e => {
              const target=e.key==='ArrowRight'?(index+1)%tabs.length:e.key==='ArrowLeft'?(index-1+tabs.length)%tabs.length:e.key==='Home'?0:e.key==='End'?tabs.length-1:null;
              if(target===null)return;e.preventDefault();ctx.setActive(tabs[target].id);document.getElementById(`${ctx.prefix}-tab-${tabs[target].id}`)?.focus();
            }}
            className={cn(
              "-mb-px flex min-h-11 items-center gap-2 whitespace-nowrap rounded-t-lg border-b-2 px-4 py-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/30",
              on ? "border-accent bg-accent/5 text-accent" : "border-transparent text-muted hover:border-border hover:bg-surface hover:text-foreground",
            )}
          >
            {t.icon && <span className="shrink-0 [&_svg]:size-4">{t.icon}</span>}
            {t.label}
            {t.badge != null && t.badge !== 0 && (
              <span
                className={cn(
                  "min-w-4 rounded-full px-1.5 text-center text-[11px] font-semibold tabular-nums",
                  on ? "bg-accent/15 text-accent" : "bg-background text-muted",
                )}
              >
                {t.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
  const ctx = useContext(Ctx);
  const on = ctx?.active === id;
  return (
    <div role="tabpanel" aria-labelledby={`${ctx?.prefix}-tab-${id}`} data-tab-panel={id} data-tab-owner={ctx?.prefix} hidden={!on}
      onInvalidCapture={e => {
        if(on)return;
        const input=e.target as HTMLInputElement,first=input.form?.querySelector('input:invalid,select:invalid,textarea:invalid');
        if(first!==input)return;
        e.preventDefault();ctx?.setActive(id);requestAnimationFrame(()=>input.focus());
      }} className={cn(on ? "space-y-5" : "hidden", className)}>
      {children}
    </div>
  );
}
