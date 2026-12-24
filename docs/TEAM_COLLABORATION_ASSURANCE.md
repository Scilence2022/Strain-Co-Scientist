# Team Workspace: deployment and assurance boundary

Team Workspace is a deliberately explicit, versioned exchange workflow. It is not live co-editing, a replacement for .scsb backups, automatic synchronization, a model/agent execution service, or a means of exposing an existing local workspace directory. Local projects remain local until a user reviews a share package and confirms publication. An imported revision becomes an independent local project; it does not overwrite the originating project.

## Trust boundaries and threat model

| Boundary / threat | Required assurance | Residual risk |
|---|---|---|
| Renderer or third party supplies forged actor, team, project, version or device IDs | Server derives actor from authenticated device, verifies active team and project grants on every operation; no trust in renderer role labels; reject cross-team/project ID mismatches | A stolen valid credential can act within its grants until revoked; revoke at service and rotate |
| Team administrator or unrelated member attempts project access | Team membership and an explicit project grant are separate; no implicit project access from team role; reject unauthorized metadata, package and write requests | An authorized recipient may retain independently imported copies |
| Two contributors race, retry or reconnect | Immutable revisions, compare expected base with current head, operation IDs scoped to an authenticated actor/project, replay identical requests without duplicating revisions; conflict is visible, never silent overwrite | Conflicts require explicit user review; no automatic merge |
| Malformed, oversized, tampered or credential-containing share package | Verify exact bytes and supported .sfproj format and receipt before storing/importing; apply existing bounded archive validation, native preview and destination confirmation; no path traversal or execution | Opaque text or allowed files may still contain secrets or personal data; inspect manually. Digest is integrity, not sender authentication |
| Renderer attempts to bypass approval or chooses a different server/destination | Main-process network and native confirmation gate, safe loopback-only development endpoint, explicit native preview and destination choice; no upload on connect, no automatic retry or import | A user can approve an incorrect scope; check team/project/version and exact included files before confirming |
| Offline / interrupted transfer | Clear error; no silently claimed remote success, no background upload, no auto merge; retry explicitly and deduplicate according to operation ID | Availability is separate from data integrity; preserve the existing local project |
| Restore / import / duplicate | Validate package again, preserve original history and identities in receipt, require explicit independent copy and separate duplicate acknowledgment; cancel/fail without replacing existing data | Import cannot revoke copies already shared; restore a server only from verified, compatible backups |
| Service logs, health, exports, credential storage | Do not log bearer tokens or package contents; least-privilege service and OS permissions; explicit endpoint connection; no provider keys/models/settings, other projects or unselected data in shared package | Administrative access to the local machine/service can read material; deployment needs independent security review |

## Integration acceptance matrix

These are acceptance criteria, not claims that a test has passed. Automated tests should use independently created temporary Stores, a temporary service database, synthetic text/files and distinct dummy device tokens. Do not use actual research data, real credentials, external model providers, tools, or deployed services. Record the exact tested commit, command, status and observed result. An unimplemented or skipped test is **not** a pass. The service/desktop smoke test calls the real main-process dialog handlers with only native dialog responses stubbed; it does not claim a manually tested Electron renderer or actual OS picker. The compiled CLI smoke separately starts the built service and checks real authenticated team/project/revision routes.

