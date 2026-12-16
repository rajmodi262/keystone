import type { Discipline, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { embed, toVectorLiteral } from "@/lib/ai";
import { chunkText } from "@/lib/chunk";
import { extractRefs } from "@/lib/refs";

export interface IngestInput {
  projectId: string;
  code: string;
  title: string;
  discipline: Discipline;
  revision?: string;
  rawText: string;
  fileName?: string;
}

// Everything is written in one transaction, so a failure leaves no half-indexed
// document. The default 5 s is too short for a long document on a remote database.
export const WRITE_TX = { timeout: 30_000 };

// Embeddings may come from a remote API, so compute them before the transaction.
export async function embedText(rawText: string) {
  const chunks = chunkText(rawText);
  return { chunks, vectors: chunks.length ? await embed(chunks) : [] };
}

// Write a document's outgoing graph edges and its embedded chunks.
export async function writeIndex(
  tx: Prisma.TransactionClient,
  doc: { id: string; projectId: string; code: string; rawText: string },
  { chunks, vectors }: Awaited<ReturnType<typeof embedText>>,
) {
  // 1) Outgoing references -> graph edges (resolve to existing docs by code).
  const codes = extractRefs(doc.rawText, doc.code);
  if (codes.length) {
    const targets = await tx.document.findMany({
      where: { projectId: doc.projectId, code: { in: codes } },
      select: { id: true, code: true },
    });
    const byCode = new Map(targets.map((t) => [t.code.toUpperCase(), t.id]));
    await tx.reference.createMany({
      data: codes.map((c) => ({
        projectId: doc.projectId,
        fromDocId: doc.id,
        toCode: c,
        toDocId: byCode.get(c.toUpperCase()) ?? null,
      })),
    });
  }

  // 2) Chunks, then their vectors (pgvector via raw SQL) in a single statement.
  if (chunks.length) {
    const rows = await tx.documentChunk.createManyAndReturn({
      data: chunks.map((content, idx) => ({ documentId: doc.id, idx, content })),
      select: { id: true, idx: true },
    });
    const ids = rows.map((r) => r.id);
    const literals = rows.map((r) => toVectorLiteral(vectors[r.idx]));
    await tx.$executeRaw`
      UPDATE "DocumentChunk" c SET embedding = v.embedding::vector
      FROM unnest(${ids}::text[], ${literals}::text[]) AS v(id, embedding)
      WHERE c.id = v.id`;
  }

  return { chunks: chunks.length, refs: codes.length };
}

// Create a document, wire it into the project dependency graph, and embed it.
export async function ingestDocument(input: IngestInput) {
  const embedded = await embedText(input.rawText);

  return db.$transaction(async (tx) => {
    const doc = await tx.document.create({
      data: {
        projectId: input.projectId,
        code: input.code,
        title: input.title,
        discipline: input.discipline,
        revision: input.revision ?? "A",
        rawText: input.rawText,
        fileName: input.fileName,
      },
      select: { id: true },
    });

    const written = await writeIndex(tx, { ...input, id: doc.id }, embedded);

    // Back-resolve: edges from earlier docs that pointed at THIS doc's code.
    await tx.reference.updateMany({
      where: {
        projectId: input.projectId,
        toDocId: null,
        toCode: { equals: input.code, mode: "insensitive" },
      },
      data: { toDocId: doc.id },
    });

    return { id: doc.id, ...written };
  }, WRITE_TX);
}
