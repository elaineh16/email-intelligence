# email-intelligence

Standalone Mailgun email event collection, retention and analytics service (MySQL).
Separate from the casino API and the mail server.

**Status:** Phase 2 (historical importer) and Phase 3 (webhook receiver, live on staging) done. See [docs/](docs/).

Secrets (Mailgun API key, webhook signing key, DB credentials) are never committed; use a local `.env` (git-ignored).
