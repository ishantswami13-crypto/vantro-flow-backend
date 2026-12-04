# Third-party post-quantum readiness (Phase III)

**Method.** `scripts/aegis/pq-readiness-probe.js`, run in GitHub Actions (ubuntu-latest, Node 22.23.5 and 24.22.3, OpenSSL 3.5.9) on 4 Dec 2026. One ordinary TLS 1.3 handshake per public endpoint, no request sent, no credentials, no scanning. The ClientHello and ServerHello are read from the bytes on the wire, so the selected group is not taken from the TLS library's own report. Both runtimes gave identical results. Measured from GitHub's network (US); a provider may route other regions to other edges.

Key establishment and authentication are separate questions: hybrid key establishment protects recorded traffic against a future quantum computer ("harvest now, decrypt later"); certificate authentication is still classical everywhere (no public CA issues ML-DSA certificates yet), which only matters once a quantum computer exists at connection time.

| Provider | Endpoint | Key establishment | Selected group | Certificate key | Class |
|---|---|---|---|---|---|
| Vercel | vercel.com | hybrid | X25519MLKEM768 | RSA 2048 | **verified hybrid** |
| Railway (edge) | railway.com | hybrid | X25519MLKEM768 | RSA 2048 | **verified hybrid** |
| Railway (our API domain) | vantro-flow-backend-production.up.railway.app | hybrid | X25519MLKEM768 | EC P-256 | **verified hybrid** (browser/client → Railway edge only) |
| Supabase | supabase.com | hybrid | X25519MLKEM768 | RSA 2048 | **verified hybrid** (marketing/API edge; the project's database host not probed) |
| OpenAI | api.openai.com | hybrid | X25519MLKEM768 | EC P-256 | **verified hybrid** |
| Anthropic | api.anthropic.com | hybrid | X25519MLKEM768 | EC P-256 | **verified hybrid** |
| Google (Gemini) | generativelanguage.googleapis.com | hybrid | X25519MLKEM768 | EC P-256 | **verified hybrid** |
| Twilio | api.twilio.com | hybrid | X25519MLKEM768 | RSA 2048 | **verified hybrid** |
| Meta (WhatsApp Cloud) | graph.facebook.com | hybrid | X25519MLKEM768 | EC P-256 | **verified hybrid** |
| Resend | api.resend.com | hybrid | X25519MLKEM768 | EC P-256 | **verified hybrid** |
| Microsoft (Graph) | graph.microsoft.com | classical (hybrid offered) | secp384r1 | RSA 2048 | **classical** |
| Salesforce | login.salesforce.com | classical (hybrid offered) | x25519 | RSA 2048 | **classical** |
| Stripe | api.stripe.com | classical (hybrid offered) | x25519 | RSA 2048 | **classical** |
| Slack | slack.com | classical (hybrid offered) | x25519 | RSA 2048 | **classical** |
| GitHub | api.github.com | classical (hybrid offered) | x25519 | EC P-256 | **classical** |
| Razorpay | api.razorpay.com | classical (hybrid offered) | x25519 | RSA 2048 | **classical** |
| Cloudflare (reference) | cloudflare.com | hybrid | X25519MLKEM768 | EC P-256 | verified hybrid |

**Infrastructure-controlled / unverified (not probed):**

| Path | Status | Why |
|---|---|---|
| Railway edge → our Node container | infrastructure-controlled | Railway's private network; not observable from outside |
| Node backend → Supabase Postgres (`pg`) | **unverified** | Postgres TLS uses the backend's OpenSSL; depends on production runtime (unknown, see RUNTIME_COMPARISON) and Supabase's server config. Needs a staging measurement |
| Node backend → any provider above | **unverified for production** | The client side offers hybrid only if production's Node/OpenSSL does (3.5+). The CI runtimes do |
| Rust sidecar (rustls 0.23 + ring) → anything | **classical** | ring has no ML-KEM; needs rustls with aws-lc-rs + `prefer-post-quantum` |
| Browser → Vercel | depends on browser | Recent Chrome, Edge, Firefox and Safari releases offer X25519MLKEM768 per vendor announcements (not measured here); Vercel selects it when offered (above) |
| Supabase project host (`*.supabase.co`) | unverified | Project-specific host not probed (would reveal the project id in CI logs) |

**What this means for Starlane.** Every AI provider, WhatsApp/Twilio, email and both hosting edges already negotiate hybrid key establishment when the client offers it. Payments (Razorpay, Stripe) and Microsoft/Salesforce/Slack/GitHub do not yet; that traffic is protected by classical ECDHE only. Nothing Starlane configures changes that; re-run the probe quarterly (`workflow_dispatch`).