| ID | Scenario | Expected observable result |
|---|---|---|
| A1 | Unauthenticated request and invalid/revoked device; valid distinct devices | Unauthenticated requests rejected, successful calls identify their own actor/device; public health discloses no project data |
| A2 | Team owner grants explicit project roles; unrelated team member, viewer and reviewer attempt operations | Granted actors have only the documented scope. Cross-team/project and viewer writes rejected. No unauthorized names/package/version bytes returned |
| A3 | Last project and team owner removal, member removal/revocation | Owner invariant enforced. Previously authorized removed/revoked actor immediately denied subsequent reads and writes |
| A4 | Two writers submit from same base; retry same operation, retry same operation with different bytes | One immutable accepted revision; stale base conflicts; identical authorized replay does not append; mismatching replay denied |
| A5 | Exact verified .sfproj package with selected synthetic file, omitted private fixture, corrupt package | Server verifies accepted transmitted bytes/receipt; invalid bytes rejected; only authorized download can return valid exact bytes; no extra file/category leaks |
| A6 | Native publication consent canceled and native import preview/destination canceled | No remote publication or local project registration occurs; no model or external tool execution |
| A7 | Explicit approved download/import into second independent Store; duplicate canceled | Original remains unchanged, new identities and source receipt preserved; duplicate does not silently create another copy |
| A8 | Stop service / disconnect while operation pending; reconnect and retry | Explicit failure/disconnected state; no local overwrite, background upload or invented success. Reconcile server list before retrying after an unknown write outcome; raw API replay is idempotent only with the same operation ID and content. |
| A9 | Service restart and backup/restore verification | Last accepted revisions and membership persist as specified; independently verify recovery/restore before advertising it as supported. A .sfproj is a project copy, not a server backup |
| A10 | Desktop trust boundary | Renderer cannot directly call unrestricted network or bypass native confirmations; no secrets leaked in settings, logs, package or previews; actual desktop and service paths tested, not only a mocked UI |
| A11 | CI release gate | Existing node/platform matrix typechecks and runs actual synthetic integration tests with no external requests. Any failed integration/security check blocks merge |

## Developer and operator checklist

Development testing is intentionally loopback-only. Do not bind to a public interface, forward a port, or install a production service from these instructions. A production deployment requires separately reviewed TLS, authentication and device provisioning/revocation, bounded resources, operating-system access and private storage, backup/restore verification, audited retention and incident response. No production readiness claim follows solely from passing local smoke tests.

1. Use a fresh disposable profile and temporary service database. Use distinct synthetic devices; never reuse a real token or paste it into a document/log.
2. Build and typecheck the exact integrated code with locked dependencies (`npm ci`, `npm run typecheck`). Run `npx vitest run tests/team-collaboration-two-client.test.ts`, followed by the existing `npm run check`. Build the local service and run `node scripts/team-cli-smoke.mjs` to verify the emitted executable, including registered team/project/revision routes.
3. Start the service using the implemented documented local entry point. Keep it bound to loopback. Check only the public health endpoint before authentication.
4. Open Project Info → Team Workspace; enter the local endpoint and a test device token, explicitly confirm connection. Select permitted team/project; review the actual package, scope and expected revision before consenting.
5. Exercise the matrix with an independent recipient profile, not shared Store state. Cancel at least once at each confirmation boundary. Inspect only the synthetic destination and receipt, and verify the source remains unchanged.
6. Shut down the service, confirm an explicit offline error, restart using the same disposable database, and verify the documented persistence behavior. Clean up profiles/database/temporary token files. Keep generic test outcomes, not token values or package contents.

### Loopback development service (not production)

Use an owner-only private temporary directory and an owner-only JSON provisioning file containing an array of synthetic device objects with `userId`, `deviceId` and unique random `token` (minimum 32 characters). Never commit this file. Generate tokens privately, do not print them in logs. Build and run the development-only service with:

```sh
npm run build:team
STRAINFORGE_TEAM_MODE=development \
  STRAINFORGE_TEAM_DB=/absolute/private/path/team.sqlite \
  STRAINFORGE_TEAM_DEV_AUTH_FILE=/absolute/private/path/devices.json \
  STRAINFORGE_TEAM_PORT=3928 npm run start:team
```

The service accepts literal loopback `http://127.0.0.1:3928` only. `GET /health` is unauthenticated; authenticated identity is `GET /api/v1/me`. The provisioning list is authoritative on restart; omission revokes that device while retaining recorded identity. A service restart is required to change development provisioning. Stop the service completely before copying its SQLite DB to owner-only storage; do not copy an actively written SQLite/WAL database as a backup. To rehearse recovery use a separate private DB copy, same compatible service build and explicit provisioning; verify permissions and version receipts. The test is a stopped-DB recovery rehearsal, not a built-in server backup/restore feature. Do not use this procedure on real data without approved backup policy.

A complete managed-project backup remains a local .scsb workflow. Offline .sfproj packages remain an explicit user-mediated transfer. See [project sharing](PROJECT_SHARING.md) and [project backup](PROJECT_BACKUP.md).
