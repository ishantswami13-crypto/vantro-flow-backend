# Decision memory (Project Deep Core)

Code: `lib/domain/decisions/decisionLedger.js`.

Entry types: EVIDENCE, ALTERNATIVES, ASSUMPTIONS, SELECTED (maker),
AUTHORIZED (checker), WITHDRAWN, EXECUTED, OUTCOME, CORRECTION. Every entry
names its actor and tenant, and carries `prevHash` and `hash` (SHA-256 over
canonical JSON). `verify()` detects any edit to history; corrections are new
entries that point at the corrected one.

EVIDENCE stores a digest of the model assertions the facts depended on and a
fingerprint of the facts themselves, so a later reader can tell whether the
decision was made on data that has since been corrected.

## Production mapping
Each entry maps to one `decision_events` row through `store.appendEvent`
(type = entry type, payload = entry payload + seq/prevHash/hash, actor =
entry actor). No schema change is needed for the first version.

## Cross-customer use
Off by default. `shareable()` returns nothing unless the tenant authorised
pooled learning, and then only ALTERNATIVES and OUTCOME entries reduced to
their shape (numbers and free text replaced by type names). Customer data is
never used to train anything in this PR.
