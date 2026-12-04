# Migration plan

1. **Provider secrets → sl2** (ready, needs approval). `node scripts/seal-provider-secrets.js` (dry run, prints counts only) → founder approval → `--apply --i-have-approval --users <Starlane test businesses>` canary → full `--apply`. Resumable, compare-and-swap per value, verifies each new value opens to the same secret before writing, never overwrites a value it cannot open. Rollback: values stay readable as long as the key is configured; a plaintext rollback is deliberately not provided.
2. **v1 credentials → sl2** (next iteration): dual-read (`sl2` first, then `v1`), new writes `sl2`, then the same job pattern per table with the record id in the context.
3. **Rotation**: new key as current, old as `_PREVIOUS`, run the job until a dry run shows `previous: 0`, then remove the old key.
Tested locally: interrupted run + resume, previous-key removal, unopenable values left untouched (`tests/aegis.sealMigration.test.mjs` 8/8). Not tested: real data, staging.
