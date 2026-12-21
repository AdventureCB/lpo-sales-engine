/**
 * Call classification heuristic, validated against a week of real transcripts
 * (see docs/FRAMEWORK.md) and re-tuned 12/21 against 90 days of calls that
 * had been labelled "conversation" (Kyle: screeners and voicemails were being
 * counted as contacts). We store the classification only — never transcript
 * text in this module (transcripts have contained spoken credit-card numbers).
 *
 * Rules:
 *  - A contact utterance that contains a voicemail / call-screener phrase is a
 *    MACHINE line. Everything the contact says up to and including the last
 *    machine line is ignored — a screener ("record your name… I'll see if this
 *    person is available… please stay on the line") or a greeting ("Paul
 *    Swayze. Leave a message. …press 5.") is a monologue, however the
 *    transcriber splits it.
 *  - Conversation = the rep spoke AND, after any machine lines, the contact
 *    has ≥2 utterances totalling ≥4 words that aren't a bare acknowledgement
 *    ("Thanks, Jackson." is the screener confirming the name).
 *  - Otherwise: a screener phrase → "screening"; a voicemail phrase →
 *    "voicemail"; nothing recognisable → "screening" (short/garbled pickups).
 *  - A rep who dropped a voicemail (disposition vm_dropped) was on a machine,
 *    whatever the transcript looks like.
 */

const VM_PHRASES = [
  "voice mail",
  "voicemail",
  "mailbox",
  "record your message",
  "leave a message",
  "leave your message",
  "leave me a message",
  "please leave",
  "can't take your call",
  "cannot take your call",
  "can not take your call",
  "unable to take your call",
  "not able to take",
  "at the tone",
  "after the tone",
  "at the beep",
  "after the beep",
  "is not available",
  "not available right now",
  "unavailable",
  "press pound",
  "press one",
  "press 1",
  "press 5",
  "press five",
  "more options",
  "callback number",
  "call back number",
  "when you've finished",
  "when you have finished",
  "when you are finished",
  "hang up",
  "forwarded",
  "you have reached",
  "you've reached",
  "has not set up",
  "not set up",
  "google voice",
  "youmail",
  "subscriber",
  "will return your call",
  "return your call",
  "is busy",
  "trying to reach",
  "automated voice",
  "messaging system",
];

const SCREENER_PHRASES = [
  "please stay on the line",
  "record your name",
  "if you record your",
  "reason for calling",
  "i'll see if",
  "see if this person",
  "this person is available",
  "call screening",
  "screening",
  "say your name",
  "who's calling and",
  "why you're calling",
  "say why",
];

// "Thanks, Jackson." / "Thank you." / a single echoed word — the screener
// acknowledging the name, or line noise. Not evidence of a person.
const ACK_RE = /^(?:(?:thanks|thank you|ok|okay|yes|yeah|hello|hi|hey)\b[\s,.!?]*(?:[a-z'-]+[.!?]*)?|[a-z'-]+[.!?]*)$/i;

export type CallClassification = "conversation" | "voicemail" | "no_answer" | "screening";

export interface Utterance {
  speaker: "rep" | "contact";
  text: string;
}

export interface ClassifyContext {
  /** Rep's disposition, when already known (vm_dropped means a machine answered). */
  disposition?: string | null;
}

const has = (text: string, phrases: string[]) => {
  const t = text.toLowerCase();
  return phrases.some((p) => t.includes(p));
};
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

export function classifyTranscript(utterances: Utterance[], ctx: ClassifyContext = {}): CallClassification {
  const repSpoke = utterances.some((u) => u.speaker === "rep" && u.text.trim().length > 0);
  const contact = utterances.map((u, i) => ({ ...u, i })).filter((u) => u.speaker === "contact" && u.text.trim().length > 0);
  // Machines talk at the START of a call (greeting → screener → tone). A
  // phrase that shows up deep into a real conversation ("I'll get back to
  // you", "hang up") is a person — so only lines before the rep's third turn
  // can be machine lines. (A 7-minute real call flipped to voicemail without
  // this, 12/21.)
  const repTurns = utterances.map((u, i) => ({ ...u, i })).filter((u) => u.speaker === "rep" && u.text.trim().length > 0);
  const earlyLimit = repTurns.length >= 3 ? repTurns[2].i : Number.POSITIVE_INFINITY;
  const machine = contact.filter((u) => u.i < earlyLimit && (has(u.text, VM_PHRASES) || has(u.text, SCREENER_PHRASES)));
  const lastMachine = machine.length ? machine[machine.length - 1].i : -1;
  const sawScreener = machine.some((u) => has(u.text, SCREENER_PHRASES));

  // What the contact said AFTER the machine stopped talking (all of it when no machine spoke).
  const human = contact.filter((u) => u.i > lastMachine && !(lastMachine >= 0 && ACK_RE.test(u.text.trim())));
  const humanWords = human.reduce((n, u) => n + words(u.text), 0);
  const isConversation = repSpoke && human.length >= 2 && humanWords >= 4;

  if (ctx.disposition === "vm_dropped") return "voicemail"; // the rep left a message — a machine answered
  if (isConversation) return "conversation";
  if (sawScreener) return "screening";
  if (machine.length) return "voicemail";
  return "screening";
}
