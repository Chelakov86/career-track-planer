import { test, expect } from '@playwright/test';
import {
  APPLICATION_STATUS_THEME,
  INTERVIEW_ROUND_STATUS_THEME,
  getTimelineEventTheme,
} from '../src/lib/statusTheme';
import { ApplicationStatus } from '../src/types';

test.describe('statusTheme Unit Tests', () => {
  const expectedFamilies: Record<ApplicationStatus, { family: string; chartHex: string }> = {
    [ApplicationStatus.RESEARCH]: { family: 'slate', chartHex: '#64748b' },
    [ApplicationStatus.TO_APPLY]: { family: 'sky', chartHex: '#0ea5e9' },
    [ApplicationStatus.APPLIED]: { family: 'amber', chartHex: '#f59e0b' },
    [ApplicationStatus.INTERVIEW]: { family: 'purple', chartHex: '#a855f7' },
    [ApplicationStatus.OFFER]: { family: 'emerald', chartHex: '#10b981' },
    [ApplicationStatus.REJECTED]: { family: 'red', chartHex: '#ef4444' },
  };

  test('defines complete, canonical, dark-mode-ready tokens for every Application Status', () => {
    for (const status of Object.values(ApplicationStatus)) {
      const theme = APPLICATION_STATUS_THEME[status];
      const { family, chartHex } = expectedFamilies[status];

      expect(theme).toBeDefined();
      expect(theme.pill).toContain(`bg-${family}-`);
      expect(theme.pill).toContain(`text-${family}-`);
      expect(theme.pill).toContain(`border-${family}-`);
      expect(theme.pill).toContain('dark:');

      expect(theme.countBadge).toContain(`bg-${family}-`);
      expect(theme.countBadge).toContain(`text-${family}-`);
      expect(theme.countBadge).toContain('dark:');

      expect(theme.dot).toContain(`bg-${family}-`);
      expect(theme.dot).toContain('dark:');

      expect(theme.iconBadge).toContain(`bg-${family}-`);
      expect(theme.iconBadge).toContain(`text-${family}-`);
      expect(theme.iconBadge).toContain('dark:');

      expect(theme.text).toContain(`text-${family}-`);
      expect(theme.text).toContain('dark:');

      expect(theme.chartHex).toBe(chartHex);
    }
  });

  test('never uses Signal Blue (primary / #135bec) for any Application Status token', () => {
    for (const status of Object.values(ApplicationStatus)) {
      const theme = APPLICATION_STATUS_THEME[status];
      const allValues = [
        theme.pill,
        theme.countBadge,
        theme.cardAccent ?? '',
        theme.dot,
        theme.iconBadge,
        theme.text,
        theme.chartHex,
      ].join(' ');

      expect(allValues).not.toContain('primary');
      expect(allValues.toLowerCase()).not.toContain('#135bec');
    }
  });

  test('applies 4px card left-edge accent only on active statuses (APPLIED, INTERVIEW, OFFER)', () => {
    expect(APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH].cardAccent).toBeNull();
    expect(APPLICATION_STATUS_THEME[ApplicationStatus.TO_APPLY].cardAccent).toBeNull();
    expect(APPLICATION_STATUS_THEME[ApplicationStatus.REJECTED].cardAccent).toBeNull();

    expect(APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED].cardAccent).toBe('bg-amber-500');
    expect(APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW].cardAccent).toBe('bg-purple-500');
    expect(APPLICATION_STATUS_THEME[ApplicationStatus.OFFER].cardAccent).toBe('bg-emerald-500');
  });

  test('maps Interview Round statuses and Timeline event types to canonical status themes', () => {
    expect(INTERVIEW_ROUND_STATUS_THEME.scheduled).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW]
    );
    expect(INTERVIEW_ROUND_STATUS_THEME.completed).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.OFFER]
    );
    expect(INTERVIEW_ROUND_STATUS_THEME.awaiting_feedback).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED]
    );

    expect(getTimelineEventTheme('job_added')).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.TO_APPLY]
    );
    expect(getTimelineEventTheme('job_applied')).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED]
    );
    expect(getTimelineEventTheme('job_rejected')).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.REJECTED]
    );
    expect(getTimelineEventTheme('interview_scheduled')).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW]
    );
    expect(getTimelineEventTheme('interview_completed')).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.OFFER]
    );
    expect(getTimelineEventTheme('interview_feedback')).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED]
    );
    expect(getTimelineEventTheme('status_changed', ApplicationStatus.OFFER)).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.OFFER]
    );
    expect(getTimelineEventTheme('status_changed')).toBe(
      APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH]
    );
  });
});
