import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));
import { DOC_SEQ_START, firstFreeFrom } from "../doc-number";

describe("creditnota-reeks", () => {
  it("begint in 2026 bij 32", () => {
    expect(DOC_SEQ_START.creditnote?.[2026]).toBe(32);
  });
  it("slaat oude, van de factuur afgeleide nummers over", () => {
    const oud = [30, 38, 42];
    expect(firstFreeFrom(32, oud)).toBe(32);
    expect(firstFreeFrom(32, [...oud, 32, 33, 34, 35, 36, 37])).toBe(39);
    expect(firstFreeFrom(32, [...oud, 32, 33, 34, 35, 36, 37, 39, 40, 41])).toBe(43);
  });
});
