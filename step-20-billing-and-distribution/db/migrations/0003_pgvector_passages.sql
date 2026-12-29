-- Migration 0003: pgvector extension, policy documents and passages, product embeddings
--
-- Adds semantic-search infrastructure for Stockroom's sales assistant.
-- bge-m3 embeddings (1,024 dimensions) are generated on Workers AI and stored here.
-- Row-level security mirrors the pattern on products/orders: org_id = app.tenant_id.

-- 1. Enable the pgvector extension (requires Neon's pgvector add-on; safe to re-run)
CREATE EXTENSION IF NOT EXISTS vector;

-- 2. Policy documents — one row per uploaded document per tenant
--    Stores metadata only; the actual text lives in policy_passages.
CREATE TABLE IF NOT EXISTS policy_documents (
  id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     TEXT        NOT NULL,
  name       TEXT        NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;

-- Allow a connected role to see and write only its own tenant's documents.
-- current_setting('app.tenant_id', true) is set per transaction by the tenant helper.
DROP POLICY IF EXISTS policy_documents_tenant ON policy_documents;
CREATE POLICY policy_documents_tenant ON policy_documents
  USING  (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- 3. Policy passages — one row per chunk of a document, with its embedding
--    line is the 1-based position of this passage within the document,
--    used by search tools to cite "document X, line Y".
CREATE TABLE IF NOT EXISTS policy_passages (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      TEXT        NOT NULL,
  document_id UUID        NOT NULL REFERENCES policy_documents (id) ON DELETE CASCADE,
  line        INT         NOT NULL CHECK (line > 0),
  content     TEXT        NOT NULL,
  embedding   vector(1024),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS policy_passages_tenant ON policy_passages;
CREATE POLICY policy_passages_tenant ON policy_passages
  USING  (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- 4. Add a product description embedding column to the products table (if it exists).
--    This lets the search tool find products by semantic similarity.
--    The IF EXISTS guard makes this safe even if the products table is not yet present.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'products'
  ) THEN
    ALTER TABLE products
      ADD COLUMN IF NOT EXISTS description_embedding vector(1024);
  END IF;
END;
$$;

-- 5. HNSW index for fast approximate cosine-similarity search over passages.
--    hnsw is preferred over ivfflat for Neon because it needs no training phase
--    and handles incremental inserts well. vector_cosine_ops matches the
--    cosine_similarity distance used in search queries (<=>).
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON policy_passages
  USING hnsw (embedding vector_cosine_ops);
