/** Remove anything shaped like a credential from text that others may read. */
export function redactSecrets(message: string): string {
  return message
    .replace(/sk-or-[A-Za-z0-9_-]{8,}/g, "sk-or-[redacted]")
    // Other providers' keys, including ones the provider itself half-masked (sk-ab****yz).
    .replace(/\b(?:sk|gsk|xai|tgp|nvapi|pplx)[-_](?!or-\[)[A-Za-z0-9_*-]{6,}/g, "[redacted]")
    .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, "[redacted]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[redacted]")
    .replace(/Bearer\s+[A-Za-z0-9._-]{8,}/gi, "Bearer [redacted]");
}
