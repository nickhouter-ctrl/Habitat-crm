import { afterEach, describe, expect, it } from "vitest";
import { holdedAutoPushEnabled } from "@/lib/holded/auto-push";

describe("holdedAutoPushEnabled", () => {
  const prev = process.env.HOLDED_AUTO_PUSH;
  afterEach(() => { if (prev === undefined) delete process.env.HOLDED_AUTO_PUSH; else process.env.HOLDED_AUTO_PUSH = prev; });
  it("staat standaard uit", () => {
    delete process.env.HOLDED_AUTO_PUSH;
    expect(holdedAutoPushEnabled()).toBe(false);
  });
  it("alleen aan met HOLDED_AUTO_PUSH=on", () => {
    process.env.HOLDED_AUTO_PUSH = "true";
    expect(holdedAutoPushEnabled()).toBe(false);
    process.env.HOLDED_AUTO_PUSH = "on";
    expect(holdedAutoPushEnabled()).toBe(true);
  });
});
