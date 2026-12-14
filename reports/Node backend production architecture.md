# Run one modular monolith, two processes

The best-supported production shape for a small team is a modular monolith: one Docker image, run as separate API and worker processes, with MongoDB as the only source of truth. Redis holds shared short-lived state such as rate limits, locks and token families. RabbitMQ carries background work that must survive a crash, fed by a transactional outbox in MongoDB. Run it on Node 26 LTS, and prefer managed or three-node MongoDB, because a single-node replica set gives you transactions but not availability. Most of the security gain comes from a few specific controls: validated input, per-account login limits, strict JWT checks, rotated refresh tokens and current patch levels. No single published standard defines this stack. The design below combines vendor documentation, OWASP, NIST and IETF guidance with engineering judgement.

**How to read this report.** Paragraphs marked **Sourced** state what the cited documents say. Paragraphs marked **Recommended** are judgement, and their numbers are starting points rather than benchmarks. Versions were checked on 14 December 2026.

## One image and two processes suit a small team

**Sourced.** Martin Fowler advises against starting new projects with microservices, which is expert opinion rather than measured evidence ([Fowler](https://martinfowler.com/bliki/MonolithFirst.html)). **Node 26 became LTS on 28 October 2026 and is supported to April 2029**; Node 24 is in maintenance until April 2028 ([Node release schedule](https://github.com/nodejs/Release/blob/main/schedule.json)). MongoDB 8.0 is supported to October 2029 ([MongoDB](https://www.mongodb.com/legal/support-policy/lifecycles)). MongoDB 9.0 is out, but Mongoose's compatibility table stops at 8.x ([Mongoose](https://github.com/Automattic/mongoose/blob/master/docs/compatibility.md)).

**Recommended.** Start the API and the worker from the same image with different commands, and run cron only in the worker. Modules should call each other through exported services, never through another module's models. Adopt each component only when its trigger applies:

| Component | Choose | Add it when |
|---|---|---|
| Database | MongoDB 8.0 replica set | Always; move to 9.0 once Mongoose lists it |
| Shared state | Redis 8 | You run more than one API process, or need shared limits, locks or sessions |
| Redis client | ioredis 6 with Socket.IO's adapter; otherwise node-redis 6 | With Redis |
| Broker | RabbitMQ 4.4, quorum queues | Payments, email or other work must survive a crash |
| Broker client | `rabbitmq-client` 5.2; amqplib 2.4 if already in use | With RabbitMQ |
| Logging | Pino to stdout | Always |

The broker is the most debatable row. If volume is low, a worker that polls the outbox collection directly removes a whole service to operate. Add RabbitMQ when you need fan-out, backpressure or independent consumers, and avoid running Redis queues alongside it.

## Redis and RabbitMQ need explicit failure rules

**Sourced: Redis.** Redis recommends node-redis for new projects ([ioredis README](https://github.com/redis/ioredis)), while Socket.IO warns that node-redis has trouble restoring subscriptions and suggests ioredis ([Socket.IO](https://socket.io/docs/v4/redis-adapter/)). Rate limiting **fails closed by default**: store errors go to the Express error handler unless `passOnStoreError` is true ([express-rate-limit](https://express-rate-limit.mintlify.app/reference/configuration)). A Redis lock can have two holders after a failover, so Redis advises fencing tokens ([Redis](https://redis.io/docs/latest/develop/clients/patterns/distributed-locks/)).

**Sourced: RabbitMQ.** Since 4.3, `basic.nack` requeues no longer count towards a quorum queue's delivery limit, so **a nack loop can run forever** ([RabbitMQ 4.3 notes](https://github.com/rabbitmq/rabbitmq-server/releases/tag/v4.3.0)). The same generation adds native delayed retry ([quorum queues](https://www.rabbitmq.com/docs/quorum-queues)). Unroutable messages are still confirmed, so publishers need `mandatory` to notice them ([confirms](https://www.rabbitmq.com/docs/confirms)).

**Sourced: webhooks.** Stripe requires the raw body for verification, advises returning 2xx before complex logic, and does not guarantee event order ([Stripe](https://docs.stripe.com/webhooks)). An outbox relay can publish twice, so consumers must be idempotent ([microservices.io](https://microservices.io/patterns/data/transactional-outbox.html)).

**Recommended.** Let general routes fail open when Redis is down, but make login, OTP, reset and token refresh fail closed with a 503. Keep tokens and locks on a `noeviction` Redis with AOF enabled, separate from any cache. Treat cron locks as a way to reduce duplicate work, not as a correctness guarantee; a unique `(job, scheduledFor)` row in MongoDB is the real guard.

For payments, use this path: verify the signature, then insert the event ID and an outbox row in one MongoDB transaction, then return 200. Return 200 for duplicates and 5xx if persistence fails. The relay marks a row sent only after a publisher confirm. The consumer inserts a unique `(consumer, messageId)` in the same transaction as the business write, acknowledges after commit, and refetches Stripe state instead of trusting event order. Use durable quorum queues with a dead-letter exchange, a delivery limit of 5 and delayed retry from 5 seconds to 5 minutes. A single RabbitMQ node gives durability on disk, not high availability.

## Security depends on a few strict controls

**Sourced: passwords and OTPs.** For new systems OWASP sets argon2id at a minimum of 19 MiB memory, two iterations and one lane, and treats bcrypt as legacy ([OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)). Node's bcrypt ignores everything past **72 bytes** ([bcrypt](https://github.com/kelektiv/node.bcrypt.js)). NIST requires **at least 15 characters for password-only login**, allowing 8 only as part of MFA, plus a blocklist check. It also says that issuing a new OTP must not reset the failure count ([NIST](https://pages.nist.gov/800-63-4/sp800-63b.html)). OWASP says to count failures per account, not only per IP ([OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)).

**Sourced: tokens.** JWT verification must allow-list algorithms, validate issuer and audience, and keep token kinds mutually exclusive ([RFC 8725](https://www.rfc-editor.org/rfc/rfc8725.html)). Refresh tokens for public clients must be rotated or sender-constrained, with replay revoking the active token ([RFC 9700](https://www.rfc-editor.org/rfc/rfc9700.html#section-4.14.2)). Google sign-in should key on `sub`, not email ([Google](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token)).

**Sourced: Express 5 and Mongoose.** `req.query` is now a getter ([Express](https://expressjs.com/en/guide/migrating-5.html)). In the research tests, `express-mongo-sanitize` 2.2.0, whose [source](https://unpkg.com/express-mongo-sanitize@2.2.0/index.js) assigns to it, returned a 500 on every request with a query object. Mongoose's `sanitizeFilter` is off by default in the same tests and had several bypasses, the latest fixed in 9.12.2 ([advisory](https://osv.dev/vulnerability/GHSA-25v4-hrwm-qj9f)). `trust proxy: true` accepts a client-spoofable address unless the proxy overwrites the header ([Express](https://expressjs.com/en/guide/behind-proxies.html)).

**Recommended.** Validate every input with strict Zod schemas into new objects, and never pass `req.body` or `req.query` to a model. Add `sanitizeFilter` and `strictQuery: 'throw'` as the second layer, after auditing existing queries: `sanitizeFilter` also neutralises your own operators unless wrapped in `mongoose.trusted()`. Check ownership on every ID lookup.

Use argon2id for new systems. Keep existing bcrypt hashes, reject passwords over 72 bytes, and rehash at login. Issue 15-minute access tokens and opaque 7 to 30 day refresh tokens, stored only as hashes. Rotate them atomically and revoke the whole family on reuse. Give OTPs a 10-minute expiry, five attempts and a daily account cap, and consume them in one atomic update. Set `trust proxy` to the exact hop count and CORS to an exact-origin list.

Enforce patch floors in the lockfile, because Express 5.3.0's own ranges admit vulnerable versions:

| Package | Minimum | Reason |
|---|---|---|
| body-parser | 2.4.0 | [DoS](https://osv.dev/vulnerability/GHSA-27r3-jxmh-p828) |
| qs | 6.16.1 | [DoS](https://osv.dev/vulnerability/GHSA-6pq8-jhm2-2vcw) |
| mongoose | 9.12.2 | [Filter bypass](https://osv.dev/vulnerability/GHSA-25v4-hrwm-qj9f) |
| express-rate-limit | 8.6.0 | [Bypass fixed in 8.2.2](https://osv.dev/vulnerability/GHSA-46wh-pxpv-q5gq); 8.6.0 is needed by [rate-limit-redis 6](https://github.com/express-rate-limit/rate-limit-redis/blob/main/changelog.md) |

## Containers should be locked down and drain cleanly

**Sourced.** Node's Docker guidance calls for the non-root `node` user, a memory limit, an init process and a direct `node` command, because npm swallows signals ([docker-node](https://github.com/nodejs/docker-node/blob/main/docs/BestPractices.md)). Published ports are insecure by default ([Docker](https://docs.docker.com/engine/network/port-publishing/)), and the Redis image disables protected mode ([Redis image](https://hub.docker.com/_/redis)). MongoDB recommends keyfile authentication only for development and testing, and X.509 for production ([MongoDB](https://www.mongodb.com/docs/manual/tutorial/deploy-replica-set-with-keyfile-access-control/)). typescript-eslint requires TypeScript below 6.1 ([npm](https://registry.npmjs.org/typescript-eslint/latest)).

**Recommended: images and network.** Build in stages on a Debian slim image pinned by digest, such as `node:26.15.0-trixie-slim`. Run the app read-only with all capabilities dropped. Publish only the proxy, keep datastores on an internal network, and give the API and worker outbound access for payments and email. Compose is reasonable for one host, but it is not a high-availability platform.

**Recommended: lifecycle.** Keep liveness independent of every dependency, and have readiness check MongoDB and other essentials. On SIGTERM, fail readiness, pause briefly, close HTTP and sockets, stop consumers, then close RabbitMQ, Redis and MongoDB in that order. Force exit at about 25 seconds, inside a 30-second grace period.

**Recommended: data and delivery.** Disable `autoIndex` in production and apply reviewed index changes as a one-shot job before rollout. Start `maxPoolSize` at 20 for the API and 10 for the worker, use `lean()` for reads, and cap pages at 100. Redact credentials in logs and carry a request ID through messages. Stay on TypeScript 6.0. CI should lint, type-check, test against a replica set, build, scan and push by commit SHA. Test backup restores on a schedule.

## What remains unproven

Four points need testing before you rely on them. The Compose recipe behind the container advice, including replica-set initiation, came from reading entrypoint source and was never run. The Redis and RabbitMQ settings came from documentation, not tests. No source confirms that Socket.IO's Redis adapter 8.3.0 works with ioredis 6's RESP3 default, so test reconnects or set `protocol: 2`. MongoDB 9.0 support is contradictory: the underlying driver declares it ([driver source](https://github.com/mongodb/node-mongodb-native/blob/v7.9.1/src/cmap/wire_protocol/constants.ts)), but Mongoose's table does not.

## Conclusion

The harder question for this stack is what happens when each part fails or repeats itself, not which tools to pick. Redis may vanish, RabbitMQ may redeliver, Stripe may send events twice and locks may have two holders. Keeping correctness in MongoDB transactions and unique indexes makes each of those survivable, and lets a small team add or remove the other services without risking data.

That sets the order of work: patch floors, input validation and authentication first; then idempotent webhooks, the outbox and tested backups; then container hardening and clean shutdown. Add RabbitMQ and multi-node scaling last, when measured load or a real reliability need justifies them.
