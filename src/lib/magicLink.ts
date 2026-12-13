export const DEFAULT_RESEND_COOLDOWN_SECONDS = 60;
const MAX_COOLDOWN_SECONDS = 3600;

export type MagicLinkError =
  | { kind: 'generic' }
  | { kind: 'rate_limit'; retryAfterSeconds: number };

export interface EmailCooldown {
  email: string;
  until: number;
}

const RATE_LIMIT_CODES = new Set([
  'over_email_send_rate_limit',
  'over_request_rate_limit',
  'too_many_requests',
]);

const RATE_LIMIT_MESSAGE_RE =
  /rate\s*limit|too\s+many\s+requests|only\s+(?:able\s+to\s+)?request\s+this\s+after|retry\s+after/i;

const SECONDS_RE = /(\d+)\s*(?:seconds?|secs?|s)\b/i;
const MINUTES_RE = /(\d+)\s*(?:minutes?|mins?)\b/i;

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const clampCooldownSeconds = (seconds: number): number =>
  Math.min(MAX_COOLDOWN_SECONDS, Math.max(1, Math.ceil(seconds)));

const extractRetryAfterSeconds = (error: Record<string, unknown>, message: string): number | null => {
  const rawRetryAfter = error.retryAfter ?? error.retry_after;
  if (typeof rawRetryAfter === 'number' && Number.isFinite(rawRetryAfter) && rawRetryAfter > 0) {
    return clampCooldownSeconds(rawRetryAfter);
  }
  if (typeof rawRetryAfter === 'string') {
    const parsed = Number(rawRetryAfter.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return clampCooldownSeconds(parsed);
    }
  }

  const secondsMatch = message.match(SECONDS_RE);
  if (secondsMatch) {
    const parsed = Number(secondsMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return clampCooldownSeconds(parsed);
    }
  }

  const minutesMatch = message.match(MINUTES_RE);
  if (minutesMatch) {
    const parsed = Number(minutesMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return clampCooldownSeconds(parsed * 60);
    }
  }

  return null;
};

export const parseMagicLinkError = (error: unknown): MagicLinkError => {
  const record =
    error && typeof error === 'object' ? (error as Record<string, unknown>) : {};
  const status = typeof record.status === 'number' ? record.status : undefined;
  const code =
    typeof record.code === 'string'
      ? record.code.toLowerCase()
      : typeof record.error_code === 'string'
        ? record.error_code.toLowerCase()
        : undefined;
  const message =
    typeof record.message === 'string'
      ? record.message
      : error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : '';

  const isRateLimited =
    status === 429 ||
    (code !== undefined && RATE_LIMIT_CODES.has(code)) ||
    RATE_LIMIT_MESSAGE_RE.test(message);

  if (!isRateLimited) {
    return { kind: 'generic' };
  }

  const extracted = extractRetryAfterSeconds(record, message);
  return {
    kind: 'rate_limit',
    retryAfterSeconds: extracted ?? DEFAULT_RESEND_COOLDOWN_SECONDS,
  };
};

export const getRemainingCooldownSeconds = (
  deadlineMs: number | null,
  nowMs: number
): number => {
  if (deadlineMs === null || deadlineMs <= nowMs) {
    return 0;
  }
  return Math.ceil((deadlineMs - nowMs) / 1000);
};

export const getActiveCooldownSeconds = ({
  email,
  emailCooldown,
  providerCooldownUntil,
  nowMs,
}: {
  email: string;
  emailCooldown: EmailCooldown | null;
  providerCooldownUntil: number | null;
  nowMs: number;
}): number => {
  const providerRemaining = getRemainingCooldownSeconds(providerCooldownUntil, nowMs);
  const normalized = normalizeEmail(email);
  const emailRemaining =
    emailCooldown && normalized.length > 0 && emailCooldown.email === normalized
      ? getRemainingCooldownSeconds(emailCooldown.until, nowMs)
      : 0;
  return Math.max(providerRemaining, emailRemaining);
};

export const splitByPlaceholder = (
  template: string,
  placeholder: string
): [string, string] => {
  const index = template.indexOf(placeholder);
  if (index === -1) {
    return [template, ''];
  }
  return [template.slice(0, index), template.slice(index + placeholder.length)];
};
