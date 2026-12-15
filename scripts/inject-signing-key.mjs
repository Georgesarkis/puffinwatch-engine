#!/usr/bin/env node
// Writes a copy of an installer script with the public signing key filled in.
//   node scripts/inject-signing-key.mjs <public-key.pem> <install.sh|install.ps1> <out>
// install.sh gets the PEM text; install.ps1 gets the RSA modulus and exponent (standard base64).
// Prints the modulus and exponent as JSON on stdout. No dependencies.
import { createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [pemPath, inPath, outPath] = process.argv.slice(2);
if (!pemPath || !inPath || !outPath) {
  console.error("usage: inject-signing-key.mjs <public-key.pem> <in> <out>");
  process.exit(2);
}
const pem = readFileSync(pemPath, "utf8").trim();
const jwk = createPublicKey(pem).export({ format: "jwk" });
if (jwk.kty !== "RSA" || !jwk.n || !jwk.e) {
  console.error("The signing key must be an RSA public key.");
  process.exit(1);
}
const std = (b64url) => {
  const b = b64url.replace(/-/g, "+").replace(/_/g, "/");
  return b + "=".repeat((4 - (b.length % 4)) % 4);
};
const modulus = std(jwk.n);
const exponent = std(jwk.e);

let text = readFileSync(inPath, "utf8");
text = text
  .split("@@SIGNING_KEY_PEM@@").join(pem)
  .split("@@SIGNING_KEY_MODULUS@@").join(modulus)
  .split("@@SIGNING_KEY_EXPONENT@@").join(exponent);
if (text.includes("@@SIGNING_KEY")) {
  console.error("A signing key placeholder is still left in the output.");
  process.exit(1);
}
writeFileSync(outPath, text);
console.log(JSON.stringify({ modulus, exponent }));
