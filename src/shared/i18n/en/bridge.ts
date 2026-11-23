import type { bridge as zhBridge } from '../zh/bridge'

export const bridge: Record<keyof typeof zhBridge, string> = {
  'bridge.badOrigin': 'Only the browser extension may call this endpoint',
  'bridge.badToken': 'Invalid token. Re-pair the extension.',
  'bridge.badBody': 'The request body is not valid JSON',
  'bridge.fallback': 'Local processing failed',
  'bridge.badType': 'Unknown type: {type}',
  'bridge.emptyMasterPassword': 'The master password cannot be empty',
  'bridge.masterPasswordTooLong': 'The master password is too long',
  'bridge.unlockFailed': 'Unlock failed',
  'bridge.locked': 'KPVault is locked',
  'bridge.entryNotFound': 'Entry not found',
  'bridge.denied': 'The user denied this request',
  'bridge.noUsername': 'This entry has no username',
  'bridge.noPassword': 'This entry has no password',
  'bridge.emptyPassword': 'The password is empty',
}
