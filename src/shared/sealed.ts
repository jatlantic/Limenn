// Encrypted JSON records in chrome.storage.local (kept chats). AES-GCM 256 with WebCrypto; the key is made on this
// device and stored in chrome.storage.local next to the data (never in storage.sync, never sent anywhere). It keeps
// the chats out of plain sight in the browser's profile files; it is not protection against someone who can run code
// in this browser profile. Removing a record with `dropKey` also deletes the key, so nothing readable stays behind.

const KEY_KEY = 'limenn.sealKey';

type Area = Pick<chrome.storage.StorageArea, 'get' | 'set' | 'remove'>;
const local = (): Area => chrome.storage.local;

/** base64 in chunks, so large records don't overflow the argument list of String.fromCharCode. */
export function toB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

async function sealKey(create: boolean, area: Area): Promise<CryptoKey | null> {
  const raw = (await area.get(KEY_KEY))[KEY_KEY];
  if (typeof raw === 'string') return crypto.subtle.importKey('raw', fromB64(raw), 'AES-GCM', false, ['encrypt', 'decrypt']);
  if (!create) return null;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
  await area.set({ [KEY_KEY]: toB64(new Uint8Array(await crypto.subtle.exportKey('raw', key))) });
  return key;
}

export interface SealedRecord {
  v: 1;
  iv: string;
  data: string;
}

/** Encrypts `value` (as JSON) and stores it under `name`. A fresh IV every write. */
export async function seal(name: string, value: unknown, area: Area = local()): Promise<void> {
  const key = (await sealKey(true, area))!;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(value))));
  const rec: SealedRecord = { v: 1, iv: toB64(iv), data: toB64(data) };
  await area.set({ [name]: rec });
}

/** The stored value, or undefined when there is none or it can't be decrypted (key gone, data damaged). */
export async function unseal<T>(name: string, area: Area = local()): Promise<T | undefined> {
  const rec = (await area.get(name))[name] as SealedRecord | undefined;
  if (rec?.v !== 1 || typeof rec.iv !== 'string' || typeof rec.data !== 'string') return undefined;
  try {
    const key = await sealKey(false, area);
    if (!key) return undefined;
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(rec.iv) }, key, fromB64(rec.data));
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return undefined;
  }
}

/** Deletes the record, and the key too when `dropKey` (nothing else uses it). */
export async function unsealRemove(name: string, dropKey: boolean, area: Area = local()): Promise<void> {
  await area.remove(dropKey ? [name, KEY_KEY] : name);
}
