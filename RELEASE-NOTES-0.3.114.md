# 0.3.114 — distinguish account rejection from LPM login expiration

- HTTP 403 is no longer classified as expired global authentication. Rejection logs include the affected CID, endpoint, HTTP status and server error code.
- On a retry-eligible account-scoped HTTP 401, read `/api/auth/me` once to distinguish a rejected game session from an expired LPM login. Concurrent failures share the in-flight read. If the user session is healthy, do not refresh global credentials or replay the account operation. Successful operations incur no added reads. Explicit `noAuthRetry` consumption requests retain their no-replay behavior.
- Preserve the token actually sent with a failed request when recovering from a late 401, rather than treating a newer token as the failed one.
- Before automatically resuming a login-paused run, verify the LPM user session. A stored token alone is not evidence of successful authentication. Manually ended runs remain stopped, including when login recovery was already in flight.
- Preserve 0.3.113's removal of stopped-cultivation account locks: legacy audit records allow normal login/tasks and new cultivation; old pending consumption is not replayed and old cleanup cannot interfere with a newly assigned account.

Validation: auth/API regression scenarios, 54 simultaneous account failures, persisted cultivation audit followed by login, manual stop versus login recovery, existing immediate-stop/cultivation contract checks. These use simulated responses, not the user's live LPM session. The supplied log did not include the original server response, so the exact reason for CID 14753's rejection cannot be established from that log alone. This release exposes that evidence and corrects the confirmed classification/recovery defects; it does not bypass server-side authentication or permissions.

Legacy optional desktop integration failures documented in 0.3.112/0.3.113 are not claimed resolved by this focused release.
