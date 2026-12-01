# Step 00: Readiness Check – Notes

## Tool Versions

| Tool | Version |
|------|---------|
| Node.js | v24 (Windows) |
| npm | v10.9.7 |
| git | v2.53.0 |
| npx wrangler | ✅ installed and working |

## Seven Checks

| Check | Passed? | What I Read |
|-------|---------|-------------|
| 1. Git and GitHub | ✅ Yes | Forked repo on GitHub, cloned with GitHub Desktop |
| 2. The terminal | ✅ Yes | Can run commands, navigate folders, understand env vars |
| 3. Reading TypeScript | ✅ Yes | Can read types, async/await, Zod schemas |
| 4. HTTP, JSON and APIs | ✅ Yes | Understand status codes, headers, Bearer tokens |
| 5. SQL basics | ✅ Yes | Can read SELECT with WHERE, JOIN, GROUP BY |
| 6. Keeping secrets safe | ✅ Yes | .dev.vars in .gitignore, wrangler secret put for production |
| 7. Working with Claude in a Claude project | ✅ Yes | Claude project set up with local folder and fork |

## Secrets Check (Check 6)

- `.dev.vars` is listed in `.gitignore` — local secrets stay out of git
- In production: `wrangler secret put NEON_URL`
- If a key is pushed by mistake: **rotate it immediately** (revoke old, create new), then clean history
