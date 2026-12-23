# Keystone

One building document says the concrete must be 30 MPa. Another says 25. Keystone finds such conflicts before the concrete is poured.

![A changed document and every document it affects](docs/screenshots/03-impact-graph.png)

[Live demo](https://keystone-app-two.vercel.app)

## What it does

- **Answers with the conflict.** Ask a question. If two documents disagree, you see both values and both sources.
- **Shows what a change affects.** Change one drawing, and the map marks each document that refers to it.
- **Reads building models.** Upload an IFC file and get counts, lengths, areas and volumes.
- **Keeps teams apart.** Five roles decide who can see and change what.

![Two sources that disagree on concrete strength](docs/screenshots/04-conflict-ask.png)

This works because building documents use fixed codes, such as `03 30 00` or `S-201`. The program follows those codes and does not guess.

## Run it

You need Node.js and Docker. No API key is needed.

```bash
git clone https://github.com/rajmodi262/keystone.git
cd keystone
npm install
cp .env.example .env
npm run db:up && npm run db:migrate && npm run db:seed
npm run dev
```

The sign-in for the demo is in the [full description](docs/FULL_README.md). 68 tests run on every change.

## Built with

TypeScript, Next.js, tRPC, Prisma, PostgreSQL with pgvector, Docker.

## Data model

The main tables, from [`prisma/schema.prisma`](prisma/schema.prisma).

```mermaid
erDiagram
  Organization ||--o{ Membership : has
  User ||--o{ Membership : has
  Organization ||--o{ Project : has
  Project ||--o{ Document : has
  Document ||--o{ DocumentChunk : has
  Document ||--o{ Reference : has
  Project ||--o{ Reference : has
  Project ||--o{ Rfi : has
  Document ||--o{ Conflict : has
  Project ||--o{ Conflict : has
  User {
    string id
    string name
    string email
    datetime emailVerified
    string image
  }
  Organization {
    string id
    string name
    string slug
    datetime createdAt
  }
  Membership {
    string id
    string userId
    string orgId
  }
  Project {
    string id
    string orgId
    string name
    string code
    datetime createdAt
  }
  Document {
    string id
    string projectId
    string code
    string title
    string revision
  }
  DocumentChunk {
    string id
    string documentId
    int idx
    string content
  }
  Reference {
    string id
    string projectId
    string fromDocId
    string toCode
    string toDocId
  }
  Rfi {
    string id
    string projectId
    int number
    string question
    string answer
  }
  Conflict {
    string id
    string projectId
    string topic
    string question
    string docAId
  }
```

## Limits

- It was tried on a small demo project only, with a conflict planted on purpose.
- Without a language model it compares values only in the same unit, and only between documents that name each other. It does not convert units (2 hours and 90 minutes are not compared) and it can raise false alarms.
- The advice on which document governs also compares revision letters of different documents. Check it by hand.
- A question can return a conflict on another subject if both documents are among the best matches.
- It does not understand drawings as pictures.
- Prices and a comparison of two model versions are not covered.

Licence: [MIT](LICENSE)
