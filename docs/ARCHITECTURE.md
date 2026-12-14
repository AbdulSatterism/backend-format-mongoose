# Architecture

A modular monolith. One codebase and one Docker image run as two processes:

```
 clients ──► API (src/server.ts) ──────► MongoDB    users, subscriptions
 Stripe  ──►   HTTP + Socket.IO  ──────► Redis      sessions, OTP, rate limits, locks
                    │ publish
                    ▼
                RabbitMQ ──► worker (src/worker.ts) ──► SMTP, Stripe, MongoDB
                             queue consumers + cron
```

Both processes are stateless, so you can run several of each. The exception is
`uploads/`, which is a local directory. To run the API on more than one host,
replace `src/shared/storage.ts` with S3 or similar.

## Folders

| Path | Contents |
| --- | --- |
| `src/config` | Environment, validated at startup. The only place that reads `process.env` |
| `src/infra` | Connections: MongoDB, Redis, RabbitMQ, Socket.IO, shutdown |
| `src/jobs` | One file per queue: message schema, `enqueue…` and consumer |
| `src/app/middlewares` | auth, validation, rate limits, uploads, errors |
| `src/app/modules/<name>` | route → validation → controller → service → model |
| `src/shared` | Logger, email, storage, response helper |
| `tests` | Integration tests against real MongoDB, Redis and RabbitMQ |

## Rules for new code

1. **Every route with input uses `validateRequest(schema)`.** It replaces
   `req.body`, `params` and `query` with the parsed result and strips unknown
   keys. That is what prevents mass assignment (`{"role": "ADMIN"}`).
2. **Query operators need `trusted()`.** `sanitizeFilter` is on, so
   `{ age: { $gt: 5 } }` must be `{ age: trusted({ $gt: 5 }) }`. Never wrap
   client input in it.
3. **Set passwords with `user.save()`, never an update query.** The hash is made
   in the save hook.
4. **Slow or external work goes to a queue.** Handlers must be idempotent,
   because a message can arrive more than once.
5. **Throw `AppError` for expected failures.** Any other error becomes a generic
   500, and its details go only to the log.

## Sessions

Login creates a session in Redis. Access tokens (15 min) and refresh tokens
(30 days) carry its id, so logout, a password change and account deletion take
effect at once. Refresh tokens are single-use. Using an old one ends the
session, except within 10 seconds, which allows for parallel tabs and retries.

The role is read from the access token. If you add an endpoint that changes
roles, call `AuthService.revokeEverywhere(userId)` in it.

## Queues

| Queue | Producer | Consumer |
| --- | --- | --- |
| `email.send` | OTP service | sends by SMTP, 5 at a time |
| `stripe.events` | Stripe webhook | re-reads the subscription from Stripe and stores it, one at a time |

A failed job moves to `<queue>.retry`, comes back after 30 seconds, and after 5
failures (120 for Stripe, about an hour) lands in `<queue>.dlq`. **Set an alert on messages in the `.dlq`
queues**; nothing reads them automatically.

The Stripe worker never trusts an event's contents. It treats the event as a
hint that something changed and reads the current state, so duplicated and
reordered events are harmless. Every 6 hours, reconciliation also reads the last
7 days of subscriptions from Stripe, which repairs lost events. No outbox is needed, because the API never writes
to MongoDB and publishes as one unit: Stripe retries a webhook that could not be
queued, and a user can request another code.

## When a dependency is down

| Down | Effect |
| --- | --- |
| Redis | Logged-in requests fail, because sessions cannot be checked |
| RabbitMQ | The API keeps working; new emails fail; Stripe retries its webhooks |
| MongoDB | Most requests fail |

`/health/ready` returns 503 in all three cases, and `/health/live` stays 200.

## Production checklist

- Put a TLS proxy in front, and set `TRUST_PROXY` to the number of proxies.
- Prefer managed MongoDB with replicas. The one in `compose.yaml` is a single
  node without backups, and it uses the root account.
- Back up MongoDB and test a restore.
- Run `npm run db:setup` before each release (Compose does this). It fails if
  the `users` collection has duplicate emails, so merge those first.
