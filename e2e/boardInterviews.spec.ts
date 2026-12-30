import { setupMockSupabase } from './mockSupabase';
import { TRANSLATIONS } from '../src/constants';
import { expect, test } from '@playwright/test';
import { BoardSelection, evaluateBoard } from '../src/lib/jobBoardSelection';
import { ApplicationStatus, InterviewRound, JobApplication } from '../src/types';

const job: JobApplication = { id: 'a', company: 'A', position: 'B', location: ' ', notes: '\t',
  status: ApplicationStatus.APPLIED, dateAdded: '2026-03-01', lastUpdated: '2026-03-01', interviewRounds: [] };
const round: InterviewRound = { id: '1', jobId: job.id, roundName: 'First', interviewDate: '2026-03-30',
  status: 'scheduled', createdAt: '', updatedAt: '' };
const context = { today: '2026-03-30', now: new Date(2026, 2, 30, 12) };
const matches = (item: JobApplication, rules: Partial<BoardSelection>) =>
  evaluateBoard([item], { searchQuery: '', ...rules }, context).items.length === 1;

test('next appointment and status must match the same round at local time', () => {
  const item = { ...job, interviewRounds: [round, { ...round, id: '2', interviewDate: '2026-03-29', status: 'awaiting_feedback' as const }] };
  const feedback = { roundStatuses: ['awaiting_feedback'] } as const;
  expect(matches(item, feedback)).toBe(true);
  expect(matches(item, { ...feedback, dates: { nextInterview: 'thisWeek' } })).toBe(false);
  expect(matches(item, { dates: { nextInterview: 'today' } })).toBe(true);
  for (const [startTime, expected] of [['11:59:00', false], ['12:00', true]] as const) {
    expect(matches({ ...job, interviewRounds: [{ ...round, startTime }] }, { dates: { nextInterview: 'today' } })).toBe(expected);
  }
  const future = { ...job, interviewRounds: [{ ...round, interviewDate: '2026-04-05' }] };
  expect(matches(future, { dates: { nextInterview: 7 } })).toBe(true);
  expect(matches(future, { dates: { nextInterview: 6 } })).toBe(false);
});

test('zero rounds requires a loaded collection and optional fields ignore whitespace', () => {
  const zero = { roundCount: { max: 0 } };
  expect(matches(job, zero)).toBe(true);
  expect(matches({ ...job, interviewRounds: undefined }, zero)).toBe(false);
  expect(matches({ ...job, interviewRounds: [round] }, zero)).toBe(false);
  for (const field of ['location', 'notes', 'salary', 'link'] as const) {
    const item = { ...job, [field]: '  ' };
    expect(matches(item, { textRules: { [field]: { operator: 'empty', values: [] } } })).toBe(true);
    expect(matches(item, { textRules: { [field]: { operator: 'present', values: [] } } })).toBe(false);
    const negative = { operator: 'exclude', values: ['Berlin'] };
    expect(matches(item, { textRules: { [field]: negative } })).toBe(false);
    expect(matches(item, { textRules: { [field]: { ...negative, includeEmpty: true } } })).toBe(true);
  }
  expect(matches({ ...job, salary: 'negotiable' }, { textRules: { salary: { operator: 'present', values: [] } } })).toBe(true);
});

