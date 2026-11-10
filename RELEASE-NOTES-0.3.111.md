# 0.3.111

Based on 0.3.110 commit 153633c7f47533aa596b1b6d80feb4859d1e1096.

- Emergency stop and immediate local release no longer open confirmation dialogs. A hung status refresh cannot disable release. Automatic release no longer waits for another engine verification RPC.
- Keep synchronous cultivation cancellation, durable stopped status, background bounded cleanup, and per-account uncertain-operation audit from 0.3.110. The stopped batch now exposes an explicit release/return-to-settings label. Submitted remote operations are not claimed to have been undone.
- Fix a parallel scheduling barrier: due retries can run while another lane is still processing its assigned accounts. Previously a retry alarm returned early while the aggregate tick was working, leaving the retry waiting for the longest lane.
- Explicitly report partial specimen availability. Regression confirms that a goal of three with only two eligible specimens trains both and reports one missing, without relaxing filters. The existing 0.3.110 matching algorithm already supports this behavior; no unsupported claim is made that a quantity-only skip was reproduced.

Validation: required cultivation contract tests include 2,836 accounts / 54 hung consumption requests, immediate cancellation with no later consumption, independent retry while a peer remains hung, two-of-three specimen completion, and confirmation-free emergency UI with a hung status refresh. These use simulated LPM responses; no real-account speed benchmark or live consumption was performed.
