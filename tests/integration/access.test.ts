import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Role } from "@prisma/client";
import { db } from "@/lib/db";
import { appRouter } from "@/server/routers/_app";
import { ingestDocument } from "@/server/services/ingest";
import { detectConflicts } from "@/server/services/conflicts";

const RUN = !!process.env.DATABASE_URL;
const SLUG = "vitest-access-" + Math.random().toString(36).slice(2, 8);

// Calls the real API as a given user, or signed out.
const as = (userId?: string) =>
  appRouter.createCaller({
    db,
    session: userId ? { user: { id: userId }, expires: "2099-01-01" } : null,
  } as Parameters<typeof appRouter.createCaller>[0]);

describe.skipIf(!RUN)("who can do what", () => {
  const users: Record<string, string> = {};
  let orgId = "";
  let projectId = "";
  let documentId = "";
  let conflictId = "";

  beforeAll(async () => {
    const org = await db.organization.create({ data: { name: "Access", slug: SLUG } });
    orgId = org.id;
    for (const role of ["OWNER", "ENGINEER", "CLIENT"] as Role[]) {
      const u = await db.user.create({
        data: {
          email: `${role}@${SLUG}.test`,
          memberships: { create: { orgId, role } },
        },
      });
      users[role] = u.id;
    }
    users.OUTSIDER = (await db.user.create({ data: { email: `out@${SLUG}.test` } })).id;

    projectId = (
      await db.project.create({ data: { orgId, name: "Access", code: "A1" } })
    ).id;
    const base = { projectId, title: "Concrete" };
    documentId = (
      await ingestDocument({
        ...base,
        code: "03 30 00",
        discipline: "SPEC",
        rawText: "Concrete shall achieve 30 MPa. See S-201.",
      })
    ).id;
    await ingestDocument({
      ...base,
      code: "S-201",
      discipline: "STRUCT",
      rawText: "Concrete strength 25 MPa per Section 03 30 00.",
    });
    conflictId = (await detectConflicts(projectId))[0].id;
  });

  afterAll(async () => {
    await db.organization.deleteMany({ where: { slug: SLUG } });
    await db.user.deleteMany({ where: { email: { endsWith: `@${SLUG}.test` } } });
    await db.$disconnect();
  });

  const reads = {
    "list documents": (id?: string) => as(id).documents.list({ projectId }),
    "read a document": (id?: string) => as(id).documents.get({ documentId }),
    "see the graph": (id?: string) => as(id).documents.graph({ projectId }),
    "list conflicts": (id?: string) => as(id).conflicts.list({ projectId }),
    "list members": (id?: string) => as(id).members.list({ orgId }),
  };
  const writes = {
    "revise a document": (id?: string) =>
      as(id).documents.revise({ documentId, rawText: "Concrete 30 MPa. See S-201." }),
    "close a conflict": (id?: string) =>
      as(id).conflicts.setStatus({ conflictId, status: "DISMISSED" }),
    "raise an RFI": (id?: string) => as(id).rfi.create({ projectId, question: "Which governs?" }),
  };

  for (const [name, call] of Object.entries({ ...reads, ...writes })) {
    it(`a signed-out visitor cannot ${name}`, async () => {
      await expect(call()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });
    it(`someone outside the organization cannot ${name}`, async () => {
      await expect(call(users.OUTSIDER)).rejects.toMatchObject({ code: "FORBIDDEN" });
    });
  }
  for (const [name, call] of Object.entries(reads)) {
    it(`a client can ${name}`, async () => {
      await expect(call(users.CLIENT)).resolves.toBeTruthy();
    });
  }
  for (const [name, call] of Object.entries(writes)) {
    it(`a client cannot ${name}, an engineer can`, async () => {
      await expect(call(users.CLIENT)).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(call(users.ENGINEER)).resolves.toBeTruthy();
    });
  }

  it("only an owner can change roles", async () => {
    const change = (id: string) =>
      as(id).members.setRole({ orgId, userId: users.CLIENT, role: "CLIENT" });
    await expect(change(users.ENGINEER)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(change(users.OWNER)).resolves.toEqual({ ok: true });
  });

  it("an owner cannot lock themselves out", async () => {
    const owner = as(users.OWNER).members;
    await expect(
      owner.setRole({ orgId, userId: users.OWNER, role: "CLIENT" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(owner.remove({ orgId, userId: users.OWNER })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});
