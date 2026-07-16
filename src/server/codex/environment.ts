const BLOCKED_ENVIRONMENT_KEYS = new Set([
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "OPENAI_BASE_URL",
]);

/**
 * Returns a new environment object with every API-billing credential removed.
 * Environment keys are compared case-insensitively because Windows does so.
 */
export function createSubscriptionOnlyEnvironment(
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = { NODE_ENV: source.NODE_ENV };

  for (const [key, value] of Object.entries(source)) {
    if (BLOCKED_ENVIRONMENT_KEYS.has(key.toUpperCase())) {
      continue;
    }
    sanitized[key] = value;
  }

  return sanitized;
}
