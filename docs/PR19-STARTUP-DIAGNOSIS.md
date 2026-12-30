# PR #19 startup failure: evidence and repair

The failure is a pre-existing Wrangler 4.92.0 request-proxy defect, reproduced
with both `21726cec25aaad1856115d10c572dcea1947ffa2` and
`9161ad9da543c08c192d67420c72091798c07304`. PR #19's authorization changes do
not introduce it. Both original versions build, start, serve the root page and
version endpoint, authenticate against a separate PostgreSQL 16.15 instance,
and execute the reconciliation readers successfully before the trigger.

## Original evidence

The complete deployment and independent audit reports were read from
`/home/liupp/v3-formal-release-20261229-9161ad9/DEPLOY_RECORD.md` and
`/home/liupp/v3-audit-9161ad9/HERMES-AUDIT.md`.

The failed Pod has since been removed. Current `logs --previous` and `describe`
return NotFound. The corresponding original terminal outputs were recovered
read-only from Hermes's saved tool results, including the pre-exit log,
`lastState.terminated.exitCode=1`, and the root Readiness probe's HTTP 500.
The persistent Wrangler log supplies the exception details that the empty
terminal error omitted:

```text
2026-12-29T06:11:32.015Z
Error in ProxyController: Error inside ProxyWorker
 Error
    at castErrorCause (/app/node_modules/wrangler/wrangler-dist/cli.js:65574:18)
    at ProxyController.emitErrorEvent (/app/node_modules/wrangler/wrangler-dist/cli.js:311747:20)
    at ProxyController.onProxyWorkerMessage (/app/node_modules/wrangler/wrangler-dist/cli.js:311631:18)
    at PROXY_CONTROLLER (/app/node_modules/wrangler/wrangler-dist/cli.js:311359:24)
    at process.processTicksAndRejections (node:internal/process/task_queues:103:5)
    at async #handleLoopbackCustomFetchService (/app/node_modules/miniflare/dist/src/index.js:88266:22)
    at async #handleLoopback (/app/node_modules/miniflare/dist/src/index.js:88500:20) {
  cause: {
    name: 'Error',
    message: 'Network connection lost.',
    stack: 'Error: Network connection lost.'
  }
}
2026-12-29T06:11:32.228Z error
✘ [ERROR]
```

The original log has a second identical failure at 06:12:14 UTC. HTTP 502 is
a later symptom. The original login probes initially used the public IP as
Host while sending the configured domain as Origin; later direct-loopback
probes also disagreed with the configured public origin. Their CSRF 403s
occurred before process exit and were valid security rejections. They must
not be fixed by accepting an inconsistent Host or Origin.

## Reproduction

Use the original `Dockerfile.k3s`, Node 22.23.5, Wrangler 4.92.0, the production
startup arguments and compatibility flags, 1 CPU and 1536 MiB. Bind a separate
diagnostic port. Use independent state directories and a separate PG16
container restored from an existing historical backup; never mount live
production state or configure a production database URL.

1. Verify `/api/version` and `/` return 200.
2. POST JSON to `/api/auth/login` with a disallowed Origin and a 16 KiB padding
   property. Confirm the existing guard returns `403 CSRF_REJECTED`.
3. Immediately GET `/`, the actual production Readiness probe path.
4. Observe HTTP 500, the ProxyWorker/Miniflare stack above, then exit 1 with
   `OOMKilled=false`.

The stable SHA failed on the first sequence. PR #19 also reproduced the same
500 and exit 1. A separate initial host-network attempt encountered an
inspector-port collision between concurrent diagnostic processes; it was
recorded separately and excluded from the causal comparison. A sequential
restart reproduced the original proxy exception, rather than that port error.

The regression test runs the real compiled application and its CSRF guard:

```sh
npm ci
npm run build
node --test tests/wrangler-request-lifecycle.test.mjs
```

The test makes no database calls: the deliberately rejected request must be
refused before authentication. This runtime test is separate from the real
PG16 authentication, business-reader, authorization and browser acceptance.
`V3_WRANGLER_REGRESSION_CLI` selects an existing older CLI for the negative
control; normal CI uses the repository's pinned CLI.

## Mechanism and scope

The guard rejects before consuming the request body. The older local proxy
can reuse an internal connection affected by an unread body. Its next fetch
fails with `Network connection lost.`. Wrangler escalates the ProxyWorker
event to the entire dev session, so the production process exits. Its error
wrapper loses the message across the Worker boundary, producing the blank
terminal `ERROR`. The upstream investigation and fixes are documented in
[workers-sdk #15203](https://github.com/cloudflare/workers-sdk/issues/15203)
and [#15252](https://github.com/cloudflare/workers-sdk/pull/15252).

The diagnostic traced all 160 application/library/database/Worker source
modules. There are exactly five production calls to `getReconciliations`;
all receive the authenticated context, and the three snapshot readers also
receive their snapshot client. Its nine-module relative import closure has
no cycle. The derived qualification/date helpers perform no module-level
I/O. The two archive write guards remain inside the established transaction,
session authorization and parent-record lock. `dashboard-summary` uses its
separate SQL reader. No missing auth argument or initialization exception was
found in these paths, and their real PG16 HTTP reads passed for four roles.

## Change

- Pin Wrangler 4.151.2 and its matched Miniflare/workerd dependencies, including
  workerd 1.20261019.1 with the upstream unread-body connection fix.
- Preserve the incoming `Origin` header in the pinned local ProxyWorker.
  `scripts/patch-wrangler-proxy-origin.mjs` applies a version-checked,
  implementation-checked, idempotent build-time dependency patch. The
  application continues to compare the unmodified browser Origin and Host
  against its server-configured canonical origin. It also continues to reject
  a same-host HTTP Origin and `Sec-Fetch-Site: cross-site`.
- Finalize generated configuration after the existing build: omit the obsolete
  `legacy_env=true` spelling of the current default, which the new CLI rejects.
  Refuse `legacy_env=false` rather than reinterpret its behavior. All bindings,
  assets and compatibility/security settings remain intact.
- Add a real-artifact regression covering static assets, accepted HTTPS Origin,
  forbidden Origin/Host/cross-site requests, and eight rounds of rejected-body
  POST followed by the root probe, version request and process-liveness check.

An unadjusted Wrangler 4.151.2 upgrade was rejected because it rewrites the
HTTPS Origin of a reverse-proxied request to HTTP, causing real cloned-PG
login to fail the unchanged CSRF guard. Updating only workerd was also rejected:
although Linux authentication/permission checks passed, Windows static assets
returned 500. Pairing old Wrangler with new Miniflare failed Miniflare's option
schema validation. All these experiments are retained outside the final source.
The final candidate uses the matched upstream runtime and preserves Origin at
the dependency boundary; no application security guard is relaxed.

No business code, authorization gate, solution-field redaction, archive write
restriction, database schema or deployment target is changed. Source archives,
images, containers, original logs and historical release materials are kept.
The diagnostic containers use separate ports and database credentials. This
work does not deploy 8011 or 8000 and does not write to the production database.

The final development report outside the repository records the final Git
and merge SHAs, Linux/Windows/PG16 CI, container results, and PC 1440 / phone
390 / phone 320 evidence. Those results must be read separately from historical
audit or deployment claims. Hermes must independently audit the new candidate
before any subsequent production deployment.
