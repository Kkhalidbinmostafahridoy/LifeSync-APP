export interface LocalAuthUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

interface StoredLocalAccount extends LocalAuthUser {
  saltHex: string;
  hashHex: string;
  iterations: number;
}

const LOCAL_ACCOUNTS_KEY = 'lifesync_local_accounts_v1';
const PBKDF2_ITERATIONS = 100000;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const len = hex.length / 2;
  const buffer = new ArrayBuffer(len);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < len; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function derivePasswordHash(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await window.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    keyMaterial,
    256,
  );
  return bytesToHex(new Uint8Array(bits));
}

function randomTokenHex(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  window.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function readAccounts(): StoredLocalAccount[] {
  try {
    if (typeof window === 'undefined') return [];
    const raw = window.localStorage.getItem(LOCAL_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredLocalAccount[]) : [];
  } catch {
    return [];
  }
}

function writeAccounts(accounts: StoredLocalAccount[]): boolean {
  try {
    if (typeof window === 'undefined') return false;
    window.localStorage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(accounts));
    return true;
  } catch {
    return false;
  }
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export async function localSignUp(params: {
  name: string;
  email: string;
  password: string;
}): Promise<{ ok: boolean; user?: LocalAuthUser; token?: string; expiresAt?: string; error?: string }> {
  const name = params.name.trim();
  const email = params.email.trim().toLowerCase();
  const password = params.password;

  if (name.length < 2) {
    return { ok: false, error: 'Please enter your full name (at least 2 characters).' };
  }
  if (!isValidEmail(email)) {
    return { ok: false, error: 'Please enter a valid email address.' };
  }
  if (password.length < 6) {
    return { ok: false, error: 'Password must be at least 6 characters.' };
  }

  const accounts = readAccounts();
  if (accounts.some((acc) => acc.email.toLowerCase() === email)) {
    return { ok: false, error: 'An account with this email already exists. Please sign in.' };
  }

  const saltBuf = new ArrayBuffer(16);
  const salt = new Uint8Array(saltBuf);
  window.crypto.getRandomValues(salt);
  const hashHex = await derivePasswordHash(password, salt, PBKDF2_ITERATIONS);

  const createdAt = new Date().toISOString();
  const newAccount: StoredLocalAccount = {
    id: `usr_local_${Date.now()}_${randomTokenHex(4)}`,
    name,
    email,
    createdAt,
    saltHex: bytesToHex(salt),
    hashHex,
    iterations: PBKDF2_ITERATIONS,
  };

  if (!writeAccounts([...accounts, newAccount])) {
    return { ok: false, error: 'Could not save account on this device.' };
  }

  const user: LocalAuthUser = {
    id: newAccount.id,
    name: newAccount.name,
    email: newAccount.email,
    createdAt: newAccount.createdAt,
  };
  return {
    ok: true,
    user,
    token: `local_${randomTokenHex(24)}`,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  };
}

export async function localSignIn(params: {
  email: string;
  password: string;
}): Promise<{ ok: boolean; user?: LocalAuthUser; token?: string; expiresAt?: string; error?: string }> {
  const email = params.email.trim().toLowerCase();
  const password = params.password;

  if (!isValidEmail(email) || !password) {
    return { ok: false, error: 'Invalid email or password.' };
  }

  const accounts = readAccounts();
  const account = accounts.find((acc) => acc.email.toLowerCase() === email);
  if (!account) {
    return { ok: false, error: 'Invalid email or password.' };
  }

  const salt = hexToBytes(account.saltHex);
  const computed = await derivePasswordHash(password, salt, account.iterations || PBKDF2_ITERATIONS);
  if (!timingSafeEqualHex(computed, account.hashHex)) {
    return { ok: false, error: 'Invalid email or password.' };
  }

  const user: LocalAuthUser = {
    id: account.id,
    name: account.name,
    email: account.email,
    createdAt: account.createdAt,
  };
  return {
    ok: true,
    user,
    token: `local_${randomTokenHex(24)}`,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  };
}
