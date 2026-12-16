import { describe, expect, it } from "vitest";
import { localizeLineDescription, translateCategory } from "../category-labels";

describe("omschrijving in de taal van de klant", () => {
  it("vertaalt een categorienaam naar de taal van de klant", () => {
    expect(localizeLineDescription("Schakelaars, stopcontacten & dimmers", "es")).toBe(
      "Interruptores, Enchufes y Reguladores",
    );
    expect(localizeLineDescription("Douchewanden", "en")).toBe("Shower Screens");
  });

  it("valt terug op Spaans bij een onbekende of lege taal", () => {
    expect(localizeLineDescription("Wastafelkranen", null)).toBe("Grifos de Lavabo");
    expect(localizeLineDescription("Wastafelkranen", "fr")).toBe("Grifos de Lavabo");
  });

  it("laat Nederlands staan voor een Nederlandse klant", () => {
    expect(localizeLineDescription("Wastafelkranen", "nl")).toBe("Wastafelkranen");
  });

  it("laat zelf getypte tekst ongemoeid", () => {
    expect(localizeLineDescription("Mat zwart · BR-123", "es")).toBe("Mat zwart · BR-123");
    expect(localizeLineDescription("Leveradres: Calle 1", "en")).toBe("Leveradres: Calle 1");
    expect(localizeLineDescription(undefined, "es")).toBeUndefined();
  });

  it("prijslijst blijft dezelfde vertaling gebruiken", () => {
    expect(translateCategory("Wandpanelen", "de")).toBe("Wandpaneele");
    expect(translateCategory("Onbekend", "en")).toBe("Onbekend");
  });
});
