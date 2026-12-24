# Local team service (development foundation)

The separate Node team service is a **local development and integration
fixture**, not a production collaboration deployment. It uses Node 22.16+
native SQLite, with an owner-only database in a private local directory,
server-side transactional schema migrations and a single-process lock.
Clients never receive the database file, direct SQL access, application
credentials or local filesystem paths. The service only binds IPv4 loopback
(`127.0.0.1`); inbound Origin headers and non-loopback Host values are
refused. There is no public bind, CORS, TLS termination or production login.

## Run the service

Use the exact repository lockfile with `npm ci` and Node 22.16.0 or newer.
Build using `npm run build:team`. Create an owner-only local directory
(mode 0700 on POSIX) for the database and an explicit owner-only provision
file (mode 0600 on POSIX; restrict permissions/ACL on Windows). The provision
file is a JSON array of records:

```json
[
  {"userId":"alice","deviceId":"desktop-a","token":"REPLACE_WITH_A_DISTINCT_GENERATED_TOKEN"},
  {"userId":"bob","deviceId":"desktop-b","token":"REPLACE_WITH_ANOTHER_GENERATED_TOKEN"}
]
```

Generate a separate high-entropy base64url token for every user/device using
a trusted local cryptographic random source (for example Node
`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`).
Do not use the placeholders, add tokens to source control, or transmit them
over public HTTP. This development adapter requires explicit provisioning;
there are no default tokens or anonymous users. The database only stores
token hashes. A missing device on a subsequent provision list is revoked.
Credentials are not printed, and invalid-provision errors do not expose
values. Keep the provision file private and separate from database backups.

Set these environment variables using the operating system's shell and
start the built service with `npm run start:team`:

- `STRAINFORGE_TEAM_MODE=development`
- `STRAINFORGE_TEAM_DB`: absolute path to a persistent database file in the
  private local directory (the service can create the file)
- `STRAINFORGE_TEAM_DEV_AUTH_FILE`: absolute path to the private provision file
- `STRAINFORGE_TEAM_PORT`: optional loopback port (default 3928)

`GET /health` returns only a status and API version. Every `/api/v1/*` route,
including `/api/v1/me`, requires exactly one `Authorization: Bearer …` header.
Requests and responses use JSON, with a 1 MiB default request limit and
140 MiB absolute transport cap (an escaped package can exceed the transport
cap even when the decoded portable format is within its own file limit).
The service limits concurrent requests, permits only one large-body route
at once, and bounds headers and body-read time. No route executes a
research workflow or external provider. Feature modules register
versioned routes and migrations using the service factory.

Stop the service cleanly before backing up its private data. To recover
after an unexpected shutdown, verify **all** old service processes have
stopped before removing the stale `.service-lock` file; never remove a
live lock. Back up and restore the database only while the service is
stopped (include any associated SQLite WAL if present), in a separate
owner-only directory; do not share the database with clients. Never edit
the live database. Test restores on disposable fixtures.

## Production boundary

PostgreSQL with server-owned transactional migrations, a managed
authenticated object store, validated production identity provider/device
revocation, TLS, monitored backups/restores, quotas, privacy and security
review are separate production qualification tasks. Do not expose this
development service to a network or treat its local tests as proof of
multi-host production readiness. Existing application and project data
are not involved in the fixture tests.

### Human discussion records (T5)
Each authorized project draft or published revision has an append-only discussion:
`GET /api/v1/teams/:teamId/projects/:projectId/{drafts/:draftId|revisions/:revisionId}/discussion`.
Owners, contributors and reviewers may explicitly append plain-text comments using
the corresponding `POST .../comments` endpoint with
`{operationId, text, confirmed:true}`. Contributors can see and comment on
their own drafts only; viewers can read published discussions but cannot append.
Owners and reviewers can separately record a review on a current unpublished
draft using `POST .../drafts/:draftId/reviews` with
`{operationId,text,decision,baseRevision,expectedRevision:1,confirmed:true}`.
Decision is approve, request-changes or note. Current head and draft base must
match. This operation **does not publish** and does not authorize execution.
An explicit publish action remains separate. Text is bounded to 2,000 characters,
200 entries per target, and must be displayed as plain text by clients.
Retry only the identical operation identifier and content; altered replays are
rejected. Audit records include only action and identifiers, not discussion text.
