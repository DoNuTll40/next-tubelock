import { createHash } from 'node:crypto';

// Pin the Google account and normalized email without publishing the address.
const ownerEmailHash = '64f61117c1eb61326b34494f47e730a0f2e4c1493a0b7af986a35256df21df55';

export function canUseBenchmark(user) {
  if (user?.provider !== 'google' || String(user.id) !== '1' || typeof user.email !== 'string') return false;
  return createHash('sha256').update(user.email.trim().toLowerCase()).digest('hex') === ownerEmailHash;
}
