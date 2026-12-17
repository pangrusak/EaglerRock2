/**
 * Minimal Java cryptographic bridge for Gameface license verification.
 *
 * Implements the exact JNI-visible subset used by cohtml::VerifiyLicenseKey:
 * android.util.Base64.decode, java.util.Arrays.copyOfRange,
 * java.security.spec.X509EncodedKeySpec, java.security.KeyFactory("RSA") and
 * java.security.Signature("SHA256withRSA"). Behavior is real (base64 decoding,
 * DER SubjectPublicKeyInfo parsing, RSASSA-PKCS1-v1_5 verification with
 * SHA-256); unsupported algorithms and malformed inputs throw.
 */

const SHA256_DIGEST_INFO = Uint8Array.from([
  0x30, 0x31, 0x30, 0x0d, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01,
  0x65, 0x03, 0x04, 0x02, 0x01, 0x05, 0x00, 0x04, 0x20
]);

const RSA_OID = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01];

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/** Synchronous SHA-256 so JNI handlers stay synchronous with guest execution. */
export function sha256(input) {
  const length = input.length;
  const padded = new Uint8Array(((length + 9 + 63) >> 6) << 6);
  padded.set(input);
  padded[length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(length / 0x20000000), false);
  view.setUint32(padded.length - 4, (length << 3) >>> 0, false);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const w = new Uint32Array(64);
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25))
        ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15))
        ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outView.setUint32(i * 4, h[i], false);
  return out;
}

/** android.util.Base64.decode(text, flags) for the documented flag values. */
export function base64Decode(text, flags) {
  const urlSafe = (flags & 8) !== 0;
  let cleaned = String(text).replace(/[\t\n\r ]+/g, "");
  if (urlSafe) cleaned = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  while (cleaned.endsWith("=")) cleaned = cleaned.slice(0, -1);
  if (cleaned.length % 4 === 1) throw new Error("Invalid base64 length");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const out = new Uint8Array((cleaned.length * 3) >> 2);
  let accumulator = 0;
  let bits = 0;
  let index = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const value = alphabet.indexOf(cleaned[i]);
    if (value < 0) throw new Error("Invalid base64 character");
    accumulator = (accumulator << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (accumulator >> bits) & 0xff;
    }
  }
  return out.subarray(0, index);
}

function readTlv(bytes, offset) {
  if (offset + 2 > bytes.length) throw new Error("Truncated DER value");
  const tag = bytes[offset];
  let length = bytes[offset + 1];
  let header = 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count < 1 || count > 4 || offset + 2 + count > bytes.length) {
      throw new Error("Unsupported DER length");
    }
    length = 0;
    for (let i = 0; i < count; i++) length = (length << 8) | bytes[offset + 2 + i];
    header += count;
  }
  const start = offset + header;
  const end = start + length;
  if (end > bytes.length) throw new Error("DER value exceeds input");
  return { tag, start, end };
}

function derInteger(bytes, offset) {
  const tlv = readTlv(bytes, offset);
  if (tlv.tag !== 0x02 || tlv.end === tlv.start) throw new Error("Expected DER INTEGER");
  let big = 0n;
  for (let i = tlv.start; i < tlv.end; i++) big = (big << 8n) | BigInt(bytes[i]);
  return { value: big, next: tlv.end };
}

/** Parses an X.509 SubjectPublicKeyInfo carrying an RSA public key. */
export function parseRsaSpki(bytes) {
  const outer = readTlv(bytes, 0);
  if (outer.tag !== 0x30 || outer.end !== bytes.length) throw new Error("Expected SPKI SEQUENCE");
  const algorithm = readTlv(bytes, outer.start);
  if (algorithm.tag !== 0x30) throw new Error("Expected AlgorithmIdentifier");
  const oid = readTlv(bytes, algorithm.start);
  if (oid.tag !== 0x06 || oid.end - oid.start !== RSA_OID.length) throw new Error("Expected RSA OID");
  for (let i = 0; i < RSA_OID.length; i++) {
    if (bytes[oid.start + i] !== RSA_OID[i]) throw new Error("Unsupported public key algorithm");
  }
  const bitString = readTlv(bytes, algorithm.end);
  if (bitString.tag !== 0x03 || bitString.end !== outer.end) throw new Error("Expected subjectPublicKey BIT STRING");
  let cursor = bitString.start;
  if (bytes[cursor++] !== 0) throw new Error("Unsupported BIT STRING padding");
  const keySequence = readTlv(bytes, cursor);
  if (keySequence.tag !== 0x30 || keySequence.end !== bitString.end) throw new Error("Expected RSAPublicKey SEQUENCE");
  const modulus = derInteger(bytes, keySequence.start);
  const exponent = derInteger(bytes, modulus.next);
  if (exponent.next !== keySequence.end || modulus.value <= 0n || exponent.value <= 0n) {
    throw new Error("Malformed RSAPublicKey");
  }
  return { modulus: modulus.value, exponent: exponent.value };
}

