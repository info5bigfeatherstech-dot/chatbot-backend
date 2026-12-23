/**
 * Lightweight input presence check.
 * Behavioural scope, intent understanding, typo tolerance, Hinglish, and follow-up
 * resolution are managed dynamically through the configurable System Prompt.
 */
export function isExplicitlyOutOfScope(_message = '') {
  return false;
}

export function isInFabuniqoScope(message = '') {
  return String(message || '').trim().length > 0;
}

export default isInFabuniqoScope;
