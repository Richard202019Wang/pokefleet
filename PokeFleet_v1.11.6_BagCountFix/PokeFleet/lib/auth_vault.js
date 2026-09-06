/**
 * 无人值守登录凭据保险箱。
 *
 * 密码只以 AES-GCM 密文保存在 chrome.storage.local；公开状态永远不返回密码/密文。
 * 加密密钥也只能保存在同一台浏览器中，因此它主要防止误导出、日志泄漏和普通明文查看，
 * 不能抵御已经完全控制本机或扩展调试权限的攻击者。
 */

export const AUTH_VAULT_KEY = 'pokefleet_auth_vault_v1';
export const AUTH_CRYPTO_KEY = 'pokefleet_auth_crypto_key_v1';

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64(bytes) {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(String(value ?? ''));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

async function loadKey(storage, { create = false } = {}) {
  const got = await storage.get([AUTH_CRYPTO_KEY]);
  let raw = got[AUTH_CRYPTO_KEY] ? fromBase64(got[AUTH_CRYPTO_KEY]) : null;
  if ((!raw || raw.length !== 32) && create) {
    raw = crypto.getRandomValues(new Uint8Array(32));
    await storage.set({ [AUTH_CRYPTO_KEY]: toBase64(raw) });
  }
  if (!raw || raw.length !== 32) return null;
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function saveAuthCredentials(storage, username, password) {
  const normalizedUsername = String(username ?? '').trim();
  const rawPassword = String(password ?? '');
  if (!normalizedUsername || !rawPassword) throw new Error('用户名和密码不能为空');

  const key = await loadKey(storage, { create: true });
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(normalizedUsername) },
    key,
    enc.encode(rawPassword),
  );
  const vault = {
    version: 1,
    enabled: true,
    username: normalizedUsername,
    iv: toBase64(iv),
    cipher: toBase64(new Uint8Array(cipher)),
    updatedAt: Date.now(),
  };
  await storage.set({ [AUTH_VAULT_KEY]: vault });
  return publicAuthVault(vault);
}

export async function loadAuthCredentials(storage) {
  const got = await storage.get([AUTH_VAULT_KEY]);
  const vault = got[AUTH_VAULT_KEY];
  if (!vault?.enabled || !vault.username || !vault.iv || !vault.cipher) return null;
  const key = await loadKey(storage);
  if (!key) throw new Error('本机登录密钥缺失，请重新保存自动登录账号');
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: fromBase64(vault.iv),
        additionalData: enc.encode(String(vault.username)),
      },
      key,
      fromBase64(vault.cipher),
    );
    return { username: String(vault.username), password: dec.decode(plain) };
  } catch {
    throw new Error('本机自动登录凭据无法解密，请重新保存');
  }
}

export function publicAuthVault(vault) {
  return {
    enabled: vault?.enabled === true,
    hasCredentials: Boolean(vault?.username && vault?.iv && vault?.cipher),
    username: vault?.username ? String(vault.username) : '',
    updatedAt: Number(vault?.updatedAt) || null,
  };
}

export async function getAuthVaultStatus(storage) {
  const got = await storage.get([AUTH_VAULT_KEY]);
  return publicAuthVault(got[AUTH_VAULT_KEY]);
}

export async function clearAuthCredentials(storage) {
  await storage.remove([AUTH_VAULT_KEY, AUTH_CRYPTO_KEY]);
  return publicAuthVault(null);
}
