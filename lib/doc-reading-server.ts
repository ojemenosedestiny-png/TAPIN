/**
 * Server only: sends an uploaded document to Claude and returns the structured reading.
 * Env: ANTHROPIC_API_KEY. Without it, reading is off and the button doesn't show.
 * Neither the document nor Claude's answer is ever logged; only error kinds are.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { BetaContentBlockParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { z } from "zod";
import type { createAdminClient } from "@/lib/supabase/admin";
import { DOC_BUCKET } from "@/lib/class-documents-server";
import { MAX_READ_IMAGE_BYTES, READ_SYSTEM } from "@/lib/doc-reading";

type Db = ReturnType<typeof createAdminClient>;
export const READ_MODEL = "claude-opus-5-5";
export const readingReady = () => !!process.env.ANTHROPIC_API_KEY?.trim();

let client: Anthropic | null = null;

type Source = { path: string; mime: string; size_bytes: number };

/** The document's bytes as the content block Claude reads, or why it can't be read. */
async function contentBlock(db: Db, doc: Source): Promise<BetaContentBlockParam | string> {
  if (doc.mime.startsWith("image/") && doc.size_bytes > MAX_READ_IMAGE_BYTES) {
    return "This photo is too large to read (over 5 MB). Upload a smaller photo or a PDF, then try again.";
  }
  const { data, error } = await db.storage.from(DOC_BUCKET).download(doc.path);
  if (error || !data) return "Couldn't open the file. Please try again.";
  const b64 = Buffer.from(await data.arrayBuffer()).toString("base64");
  if (doc.mime === "application/pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } };
  if (doc.mime === "image/jpeg" || doc.mime === "image/png" || doc.mime === "image/webp") {
    return { type: "image", source: { type: "base64", media_type: doc.mime, data: b64 } };
  }
  return "Only PDFs and photos can be read.";
}

/** Claude's reading of the document in the given shape, or a plain message saying why there isn't one. */
export async function readDocument<T extends z.ZodType>(db: Db, doc: Source, schema: T, prompt: string): Promise<{ ok: true; value: z.infer<T> } | { ok: false; error: string }> {
  if (!readingReady()) return { ok: false, error: "Reading isn't set up yet. Contact TapIn support." };
  const block = await contentBlock(db, doc);
  if (typeof block === "string") return { ok: false, error: block };
  client ??= new Anthropic();
  try {
    const res = await client.beta.messages.parse({
      model: READ_MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: READ_SYSTEM,
      output_config: { effort: "medium", format: betaZodOutputFormat(schema) },
      messages: [{ role: "user", content: [block, { type: "text", text: prompt }] }],
    });
    if (res.stop_reason === "refusal") return { ok: false, error: "This document couldn't be read. Fill it in by hand or from Excel instead." };
    if (res.stop_reason === "max_tokens" || !res.parsed_output) return { ok: false, error: "The document is too long to read in one go. Upload a shorter part of it." };
    return { ok: true, value: res.parsed_output as z.infer<T> };
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) { console.error("[read doc] Claude rate limit"); return { ok: false, error: "Reading is busy. Try again in a minute." }; }
    if (e instanceof Anthropic.AuthenticationError) { console.error("[read doc] ANTHROPIC_API_KEY was refused"); return { ok: false, error: "Reading isn't set up correctly. Contact TapIn support." }; }
    if (e instanceof Anthropic.APIError) {
      console.error(`[read doc] Claude error ${e.status}`);
      return { ok: false, error: e.status === 400 || e.status === 413 ? "This file couldn't be read (it may be too long or damaged). Try a shorter PDF or a clear photo." : "Couldn't read it this time. Please try again." };
    }
    console.error("[read doc] failed", (e as Error).name);
    return { ok: false, error: "Couldn't read it this time. Please try again." };
  }
}
