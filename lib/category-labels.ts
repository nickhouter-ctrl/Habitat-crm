/**
 * Vertalingen van de productcategorieën (zoals ze in de catalogus heten, in het
 * Nederlands). Gedeeld door de prijslijst-PDF en de documentregels: bij het
 * toevoegen van een product komt de categorie als omschrijving op de regel, en
 * die moet op de factuur in de taal van de klant staan, niet in het Nederlands.
 */
export type CategoryLocale = "nl" | "de" | "en" | "es";

export const CATEGORY_TRANSLATIONS: Record<string, Record<CategoryLocale, string>> = {
  "Wandpanelen": { nl: "Wandpanelen", de: "Wandpaneele", en: "Wall Panels", es: "Paneles de Pared" },
  "Badkamer": { nl: "Badkamer", de: "Bad", en: "Bathroom", es: "Baño" },
  "Badkamer accessoires": { nl: "Badkamer accessoires", de: "Bad-Zubehör", en: "Bathroom Accessories", es: "Accesorios de Baño" },
  "Binnen en buiten deuren": { nl: "Binnen en buiten deuren", de: "Innen- und Außentüren", en: "Interior & Exterior Doors", es: "Puertas Interiores y Exteriores" },
  "Accessoires": { nl: "Accessoires", de: "Zubehör", en: "Accessories", es: "Accesorios" },
  "Binnendeuren": { nl: "Binnendeuren", de: "Innentüren", en: "Interior Doors", es: "Puertas Interiores" },
  "Buitendeuren": { nl: "Buitendeuren", de: "Außentüren", en: "Exterior Doors", es: "Puertas Exteriores" },
  "Beslag": { nl: "Beslag", de: "Beschläge", en: "Hardware", es: "Herrajes" },
  "Overige": { nl: "Overige", de: "Sonstige", en: "Other", es: "Otros" },
  "Bloempotten": { nl: "Bloempotten", de: "Blumentöpfe", en: "Flower Pots", es: "Macetas" },
  "Tuinmeubilair": { nl: "Tuinmeubilair", de: "Gartenmöbel", en: "Garden Furniture", es: "Mobiliario de Jardín" },
  "Loungers": { nl: "Loungers", de: "Sonnenliegen", en: "Loungers", es: "Tumbonas" },
  // Nieuwe collecties (2026-06)
  "Verlichting": { nl: "Verlichting", de: "Beleuchtung", en: "Lighting", es: "Iluminación" },
  "Rail-verlichting": { nl: "Rail-verlichting", de: "Schienenbeleuchtung", en: "Track Lighting", es: "Iluminación de Carril" },
  "Wandspots": { nl: "Wandspots", de: "Wandstrahler", en: "Wall Spots", es: "Focos de Pared" },
  "Grondspots": { nl: "Grondspots", de: "Bodenstrahler", en: "Ground Spots", es: "Focos de Suelo" },
  "Schakelaars & stopcontacten": { nl: "Schakelaars & stopcontacten", de: "Schalter & Steckdosen", en: "Switches & Sockets", es: "Interruptores y Enchufes" },
  "Schakelaars, stopcontacten & dimmers": { nl: "Schakelaars, stopcontacten & dimmers", de: "Schalter, Steckdosen & Dimmer", en: "Switches, Sockets & Dimmers", es: "Interruptores, Enchufes y Reguladores" },
  "Sfeerhaarden": { nl: "Sfeerhaarden", de: "Wasserdampf-Kamine", en: "Fireplaces", es: "Chimeneas" },
  "Waterdamphaard": { nl: "Waterdamphaard", de: "Wasserdampf-Kamin", en: "Water Vapour Fireplace", es: "Chimenea de Vapor de Agua" },
  "XPS montageplaten": { nl: "XPS montageplaten", de: "XPS-Montageplatten", en: "XPS Backer Boards", es: "Placas de Montaje XPS" },
  "Acrylpanelen": { nl: "Acrylpanelen", de: "Acrylplatten", en: "Acrylic Panels", es: "Paneles Acrílicos" },
  // Sanitair (Brauer e.a.) en overige catalogus-categorieën (2026-12)
  "Overig": { nl: "Overig", de: "Sonstiges", en: "Other", es: "Otros" },
  "Onderdelen": { nl: "Onderdelen", de: "Ersatzteile", en: "Parts", es: "Recambios" },
  "Badkamermeubels": { nl: "Badkamermeubels", de: "Badmöbel", en: "Bathroom Furniture", es: "Muebles de Baño" },
  "Wastafels": { nl: "Wastafels", de: "Waschbecken", en: "Washbasins", es: "Lavabos" },
  "Spiegels": { nl: "Spiegels", de: "Spiegel", en: "Mirrors", es: "Espejos" },
  "Spiegelkasten": { nl: "Spiegelkasten", de: "Spiegelschränke", en: "Mirror Cabinets", es: "Armarios con Espejo" },
  "Toiletten": { nl: "Toiletten", de: "Toiletten", en: "Toilets", es: "Inodoros" },
  "Toiletaccessoires": { nl: "Toiletaccessoires", de: "WC-Zubehör", en: "Toilet Accessories", es: "Accesorios de Inodoro" },
  "Baden": { nl: "Baden", de: "Badewannen", en: "Bathtubs", es: "Bañeras" },
  "Badvullers": { nl: "Badvullers", de: "Wannenfüller", en: "Bath Fillers", es: "Caños de Bañera" },
  "Badrekken": { nl: "Badrekken", de: "Wannenablagen", en: "Bath Racks", es: "Estantes de Bañera" },
  "Kranen": { nl: "Kranen", de: "Armaturen", en: "Taps", es: "Grifos" },
  "Badkranen": { nl: "Badkranen", de: "Wannenarmaturen", en: "Bath Taps", es: "Grifos de Bañera" },
  "Wastafelkranen": { nl: "Wastafelkranen", de: "Waschtischarmaturen", en: "Basin Taps", es: "Grifos de Lavabo" },
  "Fonteinkranen": { nl: "Fonteinkranen", de: "Handwaschbeckenarmaturen", en: "Cloakroom Basin Taps", es: "Grifos de Lavamanos" },
  "Hoekstopkranen": { nl: "Hoekstopkranen", de: "Eckventile", en: "Angle Valves", es: "Llaves de Escuadra" },
  "Kraan-onderdelen": { nl: "Kraan-onderdelen", de: "Armaturen-Ersatzteile", en: "Tap Parts", es: "Recambios de Grifería" },
  "Thermostaten": { nl: "Thermostaten", de: "Thermostate", en: "Thermostatic Mixers", es: "Termostáticos" },
  "Douchesets": { nl: "Douchesets", de: "Duschsets", en: "Shower Sets", es: "Conjuntos de Ducha" },
  "Douchekoppen": { nl: "Douchekoppen", de: "Kopfbrausen", en: "Shower Heads", es: "Rociadores de Ducha" },
  "Handdouches": { nl: "Handdouches", de: "Handbrausen", en: "Hand Showers", es: "Duchas de Mano" },
  "Douchearmen": { nl: "Douchearmen", de: "Brausearme", en: "Shower Arms", es: "Brazos de Ducha" },
  "Glijstangen": { nl: "Glijstangen", de: "Brausestangen", en: "Slide Rails", es: "Barras de Ducha" },
  "Douchewanden": { nl: "Douchewanden", de: "Duschwände", en: "Shower Screens", es: "Mamparas de Ducha" },
  "Douchewand-onderdelen": { nl: "Douchewand-onderdelen", de: "Duschwand-Zubehör", en: "Shower Screen Parts", es: "Accesorios de Mampara" },
  "Douchebakken": { nl: "Douchebakken", de: "Duschwannen", en: "Shower Trays", es: "Platos de Ducha" },
  "Douchegoten": { nl: "Douchegoten", de: "Duschrinnen", en: "Shower Drains", es: "Canaletas de Ducha" },
  "Afvoeren": { nl: "Afvoeren", de: "Abläufe", en: "Drains", es: "Desagües" },
  "Handdoekradiatoren": { nl: "Handdoekradiatoren", de: "Handtuchheizkörper", en: "Towel Radiators", es: "Radiadores Toalleros" },
  "Handdoekstangen": { nl: "Handdoekstangen", de: "Handtuchstangen", en: "Towel Bars", es: "Toalleros de Barra" },
  "Handdoekrekken": { nl: "Handdoekrekken", de: "Handtuchablagen", en: "Towel Racks", es: "Estantes Toalleros" },
  "LED-strips": { nl: "LED-strips", de: "LED-Streifen", en: "LED Strips", es: "Tiras LED" },
  "Railingen": { nl: "Railingen", de: "Geländer", en: "Railings", es: "Barandillas" },
  "SPC Vloeren": { nl: "SPC Vloeren", de: "SPC-Böden", en: "SPC Flooring", es: "Suelos SPC" },
  "Solid surface platen": { nl: "Solid surface platen", de: "Solid-Surface-Platten", en: "Solid Surface Sheets", es: "Placas de Solid Surface" },
};

const LOCALES: readonly string[] = ["nl", "de", "en", "es"];

/** Categorienaam vertalen; onbekende namen blijven zoals ze zijn. */
export function translateCategory(name: string, locale: CategoryLocale): string {
  return CATEGORY_TRANSLATIONS[name]?.[locale] ?? name;
}

/**
 * Omschrijving van een documentregel in de taal van de klant: alleen als de
 * hele omschrijving precies een (Nederlandse) categorienaam is — alles wat
 * iemand zelf heeft getypt blijft ongemoeid. Onbekende taal → Spaans.
 */
export function localizeLineDescription(
  description: string | null | undefined,
  lang: string | null | undefined,
): string | null | undefined {
  const key = description?.trim();
  if (!key || !CATEGORY_TRANSLATIONS[key]) return description;
  const l = (LOCALES.includes(lang ?? "") ? lang : "es") as CategoryLocale;
  return CATEGORY_TRANSLATIONS[key][l];
}
