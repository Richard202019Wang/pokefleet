# 0.3.113 — remove stopped-cultivation account blocking

Historical cultivation audit entries no longer reject session activation, ordinary task dispatch, or selection into a new cultivation batch. Existing persisted quarantine entries are accepted without manual reconciliation or deleting user data. Their uncertain consumption records remain available for history, and stopped batches never automatically replay those operations.

When an account is handed to a new operation, pending old cultivation cleanup is retired. A generation check at every cleanup step and immediately before API transmission prevents subsequent old stop/logout requests from disrupting new work. Requests already transmitted to LPM cannot be recalled.

Regression coverage: legacy persisted record → login/task allowed → new batch accepted; pending old cleanup → new account use → no subsequent logout; existing 54-lane immediate stop, no replay and resource execution tests.

The legacy optional desktop integration failures reported for 0.3.112 remain outside this focused fix; they are not claimed to have passed.
