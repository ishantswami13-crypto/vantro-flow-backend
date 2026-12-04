# Benchmarks (development container — not production capacity)

Node 22.23.5, OpenSSL 3.5.9, 4-core Xeon 2.3 GHz. Raw: `evidence/bench.json`; rerun: `node scripts/aegis/bench.js`.

| Operation | n | median | p95 | p99 |
|---|---|---|---|---|
| sl2 seal, 64-byte secret (incl. HKDF + HMAC kid) | 5,000 | 14.6 µs | 41 µs | 134 µs |
| sl2 open | 5,000 | 13.5 µs | 22 µs | 51 µs |
| raw AES-256-GCM encrypt (reference) | 5,000 | 1.7 µs | 3 µs | 9 µs |
| TLS 1.3 full handshake, loopback, X25519 | 300 | 1.16 ms | 1.30 ms | 2.10 ms |
| … X25519MLKEM768 | 300 | 1.22 ms | 1.78 ms | 2.45 ms |
| … SecP256r1MLKEM768 | 300 | 1.27 ms | 1.68 ms | 2.01 ms |
| … SecP384r1MLKEM1024 | 300 | 3.34 ms | 3.51 ms | 4.00 ms |

Size: a 64-byte secret becomes 155 bytes sealed (+91). Hybrid key shares add ~2.3 KB per handshake (1216 + 1120 bytes vs 64). The sl2 per-call key derivation (~12 µs) is negligible for credentials; cache subkeys only if a bulk use appears. Not measured: production latency, KMS latency, migration throughput on real volumes.
