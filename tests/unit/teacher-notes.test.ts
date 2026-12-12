import { describe, expect, it } from "vitest";
import { decidedText, draftPrompt, parentText, queuedReply, resolveDraft, rosterText, tidyMessage, typedNote, type RosterChild } from "@/lib/teacher-notes";
import { parseInbound } from "@/lib/whatsapp-assistant";

const roster: RosterChild[] = [
  { id: "a", first: "Ada", last: "Obi", className: "JSS1" },
  { id: "b", first: "Tobi", last: "Ade", className: "JSS1" },
  { id: "c", first: "Tobi", last: "Bello", className: "JSS2" },
];

describe("typedNote", () => {
  it("takes the text after 'Note'", () => {
    expect(typedNote("Note: Ada read beautifully today")).toBe("Ada read beautifully today");
    expect(typedNote("note - Tobi forgot his PE kit")).toBe("Tobi forgot his PE kit");
  });
  it("ignores other messages", () => {
    expect(typedNote("notebook for Ada?")).toBeNull();
    expect(typedNote("Hello")).toBeNull();
    expect(typedNote("Note")).toBeNull();
  });
});

describe("roster and prompt", () => {
  it("uses short references, not ids", () => {
    expect(rosterText(roster)).toBe("R1: Ada Obi (JSS1)\nR2: Tobi Ade (JSS1)\nR3: Tobi Bello (JSS2)");
    const p = draftPrompt({ roster, transcript: "Ada did well", teacher: "Grace Ade" });
    expect(p).toContain("R1: Ada Obi (JSS1)");
    expect(p).not.toContain('"a"');
  });
});

describe("resolveDraft", () => {
  it("maps references back to children and drops unknown or repeated ones", () => {
    const out = resolveDraft({ notes: [
      { ref: "R1", message: "Ada  read\nbeautifully." }, { ref: "R9", message: "?" }, { ref: "r1", message: "again" }, { ref: "R3", message: " " },
    ], question: null }, roster);
    expect(out).toEqual([{ child: roster[0], message: "Ada read beautifully." }]);
  });
});

describe("texts", () => {
  it("tidies messages into one paragraph", () => {
    expect(tidyMessage(" a\n\n b    c ")).toBe("a b c");
    expect(tidyMessage("x".repeat(700))).toHaveLength(600);
  });
  it("what parents and teachers read", () => {
    expect(parentText({ school: "Greenfield", teacher: "Mrs Ade", first: "Ada", message: "Ada read beautifully today." }))
      .toBe("Greenfield: a note from Mrs Ade about Ada. Ada read beautifully today.");
    expect(queuedReply([{ first: "Ada", message: "Hi." }])).toContain("This draft is with the school office for approval before it goes to the parents");
    expect(decidedText({ first: "Ada", sent: false, reason: "Let's talk first" })).toBe("The office didn't send your note about Ada: Let's talk first");
  });
});

describe("parseInbound voice notes", () => {
  it("reads a Meta audio message", () => {
    const body = { entry: [{ changes: [{ value: { messages: [{ from: "2348012345678", id: "wamid.1", type: "audio", audio: { id: "MEDIA1", mime_type: "audio/ogg; codecs=opus", voice: true } }] } }] }] };
    expect(parseInbound(body)).toEqual([{ phone: "2348012345678", text: "", id: "wamid.1", audio: { id: "MEDIA1", mime: "audio/ogg; codecs=opus" } }]);
  });
});
