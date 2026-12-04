# Connector and outbound-request security

All tenant-typed URLs (custom connectors, OpenAPI specs and token URLs, MCP servers, file feeds, sheet links, SSO discovery and token endpoints, SFTP hosts) go through `lib/connectors/safeHttp.js` or the SFTP equivalent: https only, no credentials in URLs, DNS resolved once and pinned at connect time, private/loopback/link-local/CGNAT/multicast/documentation ranges refused, redirects not followed (feeds re-check each hop), size and time limits.

This iteration:
- **Fixed** — WATI WhatsApp API address was saved and called with `fetch()` and a bearer token, with no checks (`server.js` sendWhatsAppMessage, `/api/settings/whatsapp`, `PATCH /api/settings`). Now validated on save and sent through `safeRequest`. Exploitability was limited by `FEATURE_EXTERNAL_MESSAGE_SENDING_ENABLED` (off) except for transactional sends.
- **Fixed** — address filter gaps: `::a.b.c.d` / `::7f00:1` (IPv4-compatible), `::ffff:0:a.b.c.d` (SIIT), full-length `0:0:0:0:0:ffff:…` spellings, 6to4 `2002::/16`, Teredo `2001::/32`, site-local `fec0::/10`, discard `100::/64`, and `localhost.` / `*.internal.` trailing-dot names. The pinned DNS check already stopped most of these at connect time; the name and IP checks now refuse them up front too.
- Verified: Twilio recording download only sends Basic auth to `api.twilio.com`.

Remaining: OAuth for built-in apps uses signed state; PKCE is in the universal connector path (per gap report) — not re-tested here. No egress firewall at the host (a second layer would catch anything the app misses).
