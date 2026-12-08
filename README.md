# email-intelligence

Standalone Mailgun email event collection, retention and analytics service (MySQL).
Separate from the casino API and the mail server.

**Status:** Phase 2 (historical importer) done and verified. See [docs/01-assessment-and-plan.md](docs/01-assessment-and-plan.md) and [docs/02-phase2-evidence.md](docs/02-phase2-evidence.md).

Secrets (Mailgun API key, webhook signing key, DB credentials) are never committed; use a local `.env` (git-ignored).