for (const language of ['de', 'en'] as const) {
  test('interview shortcuts, presence and retry ' + language, async ({ page, isMobile }) => {
    const backend = await setupMockSupabase(page);
    if (!process.env.TEST_TAILWIND_PATH) await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
    await page.addInitScript(lang => {
      localStorage.setItem('career_track_language', lang);
      localStorage.setItem('career_track_theme', lang === 'de' ? 'light' : 'dark');
    }, language);
    backend.failRounds = true;
    const first = backend.jobs[0];
    backend.jobs.push({ ...first, id: 'b', company: 'Other' });
    backend.rounds.push({ id: '1', job_id: first.id, interview_date: first.date_added, status: 'scheduled' });
    const board = TRANSLATIONS[language].board;
    const f = board.filters;
    await page.goto('/');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const dialog = page.getByRole('dialog');
    await expect(page.getByText(board.roundsUnavailable, { exact: false })).toBeVisible();
    await button('Interviews –').click();
    await expect(page.getByText(f.showing + ' – ' + f.of + ' – ' + f.applications)).toBeVisible();
    backend.failRounds = false;
    await button(board.retry).click();
    await expect(button('Interviews 1')).toHaveAttribute('aria-pressed', 'true');
    for (const name of [board.labels.status, f.location, f.appliedOn]) await expect(button(name)).toBeVisible();
    const trigger = button(f.nextInterview);
    await trigger.focus();
    await page.keyboard.press('Enter');
    await dialog.getByRole('button', { name: f.today, exact: true }).click();
    if (isMobile) await button(f.applyOne).click();
    else await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(page.getByText(f.showing + ' 1 ' + f.of + ' 2 ' + f.applications)).toBeVisible();
    await button(f.allStatuses + ' 2').click();
    await page.locator('button[title="' + f.status + '"]:visible').click();
    await dialog.getByRole('button', { name: board.labels.salary, exact: true }).click();
    await button(f.empty).click();
    if (isMobile) await button(f.apply.replace('{count}', '2')).click();
    else await page.keyboard.press('Escape');
    await expect(page.getByTestId('filter-chips')).toContainText(f.empty);
  });
}

test('mobile interview retry keeps keyboard focus in the dialog until filters are applied', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Mobile sheet only');
  const backend = await setupMockSupabase(page);
  if (!process.env.TEST_TAILWIND_PATH) await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
  backend.failRounds = true;
  const board = TRANSLATIONS.de.board;
  await page.goto('/');
  await expect(page.getByText(board.roundsUnavailable)).toBeVisible();
  const trigger = page.getByRole('button', { name: board.filters.nextInterview, exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: board.filters.today, exact: true }).click();
  await dialog.getByRole('button', { name: board.retry }).focus();
  backend.failRounds = false;
  await page.keyboard.press('Enter');
  const apply = dialog.getByRole('button', { name: board.filters.apply.replace('{count}', '0') });
  await expect(apply).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(page.getByTestId('filter-chips')).toContainText(board.filters.today);
});

test('tabs follow the local minute and zero rounds stays distinct from past appointments', async ({ page, isMobile }) => {
  const backend = await setupMockSupabase(page);
  if (!process.env.TEST_TAILWIND_PATH) await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
  await page.clock.install({ time: new Date(2026, 2, 30, 11, 59) });
  await page.clock.pauseAt(new Date(2026, 2, 30, 12));
  const first = backend.jobs[0];
  backend.jobs.push({ ...first, id: 'b', company: 'Other' });
  backend.rounds.push(
    { id: '1', job_id: first.id, interview_date: '2026-03-30', start_time: '12:00:00', status: 'scheduled' },
    { id: '2', job_id: first.id, interview_date: '2026-03-28', status: 'awaiting_feedback' },
  );
  await page.goto('/');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Interviews 1').click();
  await page.clock.fastForward(61000);
  await expect(button('Interviews 0')).toHaveAttribute('aria-pressed', 'true');
  await button('Feedback offen 1').click();
  await expect(page.getByText('Zeige 1 von 2 Bewerbungen')).toBeVisible();
  await button('Alle 2').click();
  await page.locator('button[title="Filter"]:visible').click();
  await button('Anzahl der Runden').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').selectOption('atMost');
  await dialog.getByLabel('Höchstens').fill('0');
  if (isMobile) await button('1 Bewerbung anzeigen').click();
  else await page.keyboard.press('Escape');
  await expect(page.getByText('Zeige 1 von 2 Bewerbungen')).toBeVisible();
  await expect(page.getByText('Other · Remote', { exact: true })).toBeVisible();
});