function modPow(base, exponent, modulus) {
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

function rsaVerifySha256(key, signature, message) {
  const byteLength = (key.modulus.toString(2).length + 7) >> 3;
  if (signature.length !== byteLength) return false;
  let s = 0n;
  for (const byte of signature) s = (s << 8n) | BigInt(byte);
  if (s >= key.modulus) return false;
  const em = modPow(s, key.exponent, key.modulus);
  let encoded = "";
  for (let i = 0; i < byteLength; i++) {
    encoded += ((em >> BigInt(8 * (byteLength - 1 - i))) & 0xffn).toString(16).padStart(2, "0");
  }
  const t = SHA256_DIGEST_INFO.length + 32;
  const psLength = byteLength - t - 3;
  if (psLength < 8) return false;
  const expected = "0001" + "ff".repeat(psLength) + "00"
    + Array.from(SHA256_DIGEST_INFO, byte => byte.toString(16).padStart(2, "0")).join("")
    + Array.from(sha256(message), byte => byte.toString(16).padStart(2, "0")).join("");
  return encoded === expected;
}

/**
 * Registers the license-verification Java classes. Requires host.jniRuntime
 * with createJavaObject, createJavaByteArray, readJavaByteArray and
 * getJavaString.
 */
export function registerAndroidJavaCryptoBridge(host) {
  const jni = host?.jniRuntime;
  if (typeof host?.registerJavaMethod !== "function" || !jni
      || typeof jni.readJavaByteArray !== "function") {
    throw new TypeError("An initialized JNI runtime with byte-array access is required");
  }
  const encodedSpecs = new Map();
  const publicKeys = new Map();
  const signatures = new Map();
  const bytesOf = args => jni.readJavaByteArray(args[0]);
  const stringOf = args => jni.getJavaString(args[0]);

  const register = (className, name, signature, handler, isStatic) =>
    host.registerJavaMethod(className, name, signature, handler, { isStatic });

  register("java/security/spec/X509EncodedKeySpec", "<init>", "([B)V", ({ receiver, args }) => {
    encodedSpecs.set(receiver, Uint8Array.from(bytesOf(args)));
  }, false);

  register("java/security/KeyFactory", "getInstance",
    "(Ljava/lang/String;)Ljava/security/KeyFactory;", ({ args }) => {
      if (stringOf(args) !== "RSA") throw new Error("Unsupported KeyFactory algorithm");
      console.log("[license-bridge] KeyFactory.getInstance RSA");
      return jni.createJavaObject("java/security/KeyFactory");
    }, true);
  register("java/security/KeyFactory", "generatePublic",
    "(Ljava/security/spec/KeySpec;)Ljava/security/PublicKey;", ({ args }) => {
      const encoded = encodedSpecs.get(args[0]);
      if (!encoded) throw new Error("Unsupported KeySpec");
      const key = parseRsaSpki(encoded);
      console.log("[license-bridge] generatePublic spki=" + encoded.length + " bits=" + key.modulus.toString(2).length);
      const publicKey = jni.createJavaObject("java/security/PublicKey");
      publicKeys.set(publicKey, key);
      return publicKey;
    }, false);

  register("android/util/Base64", "decode", "(Ljava/lang/String;I)[B", ({ args }) => {
    const decoded = base64Decode(stringOf(args), args[1]);
    console.log("[license-bridge] Base64.decode out=" + decoded.length + " flags=" + args[1]);
    return jni.createJavaByteArray(decoded);
  }, true);
  register("java/util/Arrays", "copyOfRange", "([BII)[B", ({ args }) => {
    const source = bytesOf(args);
    const from = args[1];
    const to = args[2];
    if (from < 0 || from > source.length || from > to) {
      throw new Error("Invalid copyOfRange bounds");
    }
    console.log("[license-bridge] Arrays.copyOfRange " + from + ".." + to + " of " + source.length);
    const result = new Uint8Array(to - from);
    for (let i = 0; i < result.length; i++) {
      const index = from + i;
      result[i] = index < source.length ? source[index] : 0;
    }
    return jni.createJavaByteArray(result);
  }, true);

  register("java/security/Signature", "getInstance",
    "(Ljava/lang/String;)Ljava/security/Signature;", ({ args }) => {
      if (stringOf(args) !== "SHA256withRSA") throw new Error("Unsupported Signature algorithm");
      console.log("[license-bridge] Signature.getInstance SHA256withRSA");
      const signature = jni.createJavaObject("java/security/Signature");
      signatures.set(signature, { key: null, chunks: [] });
      return signature;
    }, true);
  register("java/security/Signature", "initVerify", "(Ljava/security/PublicKey;)V",
    ({ receiver, args }) => {
      const state = signatures.get(receiver);
      const key = publicKeys.get(args[0]);
      if (!state || !key) throw new Error("Invalid Signature or PublicKey");
      state.key = key;
      state.chunks = [];
    }, false);
  register("java/security/Signature", "update", "([B)V", ({ receiver, args }) => {
    const state = signatures.get(receiver);
    if (!state || !state.key) throw new Error("Signature is not initialized");
    state.chunks.push(Uint8Array.from(bytesOf(args)));
  }, false);
  register("java/security/Signature", "verify", "([B)Z", ({ receiver, args }) => {
    const state = signatures.get(receiver);
    if (!state || !state.key) throw new Error("Signature is not initialized");
    let length = 0;
    for (const chunk of state.chunks) length += chunk.length;
    console.log("[license-bridge] Signature.verify msg=" + length + " sig=" + bytesOf(args).length);
    const message = new Uint8Array(length);
    let offset = 0;
    for (const chunk of state.chunks) { message.set(chunk, offset); offset += chunk.length; }
    const verified = rsaVerifySha256(state.key, bytesOf(args), message);
    console.log("[license-bridge] Signature.verify result=" + verified);
    return verified;
  }, false);

  jni.setJavaStaticField("android/util/Base64", "DEFAULT", "I", 0);
}
