/**
 * embed-policies.ts — seed script for policy documents and passages.
 *
 * Reads data/policies/company-{a,b}.json, then inserts one policy_document row
 * per document and one policy_passage row per rule, with embedding = NULL.
 *
 * Real embeddings are populated on the deployed Worker when add_policy_document
 * is called, or by running that tool against each document from Claude.
 *
 * Usage:
 *   COMPANY_A_ORG_ID=<id> COMPANY_B_ORG_ID=<id> npm run embed
 *
 * DATABASE_URL is read from .dev.vars automatically via --env-file=.dev.vars
 * (the npm script passes that flag to Node).
 */

import { neon } from "@neondatabase/serverless";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// ── Read config from env ──────────────────────────────────────────────────────

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .dev.vars.example to .dev.vars and fill it in.");
  process.exit(1);
}

// The org IDs for each company must be supplied at runtime so this script
// never hard-codes account-specific values into the repo.
const ORG_IDS: Record<string, string> = {
  "company-a": process.env.COMPANY_A_ORG_ID ?? "",
  "company-b": process.env.COMPANY_B_ORG_ID ?? "",
};

for (const [key, id] of Object.entries(ORG_IDS)) {
  if (!id) {
    console.error(`${key.toUpperCase().replace("-", "_")}_ORG_ID env var is not set.`);
    process.exit(1);
  }
}

// ── Types matching the policy JSON files ─────────────────────────────────────

interface PolicyDocument {
  name: string;
  rules: string[];
}

interface PolicyFile {
  org_id: string; // placeholder value in the JSON — the real ID comes from env
  documents: PolicyDocument[];
}

// ── Main ──────────────────────────────────────────────────────────────────────

const sql = neon(DATABASE_URL);
// Neon serverless uses fetch, which is available in Node 18+.

const dataDir = join(import.meta.dirname, "..", "data", "policies");

async function seedCompany(filename: string, orgId: string): Promise<void> {
  const raw = await readFile(join(dataDir, filename), "utf-8");
  const file: PolicyFile = JSON.parse(raw);

  console.log(`\nSeeding ${filename} → org_id = ${orgId}`);

  for (const doc of file.documents) {
    // Delete existing version so re-runs are idempotent.
    // The ON DELETE CASCADE on policy_passages means passages go with the doc.
    await sql`
      DELETE FROM policy_documents
      WHERE org_id = ${orgId} AND name = ${doc.name}
    `;

    // Insert the document header; capture the generated UUID.
    const [row] = await sql`
      INSERT INTO policy_documents (org_id, name)
      VALUES (${orgId}, ${doc.name})
      RETURNING id
    `;
    const documentId = (row as { id: string }).id;
    console.log(`  document "${doc.name}" → id ${documentId}`);

    // Insert one passage per rule, embedding = NULL.
    // The add_policy_document MCP tool (or a manual call) populates embeddings.
    for (let i = 0; i < doc.rules.length; i++) {
      await sql`
        INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
        VALUES (${orgId}, ${documentId}, ${i + 1}, ${doc.rules[i]}, NULL)
      `;
    }
    console.log(`    inserted ${doc.rules.length} passages (embedding = NULL)`);
  }
}

async function main(): Promise<void> {
  await seedCompany("company-a.json", ORG_IDS["company-a"]!);
  await seedCompany("company-b.json", ORG_IDS["company-b"]!);
  console.log("\nDone. Run add_policy_document from Claude to generate embeddings.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
