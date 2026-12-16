import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { db } from "@/lib/db";
import { ingestDocument } from "@/server/services/ingest";
import { reviseDocument } from "@/server/services/revise";
import { detectConflicts } from "@/server/services/conflicts";

const RUN = !!process.env.DATABASE_URL;
const SLUG = "vitest-status-" + Math.random().toString(36).slice(2, 8);

describe.skipIf(!RUN)("conflict decisions and atomic writes", () => {
  let projectId = "";
  let specId = "";

  beforeAll(async () => {
    const org = await db.organization.create({
      data: { name: "Status Org", slug: SLUG },
    });
    const project = await db.project.create({
      data: { orgId: org.id, name: "Test", code: "T1" },
    });
    projectId = project.id;
  });

  beforeEach(async () => {
    await db.document.deleteMany({ where: { projectId } });
    const spec = await ingestDocument({
      projectId,
      code: "03 30 00",
      title: "Concrete",
      discipline: "SPEC",
      revision: "C",
      rawText: "Concrete shall achieve 30 MPa. See S-201.",
    });
    specId = spec.id;
    await ingestDocument({
      projectId,
      code: "S-201",
      title: "Foundation",
      discipline: "STRUCT",
      revision: "A",
      rawText: "Concrete strength 25 MPa per Section 03 30 00.",
    });
    await detectConflicts(projectId);
  });

  afterAll(async () => {
    await db.organization.deleteMany({ where: { slug: SLUG } });
    await db.$disconnect();
  });

  const all = () => db.conflict.findMany({ where: { projectId } });

  it.each(["DISMISSED", "RESOLVED"] as const)(
    "keeps a %s conflict closed after an unrelated revision",
    async (status) => {
      const [c] = await all();
      await db.conflict.update({ where: { id: c.id }, data: { status } });

      const r = await reviseDocument(
        specId,
        "Concrete shall achieve 30 MPa. Cure for seven days. See S-201.",
      );

      const after = await all();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ id: c.id, status });
      expect(r.conflicts).toBe(0);
    },
  );

  it("opens a new conflict when the values change", async () => {
    const [c] = await all();
    await db.conflict.update({ where: { id: c.id }, data: { status: "DISMISSED" } });

    const r = await reviseDocument(specId, "Concrete shall achieve 40 MPa. See S-201.");

    const after = await all();
    expect(after).toHaveLength(1);
    expect(after[0].status).toBe("OPEN");
    expect(r.conflicts).toBe(1);
  });

  it("removes a conflict once the documents agree", async () => {
    await reviseDocument(specId, "Concrete shall achieve 25 MPa. See S-201.");
    expect(await all()).toHaveLength(0);
  });

  it("leaves the old revision intact when a write fails halfway", async () => {
    const snapshot = () =>
      db.document.findUnique({
        where: { id: specId },
        select: {
          rawText: true,
          revision: true,
          refsOut: { select: { id: true } },
          chunks: { select: { id: true } },
        },
      });
    const before = await snapshot();

    // Force the last write (the chunks) to fail after the earlier ones ran.
    await db.$executeRawUnsafe(
      `ALTER TABLE "DocumentChunk" ADD CONSTRAINT test_boom CHECK (content NOT LIKE '%BOOM%') NOT VALID`,
    );
    try {
      await expect(reviseDocument(specId, "BOOM. See S-201.")).rejects.toThrow();
    } finally {
      await db.$executeRawUnsafe(
        `ALTER TABLE "DocumentChunk" DROP CONSTRAINT test_boom`,
      );
    }
    expect(await snapshot()).toEqual(before);
  });
});
