import { test, expect } from '@playwright/test';
import { setupMockSupabase } from './mockSupabase';
import { TRANSLATIONS } from '../src/constants';
import { indexEvents, resolveDates } from '../src/lib/boardDates';
import { evaluateBoard, BoardSelection } from '../src/lib/jobBoardSelection';
import { ApplicationStatus as Status } from '../src/types';

test('calendar windows include today, cross DST and start weeks on Monday', () => {
  const today = '2026-12-27';
  expect(resolveDates(7, today)).toEqual({ from: '2026-12-21', to: today });
  expect(resolveDates(30, today).from).toBe('2026-11-28');
  expect(resolveDates('thisWeek', today)).toEqual(resolveDates(7, today));
  expect(resolveDates('lastWeek', today)).toEqual({ from: '2026-12-14', to: '2026-12-20' });
  expect(resolveDates('lastMonth', '2024-03-01').to).toBe('2024-02-29');
  expect(resolveDates(2, '2026-03-30').from).toBe('2026-03-29');
  expect(resolveDates(2, '2026-10-26').from).toBe('2026-10-25');
});

test('repeated submissions match once, ages use latest evidence and ignore note edits', () => {
  const job = { id: 'a', company: 'A', location: '', position: 'B', status: Status.APPLIED, dateAdded: '2026-03-01',
    notes: 'edited', lastUpdated: '2026-03-30', updatedAt: '2026-03-31T00:01:00' };
  const events = ['01', '10', '20'].map(day => ({
    id: day, jobId: job.id, occurredOn: '2026-03-' + day, createdAt: '2026-03-' + day,
    backfilled: day === '01', toStatus: day === '10' ? Status.REJECTED : Status.APPLIED, fromStatus: null,
  }));
  const run = (selection: Partial<BoardSelection>, today = '2026-03-30') =>
    evaluateBoard([job], { searchQuery: '', ...selection }, { today, history: indexEvents(events) });
  expect(run({ dates: { appliedOn: { from: '', to: '2026-03-15' }, rejectedOn: 'thisMonth' } }).evidence.approximate).toBe(1);
  expect(run({ dates: { appliedOn: 'thisMonth' } }).items).toEqual([job]);
  expect(run({ appliedDays: { min: 10, max: 10 }, statusDays: { max: 10 } }).items).toEqual([job]);
  expect(run({ appliedDays: { min: 11 } }).items).toEqual([]);
  expect(run({ statusDays: { max: 0 } }, '2026-03-20').items).toEqual([job]);
  expect(run({ dates: { lastUpdated: 'today' } }, '2026-03-31').items).toEqual([job]);
  events.length = 0;
  expect(run({ statusDays: { min: 0 } }).evidence.unknown).toBe(1);
});

for (const language of ['de', 'en'] as const) {
  test('scoped history, retry and invalid ranges ' + language, async ({ page, isMobile }) => {
    const backend = await setupMockSupabase(page);
    if (!process.env.TEST_TAILWIND_PATH) await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
    await page.addInitScript(lang => {
      localStorage.setItem('career_track_language', lang);
      localStorage.setItem('career_track_theme', lang === 'de' ? 'light' : 'dark');
    }, language);
    backend.events[0].to_status = 'APPLIED';
    backend.events[0].occurred_on = '2026-03-01';
    backend.events[0].backfilled = true;
    backend.failAt = 0;
    const board = TRANSLATIONS[language].board;
    const f = board.filters;
    await page.goto('/');
    const open = page.getByRole('button', { name: f.appliedOn, exact: true });
    await expect(open).toBeVisible();
    expect(backend.getCounts.application_events).toBe(0);
    await open.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    const request = page.waitForRequest('**/rest/v1/application_events?**');
    await dialog.getByLabel(f.appliedOn + ' ' + f.from).fill('2026-03-01');
    const query = new URL((await request).url()).searchParams;
    expect(query.get('user_id')).toBe('eq.' + backend.userId);
    expect(query.get('to_status')).toBe('in.(APPLIED)');
    await expect(page.getByText(f.historyError)).toBeVisible();
    backend.failAt = -1;
    await page.getByRole('button', { name: board.retry }).click();
    await expect(page.getByText(f.approximateHistory)).toBeVisible();
    await dialog.getByLabel(f.appliedOn + ' ' + f.to).fill('2026-02-28');
    await expect(dialog.getByRole('alert')).toHaveText(f.invalidRange);
    await dialog.getByLabel(f.appliedOn + ' ' + f.to).fill('2026-03-15');
    if (isMobile) await dialog.getByRole('button', { name: f.applyOne }).click();
    else await page.keyboard.press('Escape');
    await expect(page.getByTestId('filter-chips')).toContainText(f.appliedOn);
    await expect(page.getByText(f.approximateHistory)).toBeVisible();
    await expect(open).toBeFocused();
    expect(backend.getCounts.application_events).toBe(2);
  });
}

