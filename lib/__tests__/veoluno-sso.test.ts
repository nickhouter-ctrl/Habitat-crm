import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { signVeolunoSsoToken, veolunoSsoUrl, VEOLUNO_SSO_TTL_SECONDS } from "@/lib/veoluno-sso";

const SECRET = "x".repeat(32);

describe("VEOLUNO SSO-token", () => {
  it("is een geldig HS256-JWT met de afgesproken claims", () => {
    const token = signVeolunoSsoToken({ email: " Nick@Example.com ", now: 1000, jti: "abc" }, SECRET);
    const [h, p, s] = token.split(".");
    expect(createHmac("sha256", SECRET).update(`${h}.${p}`).digest("base64url")).toBe(s);
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(claims).toMatchObject({ iss: "habitat-crm", aud: "veoluno-hub", sub: "nick@example.com", iat: 1000, exp: 1000 + VEOLUNO_SSO_TTL_SECONDS, jti: "abc" });
  });
  it("weigert een zwak geheim en een leeg adres", () => {
    expect(() => signVeolunoSsoToken({ email: "a@b.c" }, "kort")).toThrow();
    expect(() => signVeolunoSsoToken({ email: " " }, SECRET)).toThrow();
  });
  it("geeft elk token een eigen jti", () => {
    const a = signVeolunoSsoToken({ email: "a@b.c", now: 1 }, SECRET);
    const b = signVeolunoSsoToken({ email: "a@b.c", now: 1 }, SECRET);
    expect(a).not.toBe(b);
  });
  it("eist https behalve op localhost", () => {
    expect(veolunoSsoUrl("https://hub.veoluno.com", "t").toString()).toBe("https://hub.veoluno.com/auth/sso?token=t");
    expect(veolunoSsoUrl("http://localhost:3001", "t").pathname).toBe("/auth/sso");
    expect(() => veolunoSsoUrl("http://hub.veoluno.com", "t")).toThrow();
  });
});
