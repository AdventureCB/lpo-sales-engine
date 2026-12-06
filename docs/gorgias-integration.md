# Gorgias (team@ email) in the Sales Engine

*v1, 2026-12-05. Built from Kyle's decisions of 12/5 after the API research.*

Goal: reps handle team@ email without opening Gorgias, every email lands on the right deal page (open or closed), and new senders become routed leads. Gorgias stays the mail transport and the CS tool; the Sales Engine is the rep's surface.

## Kyle's decisions (12/5)

1. Mailbox: team@ only (setup confirms what Gorgias actually has connected).
2. No sales/CS split for now: **every** ticket is mirrored and attached to the deal (open or closed) so CS history shows on deal pages. CS moves into the Sales Engine later.
3. Per-rep Gorgias API keys so replies carry the rep's name and credit their activity.
4. HTTP integrations (webhooks) are created by the Sales Engine via the API.
5. Unmatched senders become deals automatically. If the sender is in the Demo Finder data (`camper_owners`), they're a customer from before the new system → contact + **won** deal ("Existing customer"); otherwise the `gorgias` intake engine creates a routed open deal.

## Pieces

| Piece | Where |
|---|---|
| Mirror tables | `gorgias_tickets`, `gorgias_messages`, `gorgias_webhook_log`, `gorgias_settings` (migration 00203) |
| Client + sync + actions | `lib/gorgias.ts` (`syncTicket`, `matchTicket`, `reconcile`, `setupIntegrations`, `replyToTicket`, `updateTicket`, `linkTicketToDeal`) |
| Webhook target | `POST /api/webhooks/gorgias?event=…` — bearer secret from Vault (`gorgias_webhook_secret`), 200 first, sync after response |
| Safety net | `GET /api/cron/gorgias-reconcile` hourly (pg_cron `gorgias-reconcile-hourly`), walks tickets updated since last run −2h; `?since=ISO` backfills |
| Setup | `GET/POST /api/admin/gorgias/setup` (admin): verifies the account key, lists mailboxes, creates/refreshes the 3 HTTP integrations |
| Per-rep keys | `GET/POST/DELETE /api/me/gorgias-key` → Vault `gorgias_key_<email>`; card on My Profile |
| Inbox UI | `/inbox` (`InboxWorkspace`): tickets · thread · rail; reply / note / close / reopen / assign me / link deal / create deal |
| Intake engine | `intake_sources` adapter `gorgias` ("team@ Email"): note on open deals, reopen closed unless won / lost <14d, pool round-robin, native (no Pipedrive) |
| Timeline | each message → `crm_activities` (`type email`, `pd_key gorgias:<message id>`, meta `{gorgias, ticket_id, message_id, direction, mailbox:"team@"}`); internal notes → `type note` |
| Reply reminder | customer message on an open ticket → one open past-due task per contact (`meta.inbound_email`, `mailbox:"gorgias"`), actor = deal owner; resolved by the next agent reply |
| Engagement | `/inbox` is a tracked surface ("Email inbox") — time there is work, not idle |

## Environment (Vercel, both never in chat/repo)

- `GORGIAS_API_USER` — login email the account key belongs to (an admin user).
- `GORGIAS_API_KEY` — that user's REST API key (Gorgias: avatar → Settings → REST API → Create API key).
- `GORGIAS_DOMAIN` — optional; defaults to `lonepeakoverland.gorgias.com`.

The webhook secret and per-rep keys are generated/stored in Supabase Vault via the `rep_secret_*` RPCs (service role only).

## Go-live steps

1. Kyle adds `GORGIAS_API_USER` + `GORGIAS_API_KEY` in Vercel → redeploy.
2. `GET /api/admin/gorgias/setup` → confirms the key works (`me`) and shows the mailboxes Gorgias has.
3. `POST /api/admin/gorgias/setup` → creates `LPO Sales Engine — ticket-created / ticket-message-created / ticket-updated` HTTP integrations pointing at the webhook, records the team@ `integration_id` for replies.
4. `GET /api/cron/gorgias-reconcile?since=<30 days ago>` (cron secret) → initial backfill; repeat with an older `since` to go further back (paced ~1 ticket/0.7s; ≈100 tickets per run).
5. Reps paste their own key on My Profile.

## Matching rules (`matchTicket`)

1. Any customer email (primary or channel) that is **not** `@lonepeakoverland.com` → existing CRM contact → their open deal, else latest deal. (Internal addresses never absorb a thread — same guard as the Gmail sync.)
2. Else email in `camper_owners` → create contact + deal `status won` (won_at = camper order date, source "Existing customer", unassigned).
3. Else, if the customer wrote first → `processIntake` with the `gorgias` engine (externalId `ticket:<id>`), deal routed like any lead, intake note = subject + first message.
4. Agent-started threads to unknown addresses stay unlinked; a rep links or creates from the rail.

A link is sticky: later syncs don't re-match unless a rep relinks. Linking rewrites the ticket's timeline rows to the chosen deal.

## Gorgias API facts we rely on

- Basic auth `email:api_key`; key acts as that user (attribution). 40 req / 20 s per key → one 429 retry honouring `Retry-After`, reconcile paced.
- `POST /api/tickets/{id}/messages` with `channel:"email"`, `from_agent:true`, `source.from` = team@, `integration_id` = the mailbox → Gorgias sends the email. `public:false` + `channel:"internal-note"` = note.
- HTTP integrations: no payload signature → we set `Authorization: Bearer <vault secret>` and compare constant-time; 5 s timeout; no retries on error responses → always 200 fast + hourly reconcile; the trigger name isn't in the payload → one integration per trigger, name in our template.
- `GET /api/users/0` = the authenticated user (used to verify keys).

## Not yet

- Rich-text composer / signatures (replies are plain text → paragraphs).
- Attachments on outbound replies (API supports URLs; UI not built).
- Macros import from Gorgias; AI reply assist for email; sales-vs-CS views; CS working here.
