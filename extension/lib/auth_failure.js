// Local stop/audit records are not authentication evidence. Only an API 401
// for the LPM user session may trigger global login recovery.
export function authFailureKind(error) {
  if (error?.authScope === 'credential') return 'credential';
  if (Number(error?.status) === 403) return 'permission';
  if (Number(error?.status) === 401) return 'auth';
  return null;
}

export function apiErrorDetails(error) {
  const message = String(error?.message ?? error);
  const details = [error?.credentialId != null ? `CID ${error.credentialId}` : '',
    error?.requestPath ? `${error.requestMethod || 'GET'} ${error.requestPath}` : '',
    error?.status != null ? `HTTP ${error.status}` : '', error?.code || ''].filter(Boolean);
  return details.length ? `${message} [${details.join(' · ')}]` : message;
}
