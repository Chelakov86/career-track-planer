import { test, expect } from '@playwright/test';
import { TRANSLATIONS } from '../src/constants';
import { setupMockSupabase } from './mockSupabase';

test.use({ storageState: { cookies: [], origins: [] } });
const de = TRANSLATIONS.de.timeline;

test.beforeEach(async ({ page }) => {
  await page.route('**/api/company-logos/resolve', route => route.fulfill({ json: { outcome: 'disabled' } }));
});

test('direct Timeline shows real transitions, appointment status, filters and view-only details', async ({ page }) => {
  const state = await setupMockSupabase(page);
  const added = state.events[0];
  state.events.unshift({ ...added, id: 'later', from_status: 'APPLIED', to_status: 'OFFER', backfilled: true });
  for (const [status, date] of [['scheduled', '2099-12-01'], ['completed', '2020-05-01'], ['awaiting_feedback', '2020-04-30']]) {
    state.rounds.push({ id: status, job_id: added.job_id, round_name: status + ' round',
      interview_date: date, start_time: '10:30:00', status });
  }
  await page.goto('/timeline');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(de.title);
  const rows = page.getByTestId('activity-row');
  await expect(rows).toHaveCount(5);
  expect(state.getCounts).toEqual({ jobs: 1, interview_rounds: 1, application_events: 1 });
  await expect(rows.first()).toContainText('10:30');
  await expect(rows.nth(1)).toContainText(de.eventTypes.jobAdded);
  await expect(rows.nth(2)).toContainText(de.approximate);
  await expect(rows.nth(2)).toContainText('Beworben →Angebot');
  await expect(rows.nth(3)).toContainText(TRANSLATIONS.de.interviewRound.statuses.completed);
  await expect(rows.nth(4)).toContainText(TRANSLATIONS.de.interviewRound.statuses.awaiting_feedback);
  const chips = page.getByRole('group', { name: de.filters });
  for (const label of Object.values(de.eventTypes)) {
    await expect(chips.getByRole('button', { name: label })).toHaveAttribute('aria-pressed', 'false');
  }
  const today = page.getByRole('button', { name: de.today, exact: true });
  await today.click();
  await expect(today).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: de.jump }).click();
  await expect(today).toBeFocused();
  await expect(today).toHaveAttribute('aria-expanded', 'true');
  const offer = chips.getByRole('button', { name: /Angebot/ });
  await offer.click();
  await expect(offer).toHaveAttribute('aria-pressed', 'true');
  await expect(rows).toHaveCount(1);
  await rows.click();
  await expect(page.getByRole('dialog')).toContainText('Acme Corp');
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(rows).toBeFocused();
  await expect(offer).toHaveAttribute('aria-pressed', 'true');
  await chips.getByRole('button', { name: de.allEvents }).click();
  await expect(rows).toHaveCount(5);
  const search = page.getByRole('textbox', { name: 'Suche' });
  await search.fill('frontend');
  await expect(rows).toHaveCount(5);
  await search.fill('xyz_no_match');
  await expect(page.getByText(de.noMatches)).toBeVisible();
  await expect(rows).toHaveCount(0);
});

test('capped responses are complete before rendering pages of 50 and restoring keyboard focus', async ({ page }) => {
  const state = await setupMockSupabase(page);
  state.cap = 400;
  state.events = Array.from({ length: 1500 }, (_, i) => ({ ...state.events[0], id: String(i),
    from_status: 'INTERVIEW', to_status: 'OFFER' }));
  await page.goto('/timeline');
  const rows = page.getByTestId('activity-row');
  await expect(rows).toHaveCount(50);
  expect(state.offsets).toEqual([0, 400, 800, 1200]);
  const offer = page.getByRole('group', { name: de.filters }).getByRole('button', { name: /Angebot/ });
  await expect(offer).toContainText('1500');
  await page.getByRole('button', { name: de.more }).click();
  await expect(rows).toHaveCount(100);
  await rows.last().focus();
  const top = () => page.locator('main').evaluate(el => el.scrollTop);
  const before = await top();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(rows.last()).toBeFocused();
  expect(await top()).toBe(before);
  await offer.click();
  await expect(rows).toHaveCount(50);
  await page.getByRole('button', { name: de.more }).click();
  await page.getByRole('textbox').fill('acme');
  await expect(rows).toHaveCount(50);
});