test('relative dates advance at local midnight and resume while fixed dates stay put', async ({ page }) => {
  const backend = await setupMockSupabase(page);
  await page.clock.install({ time: new Date(2026, 2, 29, 23, 58) });
  await page.clock.pauseAt(new Date(2026, 2, 29, 23, 59));
  backend.jobs[0].date_added = '2026-03-29';
  backend.jobs[0].updated_at = '2026-03-29T00:01:00';
  await page.addInitScript(id => sessionStorage.setItem('careertrack.boardState.' + id, JSON.stringify({
    selection: { searchQuery: '', dates: { dateAdded: 'today', lastUpdated: { from: '', to: '2026-03-29' } } },
  })), backend.userId);
  await page.goto('/');
  await expect(page.getByText('Zeige 1 von 1 Bewerbungen')).toBeVisible();
  await page.clock.fastForward(61000);
  await expect(page.getByText('Zeige 0 von 1 Bewerbungen')).toBeVisible();
  await expect(page.getByTestId('filter-chips')).toContainText('29.03.2026');
  await page.clock.setSystemTime(new Date(2026, 2, 29, 14));
  await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
  await expect(page.getByText('Zeige 1 von 1 Bewerbungen')).toBeVisible();
});

test('zero-day duration and invalid upper bounds keep the previous match', async ({ page, isMobile }) => {
  await setupMockSupabase(page);
  if (!process.env.TEST_TAILWIND_PATH) await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
  await page.goto('/');
  await page.locator('button[title="Filter"]:visible').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Tage im Status' }).click();
  await dialog.getByRole('combobox').selectOption('between');
  await dialog.getByLabel('Mindestens').fill('0');
  await dialog.getByLabel('Höchstens').fill('0');
  const matches = isMobile ? dialog.getByRole('button', { name: '1 Bewerbung anzeigen' })
    : page.getByText('Zeige 1 von 1 Bewerbungen');
  await expect(matches).toBeVisible();
  await dialog.getByLabel('Mindestens').fill('1');
  await expect(dialog.getByRole('alert')).toHaveText(TRANSLATIONS.de.board.filters.invalidDays);
  await expect(matches).toBeVisible();
});

test('removing a history rule reuses events until a manual reload changes the revision', async ({ page }) => {
  const backend = await setupMockSupabase(page);
  backend.failRounds = true;
  backend.events[0].to_status = 'APPLIED';
  await page.addInitScript(id => sessionStorage.setItem('careertrack.boardState.' + id, JSON.stringify({
    selection: { searchQuery: '', dates: { appliedOn: 'today', rejectedOn: 'today' } },
  })), backend.userId);
  await page.goto('/');
  await expect(page.getByText('Zeige 0 von 1 Bewerbungen')).toBeVisible();
  await page.getByRole('button', { name: 'Filter entfernen: Abgelehnt am' }).click();
  await expect(page.getByText('Zeige 1 von 1 Bewerbungen')).toBeVisible();
  expect(backend.getCounts.application_events).toBe(1);
  backend.failRounds = false;
  backend.events = [];
  await page.getByRole('button', { name: TRANSLATIONS.de.board.retry }).click();
  await expect(page.getByText('Zeige 0 von 1 Bewerbungen')).toBeVisible();
  expect(backend.getCounts.application_events).toBe(2);
});
