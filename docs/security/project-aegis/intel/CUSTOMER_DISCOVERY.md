# Customer discovery brief: securing enterprise AI agents and their credentials

Status: hypothesis. No customer has been interviewed for this. It must not displace the finance and operations pilot (INR 50,000 by 3 January 2027) without evidence.

## Hypothesis
Mid-size companies adopting AI agents (internal copilots, connector-driven automations) cannot answer three questions an auditor or board will ask: which agents and tokens exist, what can each one reach, and who approved it. A review that answers them in minutes, without ever handling a secret, is worth paying for **if** it is bundled with the place the agents run.

## Why bundled, not standalone (from public information, 2026)
- The non-human-identity market is consolidating into large vendors: Cisco is reported to have completed its acquisition of Astrix Security (June 2026) and SailPoint to have acquired Entro; Oasis is reported both as independent and as part of Cyera (conflicting reports; unverified). Aembit remains independent.
- Microsoft Entra already ships agents with their own identity (Entra Agent ID) and a Conditional Access optimization agent; HashiCorp publishes a validated pattern for agents using Vault dynamic secrets and token exchange.
- So a standalone "agent identity security" product from Starlane would enter a crowded, well-funded category. A **built-in, verifiable** review of Starlane's own agents and connectors is a trust feature that helps sell the existing product to security-conscious buyers.

## Buyers to test (in order)
1. IT/security lead at an existing Starlane pilot prospect (distribution, manufacturing, IT services; 50–500 staff) who must approve connecting accounting/CRM to an AI product. Pain: vendor security questionnaire.
2. CTO of a mid-size Indian SaaS/IT-services firm with GitHub org sprawl. Pain: token hygiene before SOC 2 / ISO 27001 audit.
3. Enterprise AI transformation team (later; long cycles).
CISOs of regulated enterprises are not a near-term target: procurement exceeds the runway.

## Questions (15 minutes)
1. When you last approved connecting software to an AI tool, what did you need to see? Who signed off?
2. How do you list tokens and service accounts today? How long did the last review take? Who did it?
3. Has an auditor or customer asked which automations can write to your systems? What did you answer?
4. Would you let a tool revoke a token after your approval, or only propose?
5. What would make you trust that the tool never sees your secrets?
6. Would this change your decision to adopt Starlane? Would you pay extra, and roughly how much?

## Evidence that would justify more investment
- ≥3 of 8 interviewees say the review (or its report) unblocks an approval they are stuck on now.
- ≥1 pilot prospect asks for the agent/credential report as a condition of connecting Starlane.
- Someone shares a real (sanitized) export so accuracy can be measured independently.

## Evidence that should stop it
- Buyers already rely on Entra/Okta/GitHub native views and see no gap.
- No one would change a buying decision because of it.
