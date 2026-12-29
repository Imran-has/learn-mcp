-- Custom auth schema for Cloudflare D1
-- Users, organizations (tenants) and memberships

CREATE TABLE IF NOT EXISTS "user" (
  "id" TEXT PRIMARY KEY,
  "email" TEXT NOT NULL UNIQUE,
  "passwordHash" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "createdAt" INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS "organization" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL UNIQUE,
  "createdAt" INTEGER NOT NULL
);

-- Every user belongs to at least one organization with a role.
-- role is 'admin' or 'member'.
CREATE TABLE IF NOT EXISTS "member" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "user"("id"),
  "organizationId" TEXT NOT NULL REFERENCES "organization"("id"),
  "role" TEXT NOT NULL DEFAULT 'member',
  "createdAt" INTEGER NOT NULL,
  UNIQUE("userId", "organizationId")
);
