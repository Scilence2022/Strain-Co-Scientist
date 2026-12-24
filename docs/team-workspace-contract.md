# Team Workspace v1 contract

The Team Workspace service shares explicitly selected, validated `.sfproj` packages. The server stores metadata and immutable package bytes. It does not open local projects, call the research engine or model APIs, run tools, or receive researcher/provider credentials. Authentication is performed by a trusted server adapter; the actor is `{userId, deviceId}` and never a role or identity asserted in a request body. All non-health endpoints require authentication. Deployment and trust of the service operator are separate from package checksums: checksum verification detects changed bytes, not sender authenticity or confidentiality.

## HTTP resources

All protected routes use `/api/v1`. `GET /health` is the public minimal readiness endpoint. IDs are opaque, safe path segments allocated by the server (team/project/revision/draft), not source local project IDs. Operation IDs are caller-generated for replay protection. T1 transport bounds and validates requests; all mutations must validate the strict request schema, current actor membership, resource ownership, and current authorization before reading or writing private data.

| Endpoint (relative to `/api/v1`) | Method | Request → response |
| --- | --- | --- |
| `/me` | GET | `{userId,deviceId}` |
| `/teams` | GET / POST | `{teams}` / `{name}` → `{team}` |
| `/teams/:teamId/members` | GET | `{members}` |
| `/teams/:teamId/members/:userId` | PUT / DELETE | `{role}` → `{member}` / revoke membership |
| `/teams/:teamId/projects` | GET / POST | `{projects}` / `{name}` → `{project}` |
| `/teams/:teamId/projects/:projectId/members` | GET | `{members}` |
| `/teams/:teamId/projects/:projectId/members/:userId` | PUT / DELETE | `{role}` → `{member}` / revoke grant |
| `/teams/:teamId/projects/:projectId/drafts` | GET / POST | `{drafts}` / `{baseRevision,operationId,package,reviewed:true}` → `{draft}` |
| `/teams/:teamId/projects/:projectId/drafts/:draftId` | GET | `{draft}` |
| `/teams/:teamId/projects/:projectId/drafts/:draftId/package` | GET | `{draft,package}` |
| `/teams/:teamId/projects/:projectId/drafts/:draftId/publish` | POST | `{baseRevision,operationId,expectedRevision:1,reviewed:true}` → `{revision}` |
| `/teams/:teamId/projects/:projectId/revisions` | GET | `{revisions}` |
| `/teams/:teamId/projects/:projectId/revisions/:revisionId` | GET | `{revision}` |
| `/teams/:teamId/projects/:projectId/revisions/:revisionId/package` | GET | `{revision,package}` |

Schemas and types are in `src/shared/teamWorkspace.ts`. The response metadata for team/project/member records contains no credentials, local absolute paths or packages. Lists return only authorized resources. A package response never authorizes local import or execution.

## Authorization

| Project permission | Owner | Contributor | Reviewer | Viewer |
| --- | --- | --- | --- | --- |
| Read published revisions | Yes | Yes | Yes | Yes |
| Read unpublished drafts | All | Own only | All | No |
| Upload draft | Yes | Yes | No | No |
| Explicit review and publish | Yes | No | Yes | No |
| Manage project grants | Yes | No | No | No |

Every project permission also requires an active membership in the owning team: team owner/admin roles alone grant **no** access to a private project. Only team owner/admin manage team membership and create projects; all active team members may read team membership metadata. Only project owners manage grants. Team owner mutations require a current team owner; revocation, transfer and demotion must not orphan a team or private project. Revalidate active grants on every request, including replay, transfer and package download. Role helpers are pure allowlists, not substitutes for server resource lookups and last-owner invariants. Unknown, absent and revoked roles and unknown actions deny.

## Draft, publication and integrity

Uploads create immutable drafts only, never publish. A draft is immutable at revision 1; a later edit creates a new draft. `baseRevision` is the current published **server revision ID** (or null for an empty project), not the offline package content digest. The server verifies the `.sfproj` envelope and hashes the exact original UTF-8 bytes; `PackageReceipt` binds packageId, originProjectId, offline revisionId digest, server-computed SHA-256 and byte count. Package size is bounded; UTF-8 bytes must be checked before parsing, independent of string-length validation. Receipts are provenance metadata, not authenticity, endorsement or scientific validation.

Publication requires the current owner/reviewer grant, `reviewed:true`, expected draft revision and compare-and-set of current published head inside a transaction. There is no direct POST revision route. Contributor self-publication is denied. Once published, bytes and metadata are immutable; the server generates a fresh `id`, parentRevisionId, monotonic sequence, createdBy and createdAt. Draft status and publishedRevisionId agree. Replays are accepted only for the same actor/resource/operation ID and same immutable content/expected base; other reuse conflicts, never overwrites. Authorization precedes replay checks to prevent removed members reading old package receipts.

Audit metadata records actor, action, resource and time without storing tokens or unsolicited content. Team-only logs must not reveal private project metadata; project audit requires an explicit project grant. Package transfer and local import remain distinct explicit operations: downloaded data is untrusted until the offline verifier and explicit local import workflow approve it. No auto-execution, network retrieval of dependencies, remote tools, or model calls are part of this protocol.
