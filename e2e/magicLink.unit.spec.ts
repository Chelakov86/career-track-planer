import { test, expect } from '@playwright/test';
import {
  DEFAULT_RESEND_COOLDOWN_SECONDS,
  getActiveCooldownSeconds,
  getRemainingCooldownSeconds,
  normalizeEmail,
  parseMagicLinkError,
  splitByPlaceholder,
} from '../src/lib/magicLink';

test.describe('magicLink utilities', () => {
  test('parses Supabase rate-limit errors with explicit seconds', () => {
    expect(
      parseMagicLinkError({
        status: 429,
        code: 'over_email_send_rate_limit',
        message: 'For security purposes, you can only request this after 45 seconds.',
      })
    ).toEqual({ kind: 'rate_limit', retryAfterSeconds: 45 });
  });

  test('parses rate-limit errors with minutes or numeric retryAfter', () => {
    expect(
      parseMagicLinkError({
        status: 429,
        message: 'Too many requests, please wait 2 minutes.',
      })
    ).toEqual({ kind: 'rate_limit', retryAfterSeconds: 120 });

    expect(
      parseMagicLinkError({
        status: 429,
        retryAfter: 90,
        message: 'Email rate limit exceeded',
      })
    ).toEqual({ kind: 'rate_limit', retryAfterSeconds: 90 });
  });

  test('falls back to default cooldown when rate-limited without duration', () => {
    expect(
      parseMagicLinkError({
        status: 429,
        code: 'over_email_send_rate_limit',
        message: 'Email rate limit exceeded',
      })
    ).toEqual({
      kind: 'rate_limit',
      retryAfterSeconds: DEFAULT_RESEND_COOLDOWN_SECONDS,
    });
  });

  test('clamps extreme retry durations and classifies non-rate-limit errors as generic', () => {
    expect(
      parseMagicLinkError({
        status: 429,
        retry_after: '99999',
        message: 'Too many requests',
      })
    ).toEqual({ kind: 'rate_limit', retryAfterSeconds: 3600 });

    expect(
      parseMagicLinkError({
        status: 500,
        message: 'Internal server error',
      })
    ).toEqual({ kind: 'generic' });

    expect(parseMagicLinkError(new Error('Network failure'))).toEqual({
      kind: 'generic',
    });
  });

  test('computes remaining cooldown seconds accurately with clamping at zero', () => {
    expect(getRemainingCooldownSeconds(null, 10_000)).toBe(0);
    expect(getRemainingCooldownSeconds(10_000, 10_000)).toBe(0);
    expect(getRemainingCooldownSeconds(9_500, 10_000)).toBe(0);
    expect(getRemainingCooldownSeconds(10_001, 10_000)).toBe(1);
    expect(getRemainingCooldownSeconds(25_200, 10_000)).toBe(16);
  });

  test('scopes per-email cooldowns by normalized email while applying global provider cooldowns', () => {
    const nowMs = 1_000_000;
    const emailCooldown = {
      email: normalizeEmail('  Alice@Example.com '),
      until: nowMs + 40_000,
    };

    expect(
      getActiveCooldownSeconds({
        email: 'alice@example.com',
        emailCooldown,
        providerCooldownUntil: null,
        nowMs,
      })
    ).toBe(40);

    expect(
      getActiveCooldownSeconds({
        email: 'bob@example.com',
        emailCooldown,
        providerCooldownUntil: null,
        nowMs,
      })
    ).toBe(0);

    expect(
      getActiveCooldownSeconds({
        email: 'bob@example.com',
        emailCooldown,
        providerCooldownUntil: nowMs + 25_000,
        nowMs,
      })
    ).toBe(25);

    expect(
      getActiveCooldownSeconds({
        email: 'alice@example.com',
        emailCooldown,
        providerCooldownUntil: nowMs + 55_000,
        nowMs,
      })
    ).toBe(55);
  });

  test('splits template strings cleanly around placeholder', () => {
    expect(
      splitByPlaceholder('We sent a magic link to {email}. Click it to log in.', '{email}')
    ).toEqual(['We sent a magic link to ', '. Click it to log in.']);
    expect(splitByPlaceholder('No placeholder here', '{email}')).toEqual([
      'No placeholder here',
      '',
    ]);
  });
});
