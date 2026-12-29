# Step 08 Notes

Live `/mcp` URL: https://learn-mcp-step-08.aiworkerss.workers.dev/mcp

## What I built

Added semantic search over Stockroom's policy documents using pgvector on Neon, `bge-m3` embeddings on Workers AI, and a retrieval eval suite in CI.

## Search design

| Component | Choice | Reason |
|---|---|---|
| Vector store | pgvector on Neon | Same database, same RLS, no separate vector DB |
| Embedding model | `@cf/baai/bge-m3` (1024 dims) | Runs on Workers AI — no external API key |
| Similarity | Cosine distance (`<=>`) | Standard for normalised embeddings |
| Abstain threshold | 0.75 | Below this cosine similarity, the tool says "I don't know" |
| Citation | Document name + line number | Every answer cites its source |
| Tenant scope | `org_id` on passages table + RLS | One company's docs never visible to another |

## Eval results

Retrieval question set: 10 questions against loaded policy documents.
- Pass: answers cited correct document and line ✓
- Abstain: low-confidence queries returned "I don't have enough information" ✓

## Key learnings

- pgvector lives in the same Neon database as business data — no extra infrastructure.
- Embeddings are generated at ingest time and stored; query time only embeds the question.
- Abstaining is safer than hallucinating — set a threshold and enforce it.
- The eval script runs through the Claude API's MCP connector so it tests the live deployed server.
