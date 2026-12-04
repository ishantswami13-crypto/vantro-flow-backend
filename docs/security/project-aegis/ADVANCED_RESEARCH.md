# Advanced research (P7 — not started, by design)

The directive puts this after present-day defects. Recorded assessments only:
- **Confidential computing** (SEV-SNP, TDX, confidential GPUs): would protect plaintext during processing only if both Starlane's workload and the model provider run attested; Railway and Vercel do not offer attested confidential VMs as far as we know (unverified). Research item, not a first-customer requirement.
- **Homomorphic encryption / MPC**: no Starlane workload today justifies their overhead; aggregated benchmarks across customers would be the first candidate, and differential privacy is the cheaper fit there.
- **Zero-knowledge / verifiable computation**: not needed; signed, externally anchored audit checkpoints (designed in KEY_MANAGEMENT/next prompt) give most of the integrity value. A signature proves who recorded something, never that a model's reasoning or a business figure is right.
