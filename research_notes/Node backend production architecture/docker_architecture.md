# Docker, operations and code architecture (checked 14 Dec 2026)

## Node.js version and Dockerfile

### Takeaway
Use Node 26 LTS: `node:26.15.0-trixie-slim`, pinned by digest. `24.24.0-trixie-slim` is the conservative fallback.

### Cited Findings
- Node 26 became LTS 2026-10-28 (EOL 2029-04). 24 is in maintenance (EOL 2028-04); 22 ends 2027-04 — [Release schedule](https://github.com/nodejs/Release/blob/main/schedule.json)
- 26.15.0 and 24.24.0 were released 2026-12-07 — [Node dist index](https://nodejs.org/dist/index.json); slim/alpine tags exist — [Docker Hub](https://hub.docker.com/_/node/tags)
- Official guidance: `NODE_ENV=production`, `USER node` (uid 1000), memory limit, an init (`--init` or dumb-init), and `CMD ["node", ...]` because npm swallows signals — [docker-node](https://github.com/nodejs/docker-node/blob/main/docs/BestPractices.md)
- Alpine uses musl and is about 25% smaller than slim — [docker-node README](https://github.com/nodejs/docker-node#nodealpine)
- bcrypt 6.0.0 ships prebuilt glibc and musl binaries for x64/arm64, so neither base needs a compiler. Only the first 72 **bytes** of a password are used — [bcrypt](https://github.com/kelektiv/node.bcrypt.js)

### Inferences
- Choose slim: the size saving does not justify musl compatibility risk.
- Stages, all on the same base: `deps` (`npm ci`) → `build` (`tsc`) → `prod-deps` (`npm ci --omit=dev`) → `runtime` (copy prod `node_modules` + `dist`). Do not use `--ignore-scripts` without testing native modules.
- Use `init: true` in Compose **or** dumb-init in the image, not both.
- Healthcheck without curl: `node -e "fetch('http://127.0.0.1:3000/health/live').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"`.
- `.dockerignore`: `.env*`, `.git`, `node_modules`, `dist`, logs.
- Repo gotchas: remove the self-referencing `file:` dependency; rotating log files will fail under `read_only`.

## Compose: MongoDB, Redis, RabbitMQ

### Takeaway
Use `mongo:8.0.40-noble`, `redis:8.12.2-trixie`, `rabbitmq:4.4.1-management`. Publish no datastore ports.

### Cited Findings
- Tags exist: [mongo](https://hub.docker.com/_/mongo/tags), [redis](https://hub.docker.com/_/redis/tags), [rabbitmq](https://hub.docker.com/_/rabbitmq/tags)
- MongoDB 8.0 is supported to Oct 2029, 9.0 (Sept 2026) to Oct 2031, 7.0 to Aug 2027 — [Lifecycle](https://www.mongodb.com/legal/support-policy/lifecycles)
- Conflict on 9.0: Mongoose's table stops at 8.x — [Mongoose](https://github.com/Automattic/mongoose/blob/master/docs/compatibility.md); but Mongoose 9.13.4 uses driver ~7.9 ([npm](https://registry.npmjs.org/mongoose/9.13.4)), which declares 9.0 support — [driver](https://github.com/mongodb/node-mongodb-native/blob/v7.9.1/src/cmap/wire_protocol/constants.ts)
- Keyfiles must have no group/world permissions and be owned by the mongod user. MongoDB recommends them only for dev/test, X.509 for production — [MongoDB](https://www.mongodb.com/docs/manual/tutorial/deploy-replica-set-with-keyfile-access-control/)
- First-run init strips `--replSet`/`--keyFile`, so `rs.initiate()` cannot run from `/docker-entrypoint-initdb.d` — [entrypoint](https://github.com/docker-library/mongo/blob/master/docker-entrypoint.sh)
- RabbitMQ 4.4 community support ends Jul 2027; 4.3 ends Jan 2027 — [RabbitMQ](https://www.rabbitmq.com/release-information)
- Since 4.3, transient non-exclusive queues are rejected by default, and `basic.nack` requeues no longer count towards quorum-queue `delivery-limit` (risk: infinite redelivery) — [4.3.0 notes](https://github.com/rabbitmq/rabbitmq-server/releases/tag/v4.3.0)
- `RABBITMQ_DEFAULT_PASS_FILE` makes the container **exit with an error** — [entrypoint](https://github.com/docker-library/rabbitmq/blob/master/docker-entrypoint.sh). Set a stable hostname, since data is keyed by node name — [image docs](https://hub.docker.com/_/rabbitmq)
- The Redis image disables protected mode; set a password — [image docs](https://hub.docker.com/_/redis)
- `depends_on` waits for readiness only with `condition: service_healthy` — [Docker](https://docs.docker.com/compose/how-tos/startup-order/)
- Published ports are insecure by default — [Docker](https://docs.docker.com/engine/network/port-publishing/); `internal: true` isolates a network externally — [Docker](https://docs.docker.com/reference/compose-file/networks/#internal)

### Inferences
- Mongo entrypoint: `install -m 400 /run/secrets/mongo_keyfile /tmp/keyfile && exec docker-entrypoint.sh mongod --replSet rs0 --keyFile /tmp/keyfile --bind_ip_all`. This avoids bind-mount permission failures, notably on Windows. The secret must be readable by uid 999.
- Initiate from an authenticated healthcheck or one-shot service, with member host `mongo:27017` (not `localhost`). Healthy means `db.hello()` returns `setName === "rs0"` **and** `isWritablePrimary`; the latter alone also passes on the temporary init server.
- URI: `mongodb://app:…@mongo:27017/app?replicaSet=rs0&authSource=admin`. From the host, add `directConnection=true`. Use a least-privilege app user.
- One node enables transactions, not high availability. Prefer managed or three-node MongoDB in production, plus tested backups.
- Other healthchecks: `redis-cli ping` (grep `PONG`); `rabbitmq-diagnostics -q check_running && rabbitmq-diagnostics -q check_local_alarms` ([documented](https://www.rabbitmq.com/docs/monitoring)), 30s interval.
- Networks: `edge` (proxy, API) and internal `data`. Worker and API need an egress-capable network for payments/email.
- App: `read_only: true`, `tmpfs: [/tmp]`, `cap_drop: [ALL]`, `security_opt: ["no-new-privileges:true"]`, memory/PID limits. Datastores: run as the image's non-root user before dropping all capabilities, because root entrypoints need chown/setuid.
- Redis: `noeviction` for queues/locks; enable AOF if data matters.
- Do not run both Redis queues and RabbitMQ unless both are needed.

### Gaps
- **The Compose recipe above is untested.** It was derived from entrypoint source; validate it on a fresh volume.

## Architecture

### Takeaway
Modular monolith, one image, separate API and worker processes.

### Cited Findings
- Fowler: do not start new projects with microservices — [MonolithFirst](https://martinfowler.com/bliki/MonolithFirst.html) (expert opinion)

### Inferences
- Override the command: `node dist/server.js` / `node dist/worker.js`. Run cron only in the worker, with a lock if scaled.
- Modules call each other through exported services, never another module's models. Order: route → validation → controller → service → repository/model.
- Use a transactional outbox for DB write + publish; make consumers idempotent.
- Run migrations/index sync as a one-shot job before rollout.

## Shutdown, health, logging

### Takeaway
Fail readiness first, drain, then close dependencies. Use pino to stdout.

### Cited Findings
- On SIGTERM: stop accepting requests, finish active ones, clean up, exit — [Express](https://expressjs.com/en/advanced/healthcheck-graceful-shutdown.html)
- `closeAllConnections()` is forceful and does not close WebSockets — [Node](https://nodejs.org/api/http.html#servercloseallconnections)
- Express recommends Pino — [Express](https://expressjs.com/en/advanced/best-practice-performance.html)
- Pino supports path redaction — [Pino](https://github.com/pinojs/pino/blob/main/docs/redaction.md); pino-http's default request id is only an integer, so set `genReqId` — [pino-http](https://github.com/pinojs/pino-http)

### Inferences
- Order: readiness 503 → short load-balancer delay → `server.close()` + Socket.IO close → stop consumers/cron, finish jobs → close RabbitMQ → Redis → Mongoose → flush logs → exit. Force exit at ~25s; `stop_grace_period: 30s`.
- `/health/live`: process only, never dependencies. `/health/ready`: Mongo ping and essential dependencies, with short timeouts.
- `uncaughtException`: log, then exit non-zero.
- Redact `req.headers.authorization`, `req.headers.cookie`, `res.headers["set-cookie"]`, and password/token/OTP fields. Never log raw bodies.
- Validate inbound `x-request-id` or generate a UUID; carry it through AsyncLocalStorage and message headers.
- Winston works; migrate for speed and simplicity, not necessity.

## Linting, tests, CI

### Takeaway
Keep TypeScript 6.0.x; TypeScript 7 does not yet suit this lint stack.

### Cited Findings
- npm latest: [eslint](https://www.npmjs.com/package/eslint) 10.17.0, [typescript-eslint](https://www.npmjs.com/package/typescript-eslint) 8.75.0, [vitest](https://www.npmjs.com/package/vitest) 5.1.2, [supertest](https://www.npmjs.com/package/supertest) 7.3.2, [mongodb-memory-server](https://www.npmjs.com/package/mongodb-memory-server) 12.0.0, [pino](https://www.npmjs.com/package/pino) 10.4.0, [pino-http](https://www.npmjs.com/package/pino-http) 11.0.0
- typescript-eslint requires TypeScript `<6.1.0` — [npm](https://registry.npmjs.org/typescript-eslint/latest). TypeScript 7.0 has no compiler API — [Microsoft](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
- ESLint 10 removed `.eslintrc` support — [ESLint](https://eslint.org/docs/latest/use/migrate-to-10.0.0). Use `eslint.config.mjs` with `defineConfig` — [typescript-eslint](https://typescript-eslint.io/getting-started/)
- Memory-server 12 defaults to MongoDB 8.3 — [migration guide](https://github.com/typegoose/mongodb-memory-server/blob/master/docs/guides/migration/migrate12.md)
- Express 5.3.0 fixes `qs` and `proxy-addr` CVEs — [Express](https://github.com/expressjs/express/blob/master/History.md)
- Current actions: [checkout](https://github.com/actions/checkout/releases) v7.0.1, [setup-node](https://github.com/actions/setup-node/releases) v7.2.0, [build-push](https://github.com/docker/build-push-action/releases) v7.4.0. Pin to full SHAs — [GitHub](https://docs.github.com/en/actions/reference/security/secure-use)

### Inferences
- Pin `typescript` to `~6.0.3`. Replace `.eslintrc`/`.eslintignore` and the `--ext`/`--ignore-path` script flags. Enable `no-floating-promises`.
- Use `MongoMemoryReplSet` for transactions and pin its binary to 8.0.40. Export `app` separately from `listen()`.
- CI: `permissions: contents: read`; `npm ci` → lint → `tsc --noEmit` → test → build → image build/scan → push by SHA.

## Mongoose performance

### Takeaway
Bound pools and pages, use `lean()` for reads, and manage indexes outside startup.

### Cited Findings
- `maxPoolSize` defaults to 100; `serverSelectionTimeoutMS` to 30s, and lowering it is discouraged with replica sets. `autoIndex` is not ideal for large production deployments — [Mongoose](https://mongoosejs.com/docs/connections.html)
- `lean()` skips document hydration (about 3x smaller in the docs' example) — [Mongoose](https://mongoosejs.com/docs/tutorials/lean.html)
- Parallel operations (`Promise.all`) inside a transaction are unsupported — [Mongoose](https://mongoosejs.com/docs/transactions.html)
- Unique partial indexes enforce uniqueness only on matching documents; a query must match the filter to use the index — [MongoDB](https://www.mongodb.com/docs/manual/core/index-partial/)

### Inferences
- Start with `maxPoolSize` 20 (API) and 10 (worker), then measure; total = pool × processes.
- Set `autoIndex: false` and `autoCreate: false` in production. Review `diffIndexes()` first: `syncIndexes()` also drops undeclared indexes.
- Default page 20, cap 100, stable sort with `_id` tiebreaker; use cursors for deep pages. Add `maxTimeMS`.
- Soft delete: unique `{email:1}` with `partialFilterExpression: {isDeleted:false}`; always write that field and include it in queries. Map error 11000 to HTTP 409.
- Lean results lack getters, virtuals and methods; whitelist output fields.

### Gaps
- Pool and page sizes are starting points, not benchmarked values.
