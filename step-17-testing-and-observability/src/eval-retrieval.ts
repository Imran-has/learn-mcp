/**
 * eval-retrieval.ts — offline retrieval evaluation for search_sales_policy.
 *
 * Reads evals/retrieval.json, runs the same vector-search SQL as the
 * search_sales_policy tool (with the deterministic test embedder), and
 * reports how many questions are found in the top-3 results and how many
 * abstention cases are correctly refused.
 *
 * Usage:
 *   npm run eval:retrieval
 *
 * Required env vars (read from .dev.vars via --env-file):
 *   DATABASE_URL          — Neon connection string
 *   TEST_EMBEDDER         — must be "deterministic" (enforced below)
 *   COMPANY_A_ORG_ID      — org_id for company-a in the database
 *   COMPANY_B_ORG_ID      — org_id for company-b in the database
 */

import { neon } from "@neondatabase/serverless";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// ── Env validation ────────────────────────────────────────────────────────────

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error("DATABASE_URL is not set. Copy .dev.vars.example to .dev.vars and fill in the value.");
  process.exit(1);
}

// Force the deterministic embedder so the eval never touches the real AI binding.
// The embed function reads TEST_EMBEDDER from env.TEST_EMBEDDER (the Worker Env
// object), which we shim below — but we also enforce it here to avoid confusion.
if (process.env.TEST_EMBEDDER !== "deterministic") {
  console.error("Set TEST_EMBEDDER=deterministic in .dev.vars before running evals.");
  process.exit(1);
}

const ORG_IDS: Record<string, string> = {
  a: process.env.COMPANY_A_ORG_ID ?? "",
  b: process.env.COMPANY_B_ORG_ID ?? "",
};

for (const [key, id] of Object.entries(ORG_IDS)) {
  if (!id) {
    console.error(`COMPANY_${key.toUpperCase()}_ORG_ID is not set in .dev.vars.`);
    process.exit(1);
  }
}

// ── Shim: minimal Env object for the embed() function ────────────────────────
// embed() expects an object with TEST_EMBEDDER (and AI, which is not called
// when TEST_EMBEDDER = "deterministic").

import type { Env } from "./index.js";

const fakeEnv: Pick<Env, "TEST_EMBEDDER"> = {
  TEST_EMBEDDER: "deterministic",
};

// ── Imports ───────────────────────────────────────────────────────────────────

import { embed } from "./embed.js";

// ── Types ─────────────────────────────────────────────────────────────────────

interface EvalQuestion {
  company: string;
  question: string;
  expected_document: string | null;
  expected_line: number | null;
  abstain: boolean;
}

interface EvalFile {
  questions: EvalQuestion[];
}

interface PassageRow {
  document_name: string;
  line: number;
  content: string;
  similarity: number;
}

// ── Constants matching the search_sales_policy tool ───────────────────────────

/** Minimum similarity score to return a result instead of abstaining. */
const THRESHOLD = 0.5;

/** Maximum passages returned per query. */
const TOP_K = 3;

// ── Core search logic ─────────────────────────────────────────────────────────

/**
 * Run the same vector search as the search_sales_policy MCP tool.
 * Returns the top-K passages for the given question and org, or an empty
 * array when the best match falls below the abstain threshold.
 *
 * We join policy_documents here (the MCP tool returns document_id; the eval
 * needs the human-readable document name to compare against expected_document).
 */
async function searchPolicy(
  sql: ReturnType<typeof neon<false, false>>,
  question: string,
  orgId: string,
): Promise<{ abstained: boolean; passages: PassageRow[] }> {
  const vector = await embed(question, fakeEnv as Env);
  const vectorLiteral = `[${vector.join(",")}]`;

  const rows = await sql`
    SELECT
      pd.name  AS document_name,
      pp.line,
      pp.content,
      1 - (pp.embedding <=> ${vectorLiteral}::vector) AS similarity
    FROM policy_passages pp
    JOIN policy_documents pd ON pd.id = pp.document_id
    WHERE pp.org_id = ${orgId}
      AND pp.embedding IS NOT NULL
    ORDER BY pp.embedding <=> ${vectorLiteral}::vector
    LIMIT ${TOP_K}
  ` as unknown as PassageRow[];

  if (rows.length === 0 || rows[0]!.similarity < THRESHOLD) {
    return { abstained: true, passages: [] };
  }

  return { abstained: false, passages: rows };
}

