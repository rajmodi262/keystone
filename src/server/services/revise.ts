import { db } from "@/lib/db";
import { detectConflicts } from "./conflicts";
import { embedText, writeIndex, WRITE_TX } from "./ingest";

function bumpRevision(rev: string): string {
  if (/^[A-Za-z]$/.test(rev)) {
    return String.fromCharCode(rev.toUpperCase().charCodeAt(0) + 1);
  }
  const n = parseInt(rev, 10);
  if (!Number.isNaN(n)) return String(n + 1);
  return rev;
}

// Revise an existing document in place: replace its text, re-derive its graph
// edges + embeddings, recompute conflicts, and return the downstream blast
// radius (every doc that transitively references this one).
export async function reviseDocument(
  documentId: string,
  rawText: string,
  revision?: string,
) {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { id: true, projectId: true, code: true, revision: true },
  });
  if (!doc) throw new Error("Document not found");

  const newRevision = revision?.trim() || bumpRevision(doc.revision);

  const embedded = await embedText(rawText);

  // Replace the text and everything derived from it, or nothing at all.
  await db.$transaction(async (tx) => {
    await tx.documentChunk.deleteMany({ where: { documentId } });
    await tx.reference.deleteMany({ where: { fromDocId: documentId } });
    await tx.document.update({
      where: { id: documentId },
      data: { rawText, revision: newRevision },
    });
    await writeIndex(tx, { ...doc, rawText }, embedded);
  }, WRITE_TX);

  const conflicts = await detectConflicts(doc.projectId);

  // Blast radius: reverse-BFS from this document over resolved references.
  const edges = await db.reference.findMany({
    where: { projectId: doc.projectId, toDocId: { not: null } },
    select: { fromDocId: true, toDocId: true },
  });
  const revAdj = new Map<string, string[]>();
  for (const e of edges) {
    if (!e.toDocId) continue;
    const arr = revAdj.get(e.toDocId) ?? [];
    arr.push(e.fromDocId);
    revAdj.set(e.toDocId, arr);
  }
  const affected = new Set<string>();
  const seen = new Set<string>([documentId]);
  let layer = [documentId];
  while (layer.length) {
    const next: string[] = [];
    for (const p of layer) {
      for (const c of revAdj.get(p) ?? []) {
        if (!seen.has(c)) {
          seen.add(c);
          affected.add(c);
          next.push(c);
        }
      }
    }
    layer = next;
  }

  return {
    documentId,
    code: doc.code,
    revision: newRevision,
    affected: Array.from(affected),
    affectedCount: affected.size,
    conflicts: conflicts.length,
  };
}
