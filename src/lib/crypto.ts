/**
 * Real authenticated encryption using Web Crypto API (AES-256-GCM).
 * Relay nodes only forward the IV + ciphertext + 128-bit GCM auth tag.
 */

export interface EncryptedBlob {
  iv: Uint8Array;
  ciphertextWithTag: Uint8Array;
  combined: Uint8Array; // [IV:12][CIPHERTEXT+TAG]
}

async function deriveAesKey(passphrase: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(passphrase);
  const hash = await crypto.subtle.digest('SHA-256', raw);
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptAesGcm(plaintext: string, passphrase: string): Promise<EncryptedBlob> {
  const key = await deriveAesKey(passphrase);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(plaintext);
  const encryptedBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
  const ciphertextWithTag = new Uint8Array(encryptedBuf);
  const combined = new Uint8Array(iv.length + ciphertextWithTag.length);
  combined.set(iv, 0);
  combined.set(ciphertextWithTag, iv.length);
  return { iv, ciphertextWithTag, combined };
}

export async function decryptAesGcm(
  combined: Uint8Array,
  passphrase: string
): Promise<{ ok: boolean; plaintext: string; error?: string }> {
  if (combined.length < 12 + 16) {
    return { ok: false, plaintext: '', error: 'Truncated ciphertext or GCM auth tag' };
  }
  try {
    const key = await deriveAesKey(passphrase);
    const iv = combined.slice(0, 12);
    const ciphertextWithTag = combined.slice(12);
    const decryptedBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      ciphertextWithTag
    );
    return {
      ok: true,
      plaintext: new TextDecoder().decode(decryptedBuf),
    };
  } catch {
    return {
      ok: false,
      plaintext: '',
      error: 'AES-GCM authentication tag verification failed (corrupted bits or wrong key)',
    };
  }
}
