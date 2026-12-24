# Campaign token budget and request receipts

When a campaign has a positive token cap, each model request reserves a conservative
input estimate (UTF-8 byte count plus message framing allowance) and the resolved
maximum output count before dispatch. Reservations are shared in the campaign
store even across independent run scopes. A capped request checkpoints the debit
before dispatch, disables automatic transport retries, and is blocked if the full
reservation does not fit. Final synthesis obeys the same boundary. No prompt
truncation or biological configuration changes are made.

Provider-reported successful token usage replaces the estimate; compatible APIs'
cached input is already part of the reported input count while Anthropic reports
cache input separately. When usage is unavailable, when a dispatched request
fails, or when the process stops before reconciliation, the conservative debit
remains. Cancellation before dispatch releases the reservation, while cancellation
after a successful response records the returned usage. The activity log includes
bounded request receipts with timing, requested model/provider, output limit,
retry policy, status, and accounting provenance; it excludes raw prompt/response
and credentials. Historical snapshots without a budget debit start from their
existing recorded token total. The dashboard distinguishes reported usage from
the conservative budget debit.

This is a local best-effort token guard, not a provider billing limit: providers
may tokenize or count hidden/server-side tokens differently, may ignore output
limits, or may charge for failed attempts. If a provider reports more tokens
than reserved, the actual count is retained and further requests are blocked.
Uncapped requests retain normal retries, and charges from earlier failed attempts
are not known when a later attempt succeeds. Request receipts share the bounded
campaign Activity history, and the reservation checkpoint is not an external
transaction or a distributed lock across multiple app processes. This applies to
campaign-scoped engine calls, not unrelated chat, connection tests, or planning
outside a campaign.
