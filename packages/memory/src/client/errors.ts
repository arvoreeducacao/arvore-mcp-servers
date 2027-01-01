export type Problem = "sign-in" | "network" | "denied" | "unreachable";

const SIGN_IN = new Set([
  "CredentialsProviderError",
  "ExpiredToken",
  "ExpiredTokenException",
  "InvalidAccessKeyId",
  "InvalidClientTokenId",
  "InvalidToken",
  "SSOTokenProviderFailure",
  "TokenProviderError",
  "TokenRefreshRequired",
  "UnrecognizedClientException",
]);

const DENIED = new Set(["AccessDenied", "AccessDeniedException", "Forbidden"]);

const NETWORK_CODES = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
  "ENOTFOUND",
  "EPIPE",
  "ETIMEDOUT",
]);

const NETWORK_NAMES = new Set(["AbortError", "NetworkingError", "TimeoutError"]);

export function classify(error: unknown): Problem {
  const details = error as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } } | null;
  const name = details?.name ?? "";
  if (SIGN_IN.has(name)) return "sign-in";
  if (NETWORK_CODES.has(details?.code ?? "") || NETWORK_NAMES.has(name)) return "network";
  if (DENIED.has(name) || details?.$metadata?.httpStatusCode === 403) return "denied";
  return "unreachable";
}

export function hint(problem: Problem, profile?: string): string {
  if (problem === "sign-in") {
    const command = profile ? `aws sso login --profile ${profile}` : "aws sso login";
    return `the sign-in expired or is missing, sign in again with: ${command}`;
  }
  if (problem === "network") return "there is no network connection to the team drawer";
  if (problem === "denied") return "this identity is not allowed to use the team drawer";
  return "the team drawer could not be reached";
}
