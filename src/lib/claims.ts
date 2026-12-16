// Extract quantitative "claims" (value + unit) from document text. This is what
// lets Keystone notice that two documents assert different numbers for the same
// thing — the basis of heuristic conflict detection and conflict-aware answers.
const CLAIM =
  /(\d+(?:\.\d+)?)\s*(MPa|kPa|psi|kN|mm|cm|kg|%|hours?|hrs?|minutes?|min)\b/gi;

// Collapse unit spellings to a canonical key for grouping.
function normalizeUnit(u: string): string {
  const l = u.toLowerCase();
  if (l.startsWith("hour") || l.startsWith("hr")) return "hr";
  if (l.startsWith("min")) return "min";
  return l;
}

export interface Claim {
  value: number;
  unit: string;
  unitKey: string;
  raw: string;
  context: string;
  subject: string; // the rest of the clause the value sits in
}

export function extractClaims(text: string): Claim[] {
  const out: Claim[] = [];
  const re = new RegExp(CLAIM);
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = Math.max(0, m.index - 45);
    const context = text
      .slice(start, m.index + m[0].length + 15)
      .replace(/\s+/g, " ")
      .trim();
    out.push({
      value: parseFloat(m[1]),
      unit: m[2],
      unitKey: normalizeUnit(m[2]),
      raw: m[0].replace(/\s+/g, " "),
      context,
      subject: clauseAround(text, m.index, m[0].length),
    });
  }
  return out;
}

// The text on both sides of a value, up to the nearest clause end.
function clauseAround(text: string, at: number, length: number): string {
  const before = text.slice(Math.max(0, at - 120), at).split(/[.;]\s|\n/).pop() ?? "";
  const after = text.slice(at + length, at + length + 60).split(/[.;]\s|[.;]?\n/)[0];
  return `${before} ${after}`;
}

// Words that describe a requirement without saying what it applies to.
const GENERIC = new Set(
  ("the and for with per all any not than from are shall must should will minimum maximum " +
    "least most achieve provide provided unless noted otherwise note section drawing sheet " +
    "specification spec detail see refer type size thickness thick width height depth length " +
    "spacing strength rating rated value required day days hour hours minute minutes min max " +
    "mpa kpa psi").split(" "),
);

function subjectWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z]{3,}/g) ?? [])
    .map((w) => w.replace(/s$/, ""))
    .filter((w) => !GENERIC.has(w));
}

// Do two claims talk about the same thing? A 50 mm pipe and a 200 mm wall share
// a unit, not a subject. Values with no subject word at all are not compared.
// shortcut: exact words only, so "slab" and "floor plate" are missed; the LLM
// pass in conflicts.ts covers those when a key is set.
export function sameSubject(a: Claim, b: Claim): boolean {
  const words = new Set(subjectWords(a.subject));
  return subjectWords(b.subject).some((w) => words.has(w));
}

export function inferTopic(unitKey: string, context: string): string {
  const c = context.toLowerCase();
  if (unitKey === "mpa" || c.includes("concrete") || c.includes("strength"))
    return "Concrete compressive strength";
  if ((unitKey === "hr" || unitKey === "min") && (c.includes("fire") || c.includes("rating")))
    return "Fire-resistance rating";
  if (unitKey === "mm" && c.includes("slump")) return "Concrete slump";
  if (unitKey === "kg" || c.includes("load")) return "Load / weight";
  if (c.includes("anchor") || c.includes("bolt")) return "Anchor / bolt layout";
  return `${unitKey.toUpperCase()} specification`;
}