// ── Evaluation runner ─────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const evalsPath = join(import.meta.dirname, "..", "evals", "retrieval.json");
  const raw = await readFile(evalsPath, "utf-8");
  const evalFile: EvalFile = JSON.parse(raw);
  const questions = evalFile.questions;

  const sql = neon<false, false>(DATABASE_URL!);

  console.log(`\nRunning ${questions.length} retrieval eval questions…\n`);
  console.log("─".repeat(72));

  let foundInTopThree = 0;
  let correctAbstentions = 0;
  const failures: string[] = [];

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i]!;
    const orgId = ORG_IDS[q.company]!;
    const label = `Q${i + 1} [company-${q.company}]`;

    const { abstained, passages } = await searchPolicy(sql, q.question, orgId);

    if (q.abstain) {
      // This question should not be answered — the policy does not cover it.
      if (abstained) {
        correctAbstentions++;
        console.log(`PASS  ${label}  (correctly abstained)`);
      } else {
        const topDoc = passages[0]?.document_name ?? "unknown";
        const reason = `expected abstain but got result from '${topDoc}'`;
        failures.push(`${label}: ${reason}`);
        console.log(`FAIL  ${label}  ${reason}`);
      }
    } else {
      // This question should be answered — the expected document and line must
      // appear somewhere in the top-K results.
      const hit = passages.some(
        (p) =>
          p.document_name === q.expected_document &&
          p.line === q.expected_line,
      );

      if (hit) {
        foundInTopThree++;
        const best = passages[0]!;
        console.log(
          `PASS  ${label}  doc='${best.document_name}' line=${best.line} sim=${Number(best.similarity).toFixed(3)}`,
        );
      } else if (abstained) {
        const reason = `abstained unexpectedly (expected '${q.expected_document}' line ${q.expected_line})`;
        failures.push(`${label}: ${reason}`);
        console.log(`FAIL  ${label}  ${reason}`);
      } else {
        const best = passages[0]!;
        const reason = `expected '${q.expected_document}' line ${q.expected_line}, got '${best.document_name}' line ${best.line}`;
        failures.push(`${label}: ${reason}`);
        console.log(`FAIL  ${label}  ${reason}`);
      }
    }
  }

  // ── Summary ───────────────────────────────────────────────────────────────

  const totalAnswerable = questions.filter((q) => !q.abstain).length;
  const totalAbstain = questions.filter((q) => q.abstain).length;

  console.log("\n" + "─".repeat(72));
  console.log(`Found in top-${TOP_K}:   ${foundInTopThree} / ${totalAnswerable}`);
  console.log(`Correct abstentions: ${correctAbstentions} / ${totalAbstain}`);

  if (failures.length > 0) {
    console.log("\nFailures:");
    for (const f of failures) console.log("  •", f);
  }

  // ── Pass/fail thresholds ──────────────────────────────────────────────────

  const REQUIRED_FOUND = 10;    // out of totalAnswerable (10 answerable questions)
  const REQUIRED_ABSTAIN = 2;   // out of totalAbstain (2 abstain questions)

  const passed =
    foundInTopThree >= REQUIRED_FOUND && correctAbstentions >= REQUIRED_ABSTAIN;

  if (passed) {
    console.log("\nRESULT: PASS ✓");
  } else {
    console.log("\nRESULT: FAIL ✗");
    if (foundInTopThree < REQUIRED_FOUND) {
      console.log(
        `  Need found-in-top-${TOP_K} >= ${REQUIRED_FOUND}, got ${foundInTopThree}.`,
      );
    }
    if (correctAbstentions < REQUIRED_ABSTAIN) {
      console.log(
        `  Need correct-abstentions >= ${REQUIRED_ABSTAIN}, got ${correctAbstentions}.`,
      );
    }
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
