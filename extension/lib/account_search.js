// Search keys are for display and lookup. Execution and saved identities still use CIDs.
export function accountSearchKey(value) {
  return String(value ?? '').normalize('NFKC')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '').trim().toLowerCase();
}

export function withDirectoryNames(snapshots, credentials) {
  const directory = new Map(credentials.map(c => [String(c.id), c]));
  return snapshots.map(account => {
    const current = directory.get(String(account.credentialId));
    if (!current) return account;
    const label = current.label ?? account.label;
    const gameAccount = current.auth_username ?? account.gameAccount;
    return label === account.label && gameAccount === account.gameAccount ? account : {...account,label,gameAccount};
  });
}
