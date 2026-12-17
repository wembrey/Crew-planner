// Generates the RSA key the Worker uses to sign Access External Evaluation answers.
// Usage: node scripts/gen-eval-key.mjs | npx wrangler secret put EXT_EVAL_PRIVATE_JWK
const { privateKey } = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify']);
process.stdout.write(JSON.stringify(await crypto.subtle.exportKey('jwk', privateKey)));
