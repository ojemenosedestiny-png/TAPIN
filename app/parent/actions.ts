"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

/** A parent chooses how alerts reach them. The database function only touches their own number. */
export async function setMyChannel(channel: "sms" | "whatsapp"): Promise<{ ok: boolean; error?: string }> {
  if (channel !== "sms" && channel !== "whatsapp") return { ok: false, error: "Invalid choice." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("parent_set_channel", { p_channel: channel });
  if (error) return { ok: false, error: "Couldn't save your choice. Sign in again and retry." };
  revalidatePath("/parent", "layout");
  return { ok: true };
}

/** A parent chooses a password, so next time they can sign in with their number and password instead of a code. */
export async function setMyPassword(_prev: { ok?: string; error?: string }, fd: FormData): Promise<{ ok?: string; error?: string }> {
  const password = String(fd.get("password") ?? "");
  const confirm = String(fd.get("confirm") ?? "");
  if (password.length < 8) return { error: "Use at least 8 characters." };
  if (password.length > 72) return { error: "That's too long." };
  if (password !== confirm) return { error: "The two passwords don't match." };
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user?.phone) return { error: "Sign in again and retry." };
  const { error } = await supabase.auth.updateUser({ password, data: { password_set: true } });
  if (error) return { error: error.message.includes("different") ? "Choose a password you haven't used before." : "Couldn't save your password. Try again." };
  revalidatePath("/parent", "layout");
  return { ok: "Saved. Next time, choose \u201cI have a password\u201d when you sign in." };
}
