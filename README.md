# Conduct KYC

AI-agent-assisted KYB/KYC review console. An LLM agent gathers **real** evidence
(Companies House, the FCDO UK Sanctions List, the FCA register, GDELT news) and
proposes manifest-validated answers for each compliance criterion — but the
final onboarding decision always belongs to a human analyst. The agent is an
advisor, never an approver.

**Demo scenario:** Barclays Corporate Banking runs financial-institutions KYB
on Wise Payments Limited (UK company `07209813`) for a safeguarding cash
deposit account, under UK MLR 2017 / JMLSG-style criteria.

This is a full TypeScript/Next.js rewrite of an earlier Python/FastAPI
hackathon prototype, restructured to deploy on Vercel.

## Architecture

```text
Next.js 15 (App Router, TypeScript)
├─ React UI            /            compliance console
│                      /inbox       simulated client inbox
│                      /portal/[t]  tokenized client intake portal
├─ API routes          src/app/api/**
├─ Store               src/lib/store.ts      (validation + state machine)
│  └─ Postgres         src/lib/db.ts
│       DATABASE_URL set   -> node-postgres (Neon etc.)  — production
│       DATABASE_URL empty -> embedded PGlite in ./data  — zero-setup local dev
└─ Agent (in-process background job via next/server `after()`)
   ├─ connectors       Companies House / FCDO sanctions / FCA / GDELT
   ├─ evidence         one generator per manifest evidence type
   └─ llm              OpenAI judges each criterion from evidence only
```

## Governance model

`compliance_manifest.yaml` is the source of truth. The agent submits
`{criteria_id, answer_code 1-4, justification, evidence_ids, confidence}` and
the store re-validates everything:

- answer codes: `1` satisfied, `2` needs_client_info, `3` needs_human_review,
  `4` failed_or_blocked
- `answer_code 1` requires all `required_evidence_for_satisfied` source types
- the agent can never mark `can_agent_mark_satisfied: false` criteria satisfied
- `human_approval` is human-only and untouchable by the agent
- human-locked answers cannot be overwritten by the agent
- `answered_by` is decided server-side, never read from a request body
- risk score = manifest base risks + per-criterion scoring points for the
  received answer code; `hard_stop_on_answer` forces the High band
- every state change appends to a hash-chained audit log
  (`GET /api/audit/verify`); audit entries have no FK so the chain survives
  case deletion

Evidence is never fabricated. Unconfigured/unavailable sources are omitted and
the clamp routes the criterion to the client (if they could supply it) or to a
human analyst (vendor-only categories like PEP screening).

## Run locally

```bash
npm install
cp .env.example .env   # fill in the keys below
npm run dev            # http://localhost:3000 — no database setup needed (PGlite)
```

Env vars:

| Var | Required | Notes |
| --- | --- | --- |
| `OPENAI_API_KEY` | yes | agent reasoning; no template fallback |
| `OPENAI_MODEL` | no | default `gpt-4.1-mini` |
| `COMPANIES_HOUSE_API_KEY` | yes | free at developer.company-information.service.gov.uk |
| `FCA_API_EMAIL` / `FCA_API_KEY` | no | free at register.fca.org.uk/Developer; evidence omitted when unset |
| `DATABASE_URL` | prod only | Postgres connection string; empty locally = PGlite |

## Demo path

1. Console (`/`) → **New Case** → create the Wise case (live Companies House
   lookup fills the legal name) → invite lands in the client inbox.
2. Inbox (`/inbox`) → open the tokenized portal link.
3. Portal → submit the pre-filled safeguarding intake. The agent starts
   automatically in the background.
4. Back in the console: watch evidence, checklist answers, and the risk score
   arrive live. `Run agent` re-runs after changes; answers are reused when the
   underlying evidence is content-hash identical.

## Deploy to Vercel

1. Create a Postgres database (e.g. [Neon](https://neon.tech)) and copy the
   connection string.
2. `vercel` (or import the repo in the dashboard). Framework auto-detects.
3. Set env vars: `DATABASE_URL`, `OPENAI_API_KEY`, `COMPANIES_HOUSE_API_KEY`,
   optionally `FCA_API_EMAIL`/`FCA_API_KEY`.
4. Done. The agent runs as a background job inside the request that triggers it
   (`after()` + `maxDuration = 300` on the run/submit routes). The sanctions
   CSV caches in `/tmp` per instance for 24h.

## vs. the original prototype

The original FastAPI/SQLite version had four structural problems on Vercel
(SQLite in ephemeral `/tmp`, a long-running poller with nowhere to run, a
read-only-filesystem cache path, in-process locking across serverless
instances) and several correctness bugs — an audit chain that broke itself on
case deletion, a client-controlled `answered_by` field that could bypass every
agent restriction, manifest risk scoring that was ignored for codes 2/3,
`hard_stop_on_answer` never enforced, PEP checks mis-routed to the client, XSS
in the case list, and a UI that collapsed open panels on every poll. All are
fixed in this rewrite.
