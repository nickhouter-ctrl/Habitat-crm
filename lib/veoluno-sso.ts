/**
 * Doorlinken naar de VEOLUNO Supplier Hub zonder opnieuw in te loggen.
 *
 * Het CRM maakt een kortlevend JWT (HS256) met het e-mailadres van de
 * ingelogde medewerker en stuurt de browser naar `${VEOLUNO_HUB_URL}/auth/sso`.
 * De Hub controleert handtekening, iss, aud, exp en jti (eenmalig) en koppelt
 * het adres aan een bestaande Hub-gebruiker. Wie daar geen account heeft komt
 * er niet in: de rechten binnen VEOLUNO beheert de Hub zelf.
 *
 * Bewust zonder extra dependency: HS256 is één HMAC via node:crypto.
 */
import { createHmac, randomUUID } from "node:crypto";

export const VEOLUNO_SSO_ISSUER = "habitat-crm";
export const VEOLUNO_SSO_AUDIENCE = "veoluno-hub";
/** Lang genoeg voor een redirect, te kort om een gelekte link te misbruiken. */
export const VEOLUNO_SSO_TTL_SECONDS = 60;

const b64url = (input: Buffer | string) => Buffer.from(input).toString("base64url");

export interface VeolunoSsoInput {
  email: string;
  name?: string | null;
  /** Unix-seconden; injecteerbaar voor tests. */
  now?: number;
  jti?: string;
}

/** Ondertekent het overdrachtstoken. Gooit bij een ontbrekend adres of een te zwak geheim. */
export function signVeolunoSsoToken(input: VeolunoSsoInput, secret: string): string {
  const email = input.email.trim().toLowerCase();
  if (!email) throw new Error("Geen e-mailadres om door te geven aan VEOLUNO.");
  if (secret.length < 32) throw new Error("VEOLUNO_HUB_SSO_SECRET moet minstens 32 tekens zijn.");

  const iat = input.now ?? Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: VEOLUNO_SSO_ISSUER,
      aud: VEOLUNO_SSO_AUDIENCE,
      sub: email,
      email,
      name: input.name ?? undefined,
      iat,
      exp: iat + VEOLUNO_SSO_TTL_SECONDS,
      jti: input.jti ?? randomUUID(),
    }),
  );
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

/** Bouwt de doorstuur-URL. Alleen https, behalve voor localhost tijdens ontwikkeling. */
export function veolunoSsoUrl(hubUrl: string, token: string): URL {
  const url = new URL("/auth/sso", hubUrl);
  const lokaal = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !lokaal) throw new Error("VEOLUNO_HUB_URL moet https gebruiken.");
  url.searchParams.set("token", token);
  return url;
}