test('a failed second page never displays partial history or empty results', async ({ page }) => {
  const state = await setupMockSupabase(page);
  state.events.push({ ...state.events[0], id: '2' });
  state.cap = state.failAt = 1;
  await page.goto('/timeline');
  await expect(page.getByRole('alert')).toHaveText(de.error);
  await expect(page.getByTestId('activity-row')).toHaveCount(0);
  await expect(page.getByText(de.noEvents)).toHaveCount(0);
});

test('empty history is distinct from loading and never inferred from current job fields', async ({ page }) => {
  const state = await setupMockSupabase(page);
  state.events = [];
  let release: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/rest/v1/application_events?*', async route => {
    await waiting;
    await route.fallback();
  });
  await page.goto('/timeline', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText(de.loading)).toBeVisible();
  release();
  await expect(page.getByText(de.noEvents)).toBeVisible();
});

test('localized month fallback, responsive chips and long labels', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const state = await setupMockSupabase(page);
  if (!process.env.TEST_TAILWIND_PATH) {
    await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
  }
  state.jobs[0].position = 'Engineer'.repeat(28);
  state.jobs[0].company = 'Corporation'.repeat(18);
  state.events[0].occurred_on = '2020-05-01';
  await page.goto('/timeline');
  await expect(page.getByTestId('activity-row')).toBeVisible();
  for (const [width, height] of [[1440, 900], [1280, 720], [768, 1024], [390, 844], [360, 800]]) {
    await page.setViewportSize({ width, height });
    const lang = [1440, 768, 360].includes(width) ? 'de' : 'en';
    const theme = lang === 'de' ? 'light' : 'dark';
    await page.evaluate(({ lang, theme }) => {
      localStorage.setItem('career_track_language', lang);
      localStorage.setItem('career_track_theme', theme);
    }, { lang, theme });
    await page.goto('/timeline');
    const t = TRANSLATIONS[lang].timeline;
    const month = page.getByRole('button', { name: /Ma[iy] 2020/ });
    await month.click();
    await page.getByRole('button', { name: t.jump }).click();
    await expect(month).toBeFocused();
    await expect(page.getByTestId('activity-row')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    expect(await page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(theme === 'dark');
    expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (width < 768) {
      expect(await page.getByRole('group', { name: t.filters }).evaluate(el =>
        el.scrollWidth > el.clientWidth && el.clientHeight < 70)).toBe(true);
    } else {
      expect(await page.getByPlaceholder(t.search).evaluate((el: HTMLInputElement) => {
        const ctx = document.createElement('canvas').getContext('2d');
        const css = getComputedStyle(el);
        ctx.font = css.font;
        return ctx.measureText(el.placeholder).width + parseFloat(css.paddingLeft) + parseFloat(css.paddingRight) <= el.clientWidth;
      })).toBe(true);
    }
  }
  expect(errors).toEqual([]);
});

test('ISO week and month groups do not overlap at the month boundary', async ({ page }) => {
  const state = await setupMockSupabase(page);
  await page.clock.setFixedTime(new Date(2026, 11, 2, 12));
  state.events = ['2026-12-02', '2026-12-01', '2026-11-30', '2026-11-29'].map(occurred_on => ({
    ...state.events[0], occurred_on, id: occurred_on,
  }));
  await page.goto('/timeline');
  await expect(page.locator('#group-today li')).toHaveCount(1);
  await expect(page.locator('#group-week li')).toHaveCount(2);
  await expect(page.locator('#group-2026-11 li')).toHaveCount(1);
});

test('missing interview rounds are reported as a fetch failure', async ({ page }) => {
  await setupMockSupabase(page);
  await page.route('**/rest/v1/interview_rounds?*', route => route.fulfill({ status: 403, json: { message: 'Unavailable' } }));
  await page.goto('/timeline');
  await expect(page.getByRole('alert')).toHaveText(de.error);
  await expect(page.getByTestId('activity-row')).toHaveCount(0);
});
