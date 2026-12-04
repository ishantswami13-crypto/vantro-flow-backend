# External model providers: where customer data can leave Starlane

*Audit date: 4 December 2026, release-candidate branch.*

**Method:**
- Every outbound call to a model-provider host in `server.js` and `lib/` was
  traced to its feature, and its prompt was read to list the fields it sends.
- Search scope:
  - hosts: `api.anthropic.com`, `api.openai.com`, `api.groq.com`,
    `generativelanguage.googleapis.com`, `api.x.ai`, `api.perplexity.ai`,
    `openrouter.ai`, `router.huggingface.co`, `api.ocr.space`
  - the Anthropic SDK
  - base-URL overrides
- The frontend and both Rust services make no model calls (searched).

**Bottom line:**
- Customer information **does leave Starlane** when any provider key is set
  and an AI feature is used. It goes to up to 9 providers, over 20 paths.
- There is **no redaction** on any path.
- **The pilot's core flow uses no model:**
  - import
  - receivables and exceptions
  - decisions and supplier delay
  - approvals
  - outcome verification
- That was proven with model providers switched off: every journey and demo
  passed, and the providers received 0 calls (evidence at the end).

## The switch: model-disabled mode
`STARLANE_MODEL_PROVIDERS=off` (in `lib/ai/providerGate.js`):
- **Blocks every request** to any provider host from the process before it is
  sent. It is enforced on the global `fetch`, so a call site nobody
  remembered is blocked too.
- **The router reports "no model configured".** Scanning, embeddings and the
  planner turn off cleanly.
- **When unset,** today's behaviour is unchanged.
- **Recommendation:** run every pilot environment with the switch **off**,
  unless the customer has authorised model processing in writing (see the
  conditions below).

## Transmission paths
"Data sent" lists the customer-derived fields. All paths also send Starlane's
fixed prompt text.

| # | Feature (route) | Provider(s), default model | Data sent | Gate today |
|---|---|---|---|---|
| 1 | Ask Starlane chat (`POST /api/ai-chat`) | Router order: Groq → Gemini → Anthropic → OpenAI → xAI → Perplexity, first one with a key. Defaults: `openai/gpt-oss-120b` (Groq), `gemini-3.1-flash-lite`, `claude-haiku-4-5`. | The user's conversation and **tool results**: invoice and customer records, amounts, due dates, balances, stock and the business profile, whatever the tools return. | Any key set. Per-tenant daily token budget. |
| 2 | Agent Studio runs (platform engine, test and live) | Same router | Agent instructions, run input, tool results (ledger, knowledge passages, connected-app data), and outputs of earlier steps. Kept in `platform_agent_executions.state`. | Any key set. Agent must be published and active. |
| 3 | Agent drafting (`platform/drafter`) | Same router | The user's description of the agent | Any key set |
| 4 | Document scan (`POST /api/scan-document`) | Vision chain: Groq → Gemini → OpenRouter → Hugging Face → OCR.space (`SCAN_AI_PROVIDERS`) | **The full invoice or bill image:** names, GSTIN, addresses, phones, line items, amounts | Any scan key set |
| 5 | Purchase bill scan (`POST /api/purchases/scan`) | Vision chain | Supplier bill image | Same |
| 6 | Sales bill scan (`POST /api/sales/scan`) | Vision chain | Sales bill image | Same |
| 7 | Transaction / receipt scan (`POST /api/transactions/scan`) | Vision chain | Receipt or statement image | Same |
| 8 | Reminder text (`POST /api/generate-message`) | Groq | Customer name, amount owed, days overdue | `GROQ_API_KEY` |
| 9 | AI insights (`GET /api/ai-insights/:userId`) | Groq | Invoice totals, top and bottom 5 customers by name with totals, paid and pending amounts, product sales | `GROQ_API_KEY` |
| 10 | Deep analysis (`GET /api/ai-deep-analysis/:userId`) | Groq | Top 8 customers by name with overdue, paid and pending amounts and call history counts; low-stock product names; stock value; recovery rate | `GROQ_API_KEY` |
| 11 | Financial monitor (`GET /api/ai-financial-monitor/:userId`) | Groq | Income and expense totals by category, receivables, payables, purchases and sales booked | `GROQ_API_KEY` |
| 12 | Morning briefing (`POST /api/ml/briefing`) | Groq | Business name, top customer name, days overdue, amounts, expected inflow, health score | `GROQ_API_KEY` |
| 13 | Call script (`POST /api/ai/call-script`) | Groq | Customer name, amount, days overdue, promise and call history, owner name, city, voice style | `GROQ_API_KEY` |
| 14 | Bulk WhatsApp drafts (`POST /api/ai/bulk-whatsapp`) | Groq | Up to N customers: names, amounts, days overdue, owner persona | `GROQ_API_KEY` (sending is a separate gate, and off) |
| 15 | Voice style extraction (`POST /api/ai/extract-voice`) | Groq | The owner's sample messages | `GROQ_API_KEY` |
| 16 | AI voice call (`POST /api/voice/call`, and `makeAutoCall` from the cron and `/api/...` call routes) | Groq | Customer name, amount, days overdue, business name, persona | `GROQ_API_KEY`, plus Twilio for the call itself (number not set) |
| 17 | Call recording transcription (`POST /api/voice/recording`, Twilio webhook) | Groq Whisper (audio), then Groq chat | **The call audio**, then the transcript with the caller's phone (masked in logs) and business vocabulary | `GROQ_API_KEY` and Twilio |
| 18 | Brain (`POST /api/ai/brain`) | Groq | Business profile, vocabulary, rules, workers, top invoices, today's orders and expenses, and the user's message and history | `GROQ_API_KEY` |
| 19 | Record embeddings (meaning search over records) | OpenAI `text-embedding-3-small` or Gemini `gemini-embedding-001` | Record text: customer names, amounts, notes | **Off by default** (`FEATURE_RECORD_EMBEDDINGS_ENABLED`) |
| 20 | Knowledge embeddings | OpenAI or Gemini | Uploaded document passages | **Off by default** (`FEATURE_KNOWLEDGE_EMBEDDINGS_ENABLED`) |
| — | LLM planner (`llmPlanner.service.js`) | Anthropic SDK | Planning context | Off (`FEATURE_AGENT_PLANNER_ENABLED`), not wired to a route |

