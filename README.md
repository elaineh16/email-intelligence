# email-intelligence

Standalone Mailgun email event collection, retention and analytics service (MySQL).
Separate from the casino API and the mail server.

**Status:** Phase 1 design only. No code yet. See [docs/01-assessment-and-plan.md](docs/01-assessment-and-plan.md).

Secrets (Mailgun API key, webhook signing key, DB credentials) are never committed; use a local `.env` (git-ignored).
