# Project Aegis — mission

Founder directive, 4 Dec 2026: make Starlane's security trustworthy and cryptographically adaptable, with evidence, without inventing cryptography or claiming guarantees we have not verified.

Order of work (directive §33): P0 present-day defects → P1 inventory and threat model → P2 smallest versioned crypto-agility change → P3 post-quantum transport → P4 data protection → P5 verification → P6 Security Center and trust pack → P7 research.

Hard limits (§36): no production deploys, merges, production migrations, key rotation, re-encryption of live data, TLS/DNS changes, paid KMS/HSM, or third-party testing. CyberForward and Allzone demos stay untouched. Spreadsheet import stays off.

Status words used in every Aegis document: **Designed** (written down only) · **Implemented** (code exists on a branch) · **Locally tested** (tests pass on synthetic data in this container) · **Staging verified** · **Production verified** · **Independently assessed**. Nothing in Aegis is beyond *Locally tested* today.
