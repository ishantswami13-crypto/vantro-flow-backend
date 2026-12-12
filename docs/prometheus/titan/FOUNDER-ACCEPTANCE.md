# Titan Phase 12: founder acceptance procedure

**Tested on Linux**: every command was run in a Linux container on 12 Dec 2026, against a local Postgres 16 with synthetic data.
**Written for Windows, not tested on Windows**: the PowerShell lines below have not been run on a Windows machine. Expect small fixes, such as paths or the location of Postgres. Mark each step's result in the last column as you go.

Nothing here touches production, sends anything, or uses a language model.

## 0. Setup (about 20 minutes the first time)

1. Install **Node.js 22 LTS** (nodejs.org) and **PostgreSQL 16** (postgresql.org, Windows installer). Remember the `postgres` password you choose.
2. Install **Git for Windows**.
3. Open **PowerShell** (not as administrator):
```powershell
cd $HOME
git clone --branch claude/project-thread-onsdmk https://github.com/ishantswami13-crypto/vantro-flow-backend.git
git clone --branch claude/project-thread-onsdmk https://github.com/ishantswami13-crypto/vantro-flow-frontend.git
cd vantro-flow-backend
npm ci
cd mcp\enterprise-intelligence; npm ci; cd ..\..
```

## 1. Environment variables (no secrets in files or chat)

Set these **for this PowerShell window only**. Use your own local Postgres password, and never paste it anywhere else.
```powershell
$pg = Read-Host "Local postgres password" -AsSecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($pg))
$env:DATABASE_URL = "postgres://postgres:$plain@127.0.0.1:5432/starlane_accept"
$env:PGSSLMODE = "disable"
$env:JWT_SECRET = "local-only-" + [guid]::NewGuid()
& "C:\Program Files\PostgreSQL\16\bin\createdb.exe" -U postgres starlane_accept
node scripts\migrate.js
```
**Expected:** the last line reads `applied migrations/081_intelligence_workspaces.sql` (or `Schema is up to date` on a second run).

## 2. One-command check (about 5 seconds)

```powershell
node scripts\nexus-demo.mjs
```
**Expected:**
- 7 numbered steps ending `Done in … s`;
- the exposure `INR 829248.00 across 4 order lines`;
- after the change: `old decision: STALE: prepared in v13, now v14`;
- a revised cost of `INR 6557.96 (was 1368.26)`.

This is the Linux result from 12 Dec, after the Titan changes: 2.3 s for the demo, 4.5 s wall time.

## 3. Product walkthrough in the browser (about 15 minutes)

Use two PowerShell windows.

**Window A (API):**
```powershell
$env:STARLANE_LOCAL_TOKEN = [guid]::NewGuid().ToString("N")
node scripts\starlane-local.js
```
**Window B (frontend):**
```powershell
cd $HOME\vantro-flow-frontend
npm ci
$env:NEXT_PUBLIC_API_URL = "http://127.0.0.1:4200"
npm run dev
```
Open http://localhost:3000. In the browser console (F12), paste the sign-in line that window A printed. Then open `/company-intelligence` and work through the page:

| # | Do | You should see | ✓ |
|---|---|---|---|
| 1 | **Create the company workspace**, then **Import all** | 7 files imported; Starlane asks about 5 meaning questions, each with its evidence | |
| 2 | Answer each question (Yes) | Each answer adds a version; the version history names you | |
| 3 | **Add the app** | Supplier Commitment Intelligence: 1 open supplier-delay exception, ₹8,29,248 exposed, 4 data issues, version and digest | |
| 4 | Build and **test** the agent | Status completed, engine `starlane-deterministic-planner` (not a model), 5 tool calls each with an audit ref; the proposal "executes nothing" | |
| 5 | **Set** the mission | Baseline ₹14,91,858, target ₹11,93,486.40 | |
| 6 | Apply *Rohtak Sensorics moves VSA-5501 a further 6 days* | The old ids are retired; asking about one returns **STALE** with the version and the change | |
| 7 | **Refresh** the app | A new version and digest; the figures come from the new version | |

**Known gaps you will notice:**
- the agent panel keeps showing the v14 output without a STALE badge;
- Spaces permissions have no screen;
- some question wording is awkward.

## 4. Evidence check

In the demo output (step 2), step 5 prints the source rows behind the exposure: `VMC-supply.csv row 2 … expected_date=17 Dec 26` and the newer export's row with `28 Dec 26`. Open `bench\prometheus\` only if you want the raw files. All of the data is synthetic.

## 5. Permission testing

```powershell
node --test tests\mcp.versioned.test.mjs
```
**Expected:** `52 passed, 0 failed`. The run includes these checks:
- a member is refused purchase costs (FORBIDDEN);
- after a downgrade, cost cells are redacted, including in historical citations;
- after removal, the next call is REVOKED;
- the revocation list takes effect immediately;
- a user from another organization is REVOKED;
- evidence requested without its version is refused.

Then check the read-only evaluation role:
```powershell
$env:ADMIN_DATABASE_URL = $env:DATABASE_URL
$env:STARLANE_EVAL_URL_FILE = "$HOME\.starlane-eval\ei-reader.url"
node scripts\eval-env\setup-local.mjs
$env:STARLANE_EI_DATABASE_URL = Get-Content $env:STARLANE_EVAL_URL_FILE
node scripts\eval-env\verify-local.mjs
```
**Expected:** `22/22 checks passed`.
- `pg_dump` and `pg_restore` must be on PATH: `C:\Program Files\PostgreSQL\16\bin`.
- On Windows, Postgres normally uses password authentication, so the reader's password is really checked, unlike the Linux run.
- Run this verifier only on a database with at least two workspaces, for example after step 2 and step 3.

## 6. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `only runs against a local Postgres` | `DATABASE_URL` must use `127.0.0.1` or `localhost` |
| `password authentication failed` | Wrong password in `$env:DATABASE_URL`; set it again with step 1 |
| `createdb` not found | Use the full path `C:\Program Files\PostgreSQL\16\bin\createdb.exe`, or add that folder to PATH |
| `pg_dump` not found in verify-local | Add `C:\Program Files\PostgreSQL\16\bin` to PATH for this window: `$env:Path += ";C:\Program Files\PostgreSQL\16\bin"` |
| Port 3000 or 4200 in use | Close the other app, or set `$env:STARLANE_LOCAL_PORT = 4300` and match `NEXT_PUBLIC_API_URL` |
| Browser shows "Sign in with the token printed by starlane-local" | Paste the console line from window A again (the token changes on each start) |
| `aegis.credentialInventory` fails on Linux | Expected there: the local cluster trusts loopback, so it can't test password expiry |

## Acceptance sign-off

| Area | Result (founder) |
|---|---|
| Setup worked on Windows as written | |
| Demo output matched | |
| Walkthrough steps 1–7 | |
| Permission tests 52/52 | |
| Read-only role 22/22 | |
| Notes / fixes needed for Windows | |
