/** Exact account-list matching. Ambiguous names must be resolved by CID. */
export function resolveFinderAccounts(text, accounts) {
  const ids = new Set(), missing = [], ambiguous = [];
  const tokens = [...new Set(String(text ?? '').split(/[\n\r,，;；]+/).map(s => s.trim()).filter(Boolean))];
  for (const token of tokens) {
    const cid = token.match(/^cid\s*[:：#]?\s*(\d+)$/i);
    if (cid) { ids.add(String(Number(cid[1]))); continue; }
    const lower = token.toLocaleLowerCase();
    const hits = accounts.filter(account => [account.credentialId, account.label, account.gameAccount, account.playerName]
      .some(value => value != null && String(value).toLocaleLowerCase() === lower));
    const matched = [...new Set(hits.map(a => String(a.credentialId)))];
    if (matched.length === 1) ids.add(matched[0]);
    else if (matched.length > 1) ambiguous.push(token);
    else missing.push(token);
  }
  return { ids: [...ids], missing, ambiguous };
}
