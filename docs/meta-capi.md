# Meta Conversions API — CRM funnel events

*2026-12-09. Dataset `480114723872013` (Events Manager → the CRM implementation guide Kyle linked).*

## What is sent

Every qualifying lead in the CRM (hot-list imports and pre-existing customers excluded) reports its funnel progress to Meta as server events, deduped by `event_id = <event>:<deal id>`:

| Event | Fires when | custom_data |
|---|---|---|
| `Lead` | deal created | `lead_stage: new` |
| `Contacted` | first connected call, inbound text, or inbound email after creation | `lead_stage: contacted` |
| `Deposit` | deal enters *Deposit Placed* / *Confirmation Scheduled* | `lead_stage: deposit`, `value`, `currency` |
| `Purchase` | deal won — on its **sale date** (`sold_at`, else `won_at`) | `lead_stage: won`, `value`, `currency` |
| `Lost` | deal lost | `lead_stage: lost` |

All events: `action_source: "system_generated"`, `custom_data.lead_event_source: "LPO Sales Engine"`, `event_source: "crm"` — the shape Meta's CRM guide asks for.

**Matching (`user_data`, all SHA-256):** email(s), phone(s) in E.164 digits, first/last name, city/state/zip when the contact is a known camper owner, `country`, `external_id` (contact id), and **`fbc`** rebuilt from the stored `fbclid` + click time (`fb.1.<ms>.<fbclid>`). Events with no email, phone or fbc are skipped (not sent). ~1,600 contacts carry an fbclid today.

## Pieces

- `lib/meta-capi.ts` — `buildUserData`, `sendBatch`, `syncFunnelEvents` (watermark = newest recorded event − 6h; first run looks back 7 days, or `?lookback=N`)
- `supabase/migrations/00211_meta_capi.sql` — `meta_capi_events` (pending/sent/failed/skipped, attempts, response), `capi_funnel_events(p_since)` RPC, pg_cron `meta-capi-15min`
- `GET /api/cron/meta-capi` (`?dry=1`, `?lookback=`, `?max=`)
- `GET/POST /api/admin/meta-capi` — status (counts, match-key coverage, last failure) and a test event

## Environment (Vercel, never in chat/repo)

- `META_CAPI_TOKEN` — Conversions API access token for the dataset (Events Manager → dataset → Settings → *Generate access token*, or a System User token with `ads_management`).
- `META_DATASET_ID` — optional, defaults to `480114723872013`.
- `META_CAPI_TEST_CODE` — optional; while set, every event is tagged with the test code and shows under *Test events* instead of counting. Remove it to go live.

## Go-live

1. Kyle adds `META_CAPI_TOKEN` (and, for the first day, `META_CAPI_TEST_CODE` from Events Manager → Test events) in Vercel → redeploy.
2. `POST /api/admin/meta-capi {test:true}` → the TestEvent appears in Events Manager within a minute.
3. `GET /api/cron/meta-capi?lookback=30` → queues and sends the last 30 days of funnel transitions (visible under Test events while the test code is set).
4. In Events Manager → the dataset → **Lead stages / CRM setup**, map: `Lead` → new lead, `Contacted` → contacted, `Deposit` → qualified/deposit, `Purchase` → converted, `Lost` → disqualified. Optimise Conversion Leads campaigns for `Contacted` first (enough weekly volume to learn); move to `Purchase` once sales run ≈50/week.
5. Remove `META_CAPI_TEST_CODE`, redeploy. The 15-minute cron takes it from there.

## Gotchas

- Meta rejects server events whose `event_time` is **older than 7 days** — history before that cannot be backfilled; the sync marks such events `skipped`.
- The Test Events tab offers no action source for `system_generated`, so CRM events can't be previewed there; verify in the dataset Overview instead.
- After changing an env var in Vercel, redeploy — an un-redeployed token shows up as `Bad signature` (code 190).
- Lead-stage mapping in Events Manager is done after the first events arrive.

## Not yet

- `lead_id` for Meta Lead Ads forms (we don't run them; the field is wired if `attribution.meta_lead_id` ever gets set).
- `fbp` cookie: stored per web visitor but not yet linked to contacts.