### Controls on these paths
- **Redaction: none.** Names, amounts, phones, GSTINs and images are sent as
  they are.
- **What Starlane logs:**
  - The model router records provider, model, tokens, latency and a
    300-character error in `ai_usage`. It does not record prompt text.
  - Agent runs keep their message state in the database (tenant-scoped).
  - Scan debug output is off in production (`IS_PRODUCTION`).
  - The transcript log line prints only its length.
- **Customer authorisation:** none is required in code today. Any user of an
  organisation with a configured provider can trigger paths 1 to 18.

## Provider terms
These are from the providers' public documentation, checked 4 December 2026.
**Confirm each one in the signed terms or DPA before relying on it.**

| Provider | Training on API data | Retention | Region | Notes |
|---|---|---|---|---|
| Anthropic (API) | Not used for training by default | Inputs and outputs deleted after about 30 days; longer if flagged for policy review; zero-retention by agreement | US (default) | [Privacy center](https://privacy.claude.com/en/articles/7996866-is-my-data-used-for-model-training), [commercial terms](https://www.anthropic.com/legal/commercial-terms) |
| OpenAI (API) | Not used for training by default | Abuse-monitoring retention (commonly 30 days). Starlane sends `store: false` on Responses calls. | US (default) | Confirm in the OpenAI DPA |
| Google Gemini API | **Free tier: may be used to improve products, and human review is possible. Paid tier: not used.** | Paid: logged for a limited period for abuse detection | Not stated per request | [Pricing / tiers](https://ai.google.dev/pricing), [discussion](https://simonwillison.net/2024/Oct/17/gemini-terms-of-service). **Must be a billed project.** |
| Groq | Not stated clearly in the public docs | Docs say inference data is not retained by default. Zero-retention can be enabled. | Stored data is in US GCP | [Groq "Your data"](https://console.groq.com/docs/your-data). Confirm training terms in the DPA. |
| OpenRouter | Depends on the upstream provider. The account can block providers that train. | OpenRouter stores no prompts by default (opt-in logging) | Depends on the upstream provider | [Logging](https://openrouter.ai/docs/guides/privacy/logging), [provider logging](https://openrouter.ai/docs/guides/privacy/provider-logging) |
| Hugging Face (router) | Depends on the inference provider | Depends on the provider | Depends on the provider | Not reviewed in depth |
| OCR.space | Not stated | Vendor says files are deleted after processing and IP logs are kept 30 days | Vendor says EU (FR/DE/FI) | [Privacy](https://ocr.space/privacypolicy). Vendor statements only. |
| xAI, Perplexity | Not reviewed | Not reviewed | Not reviewed | Only used if a key is set |

## Conditions before real customer data meets a model
These are the founder's rules, restated as checks:
1. **Disclosure:** the customer is told which features use which provider
   (this table).
2. **Provider terms:**
   - Only providers whose signed terms exclude training are used, with
     retention known.
   - Gemini only on a billed project.
   - OpenRouter configured to block providers that train.
   - Unreviewed providers have no key.
3. **Customer authorisation:** written, naming the features and providers.
4. **Until all three hold,** that environment runs with
   `STARLANE_MODEL_PROVIDERS=off`.

**Not built (future work, not needed for the pilot):**
- per-organisation authorisation in code
- redaction (for example, replacing customer names with tokens before sending)

## Evidence
- **`tests/aiProviderGate.test.mjs`, 4/4.** It uses fake keys, and a recorder
  answers every provider request locally, so nothing was sent anywhere.
  - **With the switch unset,** the same requests reached 7 providers: Groq,
    OpenAI, Gemini, Anthropic, OpenRouter, Hugging Face and OCR.space.
  - **With it off:** 0 provider requests. Status codes were message 500,
    chat 200 (it answers that no model is configured), scan 503, script 500
    and Today 200.
  - **Also verified:** no provider key appears in the logs, and non-provider
    traffic is unaffected.
- **Full journeys with the switch off** (recorder preloaded, fake keys):

  | Journey | Result |
  |---|---|
  | Real-pilot demo | 52/52 |
  | Supplier-delay demo | 20/20 |
  | Pages as each role | 72/72 |
  | Customer journey | 21/21 |
  | Consistency | 153/153 |

  The providers received **0 requests**.
