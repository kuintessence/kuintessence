// Only the service checks authenticity. Catch incomplete copies before the review dialog.
export function hasCompactSignatureFormat(value: string) {
  return /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(value.trim());
}
