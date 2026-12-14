# Redis and RabbitMQ in production (versions checked on npm/GitHub 2026-12-14)

## 1. ioredis vs node-redis

### Takeaway
Redis recommends node-redis for new projects. Socket.IO recommends ioredis. If you use Socket.IO's Redis adapter, standardise on ioredis 6; otherwise use node-redis 6.

### Cited Findings
- `redis` 6.4.0, `ioredis` 6.2.0; both need Node >=20 — [npm redis](https://www.npmjs.com/package/redis), [npm ioredis](https://www.npmjs.com/package/ioredis)
- ioredis is maintained "best-effort"; "for new projects, node-redis is the recommended client" — [ioredis README](https://github.com/redis/ioredis)
- Both v6 majors default to RESP3. ioredis keeps v5 reply shapes; `protocol: 2` restores the old wire protocol. With its offline queue off, send commands from `ready`, not `connect` — [ioredis v6 guide](https://github.com/redis/ioredis/wiki/Upgrading-from-v5-to-v6), [node-redis v6 guide](https://github.com/redis/node-redis/blob/master/docs/v5-to-v6.md)
- ioredis defaults: backoff capped at 5 s plus jitter, offline queue on, `maxRetriesPerRequest` 20 (`null` = no limit) — [README](https://github.com/redis/ioredis)
- node-redis equivalents: `socket.reconnectStrategy` (2 s cap plus jitter), `disableOfflineQueue` (false), `commandOptions.timeout` (5000 ms), `commandsQueueMaxLength`. There is no `maxRetriesPerRequest` in its option table — [config](https://github.com/redis/node-redis/blob/master/docs/client-configuration.md)
- node-redis exits the process if no `error` listener is registered — [README](https://github.com/redis/node-redis)

### Inferences
- Use separate connections. Request path: `maxRetriesPerRequest: 1`, `enableOfflineQueue: false`, `commandTimeout` ~500 ms. Pub/Sub: defaults. Blocking consumers: `maxRetriesPerRequest: null`.

## 2. express-rate-limit + rate-limit-redis

### Takeaway
Use 8.7.6 with 6.0.2. The default is fail-closed; choose per route.

### Cited Findings
- `rate-limit-redis` 6 requires `express-rate-limit` >=8.6.0. 6.0.2 recovers if Redis was down at init; 6.0.1 stopped accidental double counts — [changelog](https://github.com/express-rate-limit/rate-limit-redis/blob/main/changelog.md)
- ioredis: `sendCommand: (cmd, ...args) => client.call(cmd, ...args)`. node-redis: `(...args) => client.sendCommand(args)`. Clusters use `sendCommandCluster` — [README](https://github.com/express-rate-limit/rate-limit-redis)
- `passOnStoreError: false` (default) sends store errors to the Express error handler; `true` lets requests through and logs — [config](https://express-rate-limit.mintlify.app/reference/configuration)
- IPv6 is grouped by /56 by default. A custom `keyGenerator` falling back to IP must use `ipKeyGenerator(req.ip)`, not raw `req.ip` — [config](https://express-rate-limit.mintlify.app/reference/configuration)

### Inferences
- Fail open on general routes; fail closed on login, OTP and password reset (map to 503).
- Give each limiter its own store instance and `prefix`. Set `trust proxy` to the exact hop count. Exempt the Stripe webhook.

## 3. RabbitMQ clients and topology

### Takeaway
Use `rabbitmq-client` 5.2.0 for the least reconnect code, or `amqplib` 2.4.4 with its new built-in recovery. `amqp-connection-manager` is now hard to justify.

### Cited Findings
- amqplib 2 bundles TypeScript types (drop `@types/amqplib`) — [changelog](https://github.com/amqp-node/amqplib/blob/main/CHANGELOG.md)
- amqplib recovery is opt-in: `connect(url, { recovery: { initialMaxRetries: 5, maxRetries: Infinity, setup } })`. Recreate channels, topology and consumers in `setup`. An `error` listener is still mandatory — [README](https://github.com/amqp-node/amqplib)
- `rabbitmq-client` `Consumer`/`Publisher` re-run setup after connection loss. Set `confirm: true` and `maxAttempts` (default 1, no retries). RabbitMQ >=4.1 needs >=5.0.3 — [README](https://github.com/cody-greene/node-rabbitmq-client)
- `amqp-connection-manager` 5.0.1 (Node >=22) buffers unsent messages in memory — [README](https://github.com/jwalton/node-amqp-connection-manager)
- Server: RabbitMQ 4.4.2 — [releases](https://github.com/rabbitmq/rabbitmq-server/releases)
- Quorum queues: default delivery limit 20; default 3 replicas; no global QoS; confirm only after a quorum has the message — [docs](https://www.rabbitmq.com/docs/quorum-queues)
- **4.3+ gotcha:** the limit counts only failed deliveries. `basic.nack` requeues and consumer timeouts don't count, so nack loops can be endless. Use `reject(requeue=true)` — [4.3 notes](https://github.com/rabbitmq/rabbitmq-server/releases/tag/v4.3.0)
- In `rabbitmq-client` >=5.2.0, throwing or `REQUEUE` counts; `NACK` doesn't — [changelog](https://github.com/cody-greene/node-rabbitmq-client/blob/master/CHANGELOG.md)
- Native delayed retry (4.3+): `x-delayed-retry-type` (`failed`/`returned`/`all`), `x-delayed-retry-min`, `x-delayed-retry-max` in ms; delay = min(min × delivery_count, max) — [docs](https://www.rabbitmq.com/docs/quorum-queues)
- At-least-once dead-lettering needs `dead-letter-strategy: at-least-once`, `overflow: reject-publish` and a DLX; set a max length — [docs](https://www.rabbitmq.com/docs/quorum-queues)
- Unroutable messages are still confirmed; publish with `mandatory` and handle `basic.return`. Prefetch 100–300 usually gives best throughput — [confirms](https://www.rabbitmq.com/docs/confirms)

### Inferences
- Start with prefetch 10–20 for slow I/O handlers. Use separate publish and consume connections.
- Baseline: durable quorum queue, DLX, `delivery-limit` 5, delayed retry `failed` 5 s to 5 min, persistent messages with `messageId`. Prefer policies to queue arguments, which can't change after declaration.
- Before 4.3, use TTL retry queues that dead-letter back to the work queue.

## 4. Stripe webhooks, outbox, cron lock

### Takeaway
Verify, then in one MongoDB transaction insert the event ID and an outbox row, then return 200. A relay publishes with confirms; consumers deduplicate.

### Cited Findings
- `stripe` 23.3.0 — [npm](https://www.npmjs.com/package/stripe)
- Verification needs the raw body. Return 2xx before complex logic, and process through a queue. Live retries last up to three days — [Stripe](https://docs.stripe.com/webhooks)
- Deduplicate on event ID. Separate Event objects can also duplicate: compare `data.object.id` + `event.type`. Order isn't guaranteed, and `created` must not be used for ordering — [Stripe](https://docs.stripe.com/webhooks)
- An outbox relay may publish twice, so consumers must be idempotent — [microservices.io](https://microservices.io/patterns/data/transactional-outbox.html)
- Change streams emit only majority-committed changes and need a replica set; resuming fails if the oplog no longer holds the token — [MongoDB](https://www.mongodb.com/docs/manual/changeStreams/)
- Lock: `SET key <random> NX PX ttl`; release with `DELEX key IFEQ <random>` (Redis 8.4+) or compare-and-delete Lua. Async replication can give two holders after failover; Redis advises fencing tokens — [Redis](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)
- `redlock` is still 5.0.0-beta.2 (2022) — [npm](https://www.npmjs.com/package/redlock)

### Inferences
- Mount `express.raw({ type: 'application/json' })` on the webhook route before `express.json()`. Return 200 on duplicate key, 5xx if persistence fails.
- Outbox: `{_id, type, payload, status, attempts, nextAttemptAt, lockedUntil}`. Claim with `findOneAndUpdate`; mark sent only after the confirm. Polling is the safe base; change streams only cut latency.
- Consumer: insert unique `(consumer, messageId)` in the same transaction as the business write; ack after commit. Refetch Stripe state instead of trusting event order.
- A cron lock only reduces duplicate work. Jobs must stay idempotent, for example a unique `(job, scheduledFor)` row in MongoDB.

## 5. Refresh-token rotation

### Takeaway
Store one Redis record per token family, rotate it atomically, and revoke the family on reuse.

### Cited Findings
- Public clients MUST use sender-constrained tokens or rotation. On replay the server revokes the active token. A grant ID inside the token MUST be integrity-protected. Tokens SHOULD expire on inactivity, and MAY be revoked on password change or logout — [RFC 9700 §4.14](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14)
- OWASP: rotate and invalidate old tokens immediately; combining with DPoP/mTLS adds depth — [OWASP](https://cheatsheetseries.owasp.org/cheatsheets/OAuth2_Cheat_Sheet.html)
- Auth0 invalidates the whole family on reuse — [Auth0](https://auth0.com/docs/secure/tokens/refresh-tokens/refresh-token-rotation)

### Inferences
- Token: signed `familyId.secret`. Key `rt:fam:{familyId}` holds `userId`, `currentHash` (SHA-256), `absoluteExp`; TTL = min(idle, absolute).
- One Lua script: family missing → 401; hash matches → swap hash and reset TTL; mismatch → delete family, 401, alert. Separate GET and SET calls race.
- Parallel tabs trigger false reuse: make the client single-flight. A few seconds' grace for the previous hash helps but weakens detection.
- Keep a per-user family set for logout-all. Use `noeviction` and AOF, apart from cache Redis. If Redis is down, refuse refresh.

## 6. Socket.IO Redis adapter

### Takeaway
Use `@socket.io/redis-adapter` 8.3.0 (sharded) with ioredis. Sticky sessions are still required unless HTTP long-polling is off.

### Cited Findings
- `socket.io` 4.8.4; the adapter's last release was March 2024 — [npm](https://www.npmjs.com/package/@socket.io/redis-adapter)
- The sharded adapter is recommended for new work: Redis 7+, `ioredis` >=5.9.0 with `shardedSubscribers` — [docs](https://socket.io/docs/v4/redis-adapter/)
- The docs warn that `redis` has trouble restoring subscriptions after reconnect and suggest ioredis. Connection state recovery is unsupported. If Redis is down, only same-server clients get packets — [docs](https://socket.io/docs/v4/redis-adapter/)
- Without sticky sessions, polling gets HTTP 400s. WebSocket-only clients don't need them, but lose the fallback — [docs](https://socket.io/docs/v4/using-multiple-nodes/)

### Inferences
- If you need state recovery, evaluate `@socket.io/redis-streams-adapter` 0.3.1 (pre-1.0).
- Install the scoped name: unscoped `socket.io-redis-adapter` on npm comes from a different publisher.

### Gaps
- No source confirms adapter 8.3.0 against ioredis 6's RESP3 default. Test reconnects, or set `protocol: 2` on those connections.
- Not run: every configuration here is from docs, not a test. Numbers under Inferences are starting points.
- Stripe publishes no exact webhook timeout on the page read.
