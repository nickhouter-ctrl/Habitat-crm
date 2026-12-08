import { NextResponse } from "next/server";

import { requireModuleRead } from "@/lib/auth/guards";
import { signVeolunoSsoToken, veolunoSsoUrl } from "@/lib/veoluno-sso";

// Elk verzoek een vers token: nooit cachen of vooraf renderen.
export const dynamic = "force-dynamic";

/**
 * Zijbalkknop "VEOLUNO": stuurt de ingelogde medewerker door naar de Supplier
 * Hub. De proxy controleert al de rol; deze guard leest hem nogmaals vers uit de
 * database, zoals elke route in het CRM.
 */
export async function GET() {
  const toegang = await requireModuleRead("veoluno");
  const hubUrl = process.env.VEOLUNO_HUB_URL;
  const secret = process.env.VEOLUNO_HUB_SSO_SECRET;
  if (!hubUrl || !secret) {
    return new NextResponse("De koppeling met VEOLUNO is nog niet ingesteld (VEOLUNO_HUB_URL / VEOLUNO_HUB_SSO_SECRET).", { status: 503 });
  }
  if (!toegang.email) return new NextResponse("Je account heeft geen e-mailadres.", { status: 400 });

  const token = signVeolunoSsoToken({ email: toegang.email, name: toegang.name }, secret);
  const res = NextResponse.redirect(veolunoSsoUrl(hubUrl, token), 303);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}
