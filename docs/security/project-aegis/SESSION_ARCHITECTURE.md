# Web sessions through a same-origin proxy (Phase III)

Status: **implemented and locally tested; not deployed anywhere; off by default.**

## Before

- Web app on Vercel, API on Railway: different sites (both are on the public suffix list).
- Sign-in returned a 30-day JWT in JSON. The frontend stored it in `localStorage` and in a readable `vantro_token` cookie, then probed whether the API's cross-site cookie worked and **silently fell back** to the readable token when it did not (Safari and any browser blocking third-party cookies).
- Any XSS could read the token and replay it from anywhere for 30 days.

## After (when `NEXT_PUBLIC_SAME_ORIGIN_API=1`, `BFF_*` set)

```
Browser ──same origin──▶ Vercel: app/api/[...path] (lib/bff/proxy.ts)
                               │  fixed origin BFF_BACKEND_ORIGIN, header allowlist,
                               │  x-vantro-bff: <shared secret>, x-vantro-client-ip
                               ▼
                         Railway: lib/auth/bff.js verifies the secret, then server.js
```

| Property | How | Test |
|---|---|---|
| No token readable by page JavaScript | Sign-in through the proxy returns no `token`; session is `__Host-vantro_session` HttpOnly | backend 40/40, Chromium 14/14 |
| Host-only cookies | `__Host-` prefix: Secure, Path=/, no Domain; SameSite=Lax | same |
| No silent fallback | Frontend throws if the cookie did not stick; backend ignores bearer on proxied requests | same |
| CSRF | Double-submit (`__Host-vantro_csrf` + `X-CSRF-Token`) on writes **and logout**; proxy also refuses cross-site Origin / Sec-Fetch-Site | backend, proxy 41/41, Chromium |
| Short-lived + renewal | 12 h token (`BFF_SESSION_HOURS`, max 24), renewed past half-life for the same session row; 30-day absolute cap from `web_sessions.expires_at` | backend |
| Fixation | Every sign-in creates a new session row and new CSRF value; cookies arriving with a sign-in are ignored | backend |
| Rotation after auth/privilege change | MFA enable, sign-out-everywhere, password change/reset already issue a new session (existing code, unchanged) | existing suites |
| Server-side revocation | `web_sessions` row; logout revokes it; other-device revoke; refused within 15 s cache | backend |
| Admin termination | `POST /api/admin/users/:id/sign-out` (platform admin) ends web + app sessions | backend (non-admin refused); route body is `webSessions.revokeAll` |
| No direct API bypass | `connect-src` drops the API origin; legacy screens' calls are rerouted; `WEB_AUTH_REQUIRE_BFF=true` makes the API refuse browser cookies sent directly | Chromium, backend |
| Rate limits keep per-client IPs | Client IP only trusted from the authenticated proxy | backend unit |
| Proxy cannot be steered | No destination input; path rules; redirects relayed, not followed; 4 MB body; 30 s timeout; idle stream cut; `private, no-store` | proxy 41/41 |

Preserved: email/password, signup (OTP pre-verification bearer allowed on two OTP routes only), password reset, MFA (TOTP, recovery, passkeys), SSO/OIDC (provider callbacks still land on the API, which redirects to `/login/sso`; the code exchange goes through the proxy, so no provider console changes), Google sign-in, desktop and mobile apps (direct bearer; unchanged and tested).

## Browser matrix

| Browser | Result |
|---|---|
| Chromium 158 (Playwright, headless) | **14/14 PASS** (`scripts/e2e/same-origin-session.mjs`) |
| Chrome, Edge (Chromium-based, desktop) | Not run separately; same engine as above — UNVERIFIED |
| Firefox | UNVERIFIED (browser not available in this environment) |
| Safari macOS / iOS | UNVERIFIED (WebKit not available). Expected to improve: cookies become first-party |
| Android Chrome / in-app webviews | UNVERIFIED |

Independent verification required before rollout: run the same script against staging in Firefox and WebKit (`npx playwright install firefox webkit` on a machine where that is allowed) and a manual pass on an iPhone and an Android phone.

## Known limits

- Vercel function body limit 4.5 MB: uploads over 4 MB through the proxy are refused (413). Today's upload routes accept larger files directly. Decide: keep large uploads direct with bearer-less signed upload URLs, or cap uploads at 4 MB.
- Every API call now costs a Vercel function invocation and adds one hop (Vercel region → Railway). Measure on staging.
- CSRF value is in a readable cookie by design (double-submit); XSS can still act **as** the user while the page is open, but can no longer steal a reusable token.
- Long-term: serve the app and API under one company domain (e.g. `app.<domain>` and `api.<domain>`), which makes the API cookie same-site and lets the proxy be removed or kept for policy. No domain purchase or DNS change was made.

## Rollout order (each step separately approved)

1. Staging: set `BFF_SHARED_SECRET` (both sides), `BFF_BACKEND_ORIGIN`, `NEXT_PUBLIC_SAME_ORIGIN_API=1`; run the browser script in three engines.
2. Production backend: set `BFF_SHARED_SECRET` only (proxy accepted, nothing else changes).
3. Production frontend: `NEXT_PUBLIC_SAME_ORIGIN_API=1` + `BFF_*`. New sign-ins are cookie-only; old browser tokens are purged on load.
4. One-time web sign-out (`SESSION_MIGRATION.md`) — needs separate founder authorization.
5. `WEB_AUTH_REQUIRE_BFF=true` after the old cross-site cookies have expired (12 h) — closes the direct path.

Rollback: unset `NEXT_PUBLIC_SAME_ORIGIN_API` (frontend redeploy). The backend keeps accepting both modes until step 5.
