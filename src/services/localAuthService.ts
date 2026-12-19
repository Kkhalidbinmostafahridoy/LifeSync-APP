export interface LocalAuthUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  status?: string;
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
  const len = Math.floor(hex.length / 2);
  const buffer = new ArrayBuffer(len);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < len; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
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

function fillRandomBytes(target: Uint8Array): void {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const buf = new Uint8Array(new ArrayBuffer(target.length));
    cryptoObj.getRandomValues(buf);
    target.set(buf);
    return;
  }
  for (let i = 0; i < target.length; i += 1) {
    target[i] = Math.floor(Math.random() * 256);
  }
}

// Pure-JS SHA-256 + HMAC-SHA256 + PBKDF2-HMAC-SHA256 fallback for non-HTTPS LAN / legacy WebView contexts
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256Bytes(data: Uint8Array): Uint8Array {
  const len = data.length;
  const bitLen = len * 8;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

function hmacSha256(key: Uint8Array, msg: Uint8Array): Uint8Array {
  const blockSize = 64;
  const k = new Uint8Array(blockSize);
  if (key.length > blockSize) {
    k.set(sha256Bytes(key));
  } else {
    k.set(key);
  }
  const oKeyPad = new Uint8Array(blockSize);
  const iKeyPad = new Uint8Array(blockSize);
  for (let i = 0; i < blockSize; i += 1) {
    oKeyPad[i] = k[i] ^ 0x5c;
    iKeyPad[i] = k[i] ^ 0x36;
  }
  const inner = new Uint8Array(blockSize + msg.length);
  inner.set(iKeyPad);
  inner.set(msg, blockSize);
  const innerHash = sha256Bytes(inner);

  const outer = new Uint8Array(blockSize + 32);
  outer.set(oKeyPad);
  outer.set(innerHash, blockSize);
  return sha256Bytes(outer);
}

function pbkdf2Sha256Fallback(password: string, salt: Uint8Array, iterations: number): string {
  const enc = new TextEncoder();
  const pwdBytes = enc.encode(password);
  const u1Input = new Uint8Array(salt.length + 4);
  u1Input.set(salt);
  u1Input[salt.length] = 0;
  u1Input[salt.length + 1] = 0;
  u1Input[salt.length + 2] = 0;
  u1Input[salt.length + 3] = 1; // Block index 1 (256 bits = 32 bytes)

  let u = hmacSha256(pwdBytes, u1Input);
  const dk = new Uint8Array(u);
  for (let i = 2; i <= iterations; i += 1) {
    u = hmacSha256(pwdBytes, u);
    for (let j = 0; j < 32; j += 1) {
      dk[j] ^= u[j];
    }
  }
  return bytesToHex(dk);
}

export async function derivePasswordHash(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<string> {
  const subtle = typeof globalThis !== 'undefined' ? globalThis.crypto?.subtle : undefined;
  if (subtle && typeof subtle.importKey === 'function' && typeof subtle.deriveBits === 'function') {
    const enc = new TextEncoder();
    const keyMaterial = await subtle.importKey(
      'raw',
      enc.encode(password),
      'PBKDF2',
      false,
      ['deriveBits'],
    );
    const bits = await subtle.deriveBits(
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
  return pbkdf2Sha256Fallback(password, salt, iterations);
}

function randomTokenHex(byteLen = 32): string {
  const bytes = new Uint8Array(byteLen);
  fillRandomBytes(bytes);
  return bytesToHex(bytes);
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // ignore storage access restrictions
  }
  return null;
}

function readAccounts(): StoredLocalAccount[] {
  try {
    const storage = getStorage();
    if (!storage) return [];
    const raw = storage.getItem(LOCAL_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as StoredLocalAccount[]) : [];
  } catch {
    return [];
  }
}

function writeAccounts(accounts: StoredLocalAccount[]): boolean {
  try {
    const storage = getStorage();
    if (!storage) return false;
    storage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(accounts));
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
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
    return { ok: false, error: 'Password must be at least 8 characters and include a letter and a number.' };
  }

  const accounts = readAccounts();
  if (accounts.some((acc) => acc.email.toLowerCase() === email)) {
    return { ok: false, error: 'An account with this email is already registered. Please sign in.' };
  }

  const saltBuf = new ArrayBuffer(16);
  const salt = new Uint8Array(saltBuf);
  fillRandomBytes(salt);
  const hashHex = await derivePasswordHash(password, salt, PBKDF2_ITERATIONS);

  const createdAt = new Date().toISOString();
  const newAccount: StoredLocalAccount = {
    id: `usr_local_${Date.now()}_${randomTokenHex(4)}`,
    name,
    email,
    createdAt,
    status: 'active',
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
    status: newAccount.status,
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
    status: account.status || 'active',
  };
  return {
    ok: true,
    user,
    token: `local_${randomTokenHex(24)}`,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  };
}
