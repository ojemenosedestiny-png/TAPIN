/**
 * Makes a session in this browser for a login whose identity the server has already checked (a WhatsApp code, a
 * student's card): a one-time sign-in made and used here on the server. Nothing but the session cookie reaches the browser.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export async function startSessionFor(email: string): Promise<boolean> {
  const { data: link, error } = await createAdminClient().auth.admin.generateLink({ type: "magiclink", email });
  const hash = link?.properties?.hashed_token;
  if (error || !hash) {
    console.error("session link", error?.code ?? "no hash");
    return false;
  }
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" }); // whoever used this browser before
  const { error: vErr } = await supabase.auth.verifyOtp({ token_hash: hash, type: "magiclink" });
  if (vErr) console.error("session verify", vErr.code ?? vErr.status);
  return !vErr;
}
