/** `keygen`: print a new random key for RONIN_ENCRYPTION_KEY. */
import { generateKey } from "../hosted/crypto.js";

export function keygen(): void {
  console.log(generateKey());
}
