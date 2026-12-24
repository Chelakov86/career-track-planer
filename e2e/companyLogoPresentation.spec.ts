import { test, expect, type Locator, type Page } from '@playwright/test';
import sharp from 'sharp';
import { TRANSLATIONS } from '../src/constants';
import { normalizeCompanyName } from '../src/lib/companyMonogram';
import { openSettings } from './helpers';
import { setupMockSupabase } from './mockSupabase';

async function configureView(page: Page, language: 'de' | 'en', theme: 'light' | 'dark', userId: string) {
  await page.addInitScript(({ language, theme, userId }) => {
    localStorage.setItem('career_track_language', language);
    localStorage.setItem('career_track_theme', theme);
    localStorage.setItem(`careertrack.boardView.${userId}`, 'table');
  }, { language, theme, userId });
}

async function navigate(page: Page, path: string) {
  const sidebar = await openSettings(page);
  await sidebar.locator(`nav a[href="${path}"]`).click();
  await expect(page).toHaveURL(url => url.pathname === path);
}

async function expectTile(tile: Locator, size: number, state: 'image' | 'monogram') {
  await expect(tile).toHaveAttribute('aria-hidden', 'true');
  await expect(tile).toHaveAttribute('data-company-logo-state', state);
  await expect(tile).toHaveCSS('width', `${size}px`);
  await expect(tile).toHaveCSS('height', `${size}px`);
  if (state === 'image') {
    const img = tile.locator('img');
    await expect(img).toHaveAttribute('alt', '');
    await expect(img).toHaveAttribute('draggable', 'false');
    await expect(img).not.toHaveAttribute('tabindex');
  }
}

function makeLogo(color: string) {
  return sharp({ create: { width: 48, height: 48, channels: 3, background: color } }).webp().toBuffer();
}

test.skip(!process.env.TEST_TAILWIND_PATH, 'Set TEST_TAILWIND_PATH to verify the app’s actual layout CSS.');

for (const { language, theme } of [
  { language: 'de', theme: 'light' },
  { language: 'en', theme: 'dark' },
] as const) {
  test(`reuses linked artwork across views and dialogs in ${language}/${theme}`, async ({ page, isMobile }) => {
    const state = await setupMockSupabase(page);
    await configureView(page, language, theme, state.userId);
    const t = TRANSLATIONS[language];
    const job = state.jobs[0];
    const company = state.companies[0];
    job.company = 'Acme Corp InternationalSupercalifragilisticEngineering GmbH & Co. KG';
    company.display_name = job.company;
    company.normalized_name = normalizeCompanyName(job.company);
    state.jobCompanies[0].normalized_company_name_snapshot = normalizeCompanyName(job.company);
    const secondJobId = '00000000-0000-4000-8000-000000000102';
    state.jobs.push({ ...job, id: secondJobId, position: 'Platform Engineer' });
    state.jobCompanies.push({ ...state.jobCompanies[0], job_id: secondJobId });
    state.events.push({ ...state.events[0], id: '00000000-0000-4000-8000-000000000202', job_id: secondJobId });
    state.rounds.push({
      id: 'round-acme', job_id: job.id, user_id: state.userId, round_name: 'Technical review',
      interview_date: job.date_added, start_time: '10:30', status: 'scheduled', duration_minutes: 30,
    });
    const firstPath = `${state.userId}/${company.id}/first.webp`;
    const correctedPath = `${state.userId}/${company.id}/corrected.webp`;
    Object.assign(company, { logo_mode: 'uploaded', logo_provider: null, logo_object_path: firstPath });
    state.logoStorageObjects[firstPath] = { body: await makeLogo('#2563eb') };
    state.logoStorageObjects[correctedPath] = { body: await makeLogo('#0f766e') };
    let releaseFirstImage!: () => void;
    const firstImageReady = new Promise<void>(resolve => { releaseFirstImage = resolve; });
    await page.route('**/storage/v1/object/company-logos/**/first.webp', async route => {
      await firstImageReady;
      await route.fallback();
    });
    let providerRequests = 0;
    await page.route('**/api/company-logos/{resolve,search}', route => {
      providerRequests++;
      return route.abort();
    });

    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/);
    const rows = page.getByTestId(isMobile ? 'job-list-row' : 'job-table-row');
    const row = rows.filter({ hasText: job.position });
    const tile = row.getByTestId('company-logo');
    const details = row.getByRole('button', { name: new RegExp(t.board.viewDetails) });
    const measureRow = async () => {
      const bounds = await Promise.all([
        tile.boundingBox(),
        row.getByText(job.position, { exact: true }).boundingBox(),
        details.boundingBox(),
        row.getByRole('button', { name: new RegExp(t.board.moveTo) }).boundingBox(),
      ]);
      for (const box of bounds) expect(box).not.toBeNull();
      return bounds;
    };
    await expectTile(tile, 24, 'monogram');
    await expect(tile).toHaveAttribute('data-company-monogram', 'AC');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const beforeImage = await measureRow();
    releaseFirstImage();
    await expectTile(tile, 24, 'image');
    expect(await measureRow()).toEqual(beforeImage);
    const sharedUrl = await tile.locator('img').getAttribute('src');
    await expect(rows.getByTestId('company-logo').locator('img[src="' + sharedUrl + '"]')).toHaveCount(2);
    await expect(row.getByText(job.company, { exact: true })).toBeVisible();

    await details.click();
    const dialog = page.getByRole('dialog');
    await expectTile(dialog.getByTestId('company-logo'), 36, 'image');
    await dialog.getByRole('button', { name: t.board.edit, exact: true }).click();
    await expectTile(dialog.getByTestId('company-logo'), 36, 'image');
    await dialog.getByLabel(t.board.placeholders.company).click();
    const suggestion = dialog.getByTestId(`company-suggestion-${company.id}`);
    await expectTile(suggestion.getByTestId('company-logo'), 24, 'image');
    await dialog.getByRole('button', { name: t.board.closeDialog }).click();

    await navigate(page, '/timeline');
    const activity = page.getByTestId('activity-row');
    const creationRow = activity.filter({ hasText: job.position }).filter({ hasText: t.timeline.eventTypes.jobAdded });
    await expectTile(creationRow.getByTestId('company-logo'), 24, 'image');
    await creationRow.click();
    await expectTile(dialog.getByTestId('company-logo'), 36, 'image');
    await dialog.getByRole('button', { name: t.board.closeDialog }).click();
    await expect(creationRow).toBeFocused();

    await navigate(page, '/schedule');
    const interview = page.getByTestId('scheduled-interview-round-acme');
    await expectTile(interview.getByTestId('company-logo'), 24, 'image');
    await expectTile(page.getByTestId('block-overlap-list-2').getByTestId('company-logo'), 24, 'image');
    await interview.getByRole('button', { name: t.schedule.viewDetails }).click();
    await expectTile(dialog.getByTestId('company-logo'), 36, 'image');
    await dialog.getByRole('button', { name: t.board.closeDialog }).click();

    await navigate(page, '/stats');
    await expect(page.getByTestId('activity-chart')).toHaveAttribute('data-added-count', '2');
    await expectTile(page.getByTestId('recent-transition-row').first().getByTestId('company-logo'), 24, 'image');
    await page.getByTestId('analytics-total-added').click();
    const analyticsRows = page.getByTestId('analytics-job-row');
    await expect(analyticsRows).toHaveCount(2);
    await expectTile(analyticsRows.first().getByTestId('company-logo'), 24, 'image');
    await expect(analyticsRows.getByTestId('company-logo').locator('img[src="' + sharedUrl + '"]')).toHaveCount(2);
    expect(state.logoStorageGetPaths).toEqual([firstPath]);

    // A linked correction received on tab return should replace the image for both jobs.
    await analyticsRows.filter({ hasText: job.position }).click();
    job.company = 'Acme Corp International';
    state.jobCompanies[0].normalized_company_name_snapshot = normalizeCompanyName(job.company);
    Object.assign(company, { logo_object_path: correctedPath, revision: 2 });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => state.logoStorageGetPaths).toEqual([firstPath, correctedPath]);
    await expect(dialog.getByText(job.company, { exact: true })).toBeVisible();
    await expect(dialog.getByTestId('company-logo').locator('img[src="' + sharedUrl + '"]')).toHaveCount(0);
    await expectTile(dialog.getByTestId('company-logo'), 36, 'image');
    await dialog.getByRole('button', { name: t.board.closeDialog }).click();
    await expect(analyticsRows.getByTestId('company-logo').locator('img[src="' + sharedUrl + '"]')).toHaveCount(0);
    await expectTile(analyticsRows.first().getByTestId('company-logo'), 24, 'image');

    await page.reload();
    await page.getByTestId('analytics-total-added').click();
    await analyticsRows.first().scrollIntoViewIfNeeded();
    await expectTile(analyticsRows.first().getByTestId('company-logo'), 24, 'image');
    expect(state.logoStorageGetPaths).toEqual([firstPath, correctedPath, correctedPath]);
    expect(providerRequests).toBe(0);
  });
}

test('retains the monogram when artwork is blocked and skips a collapsed Timeline group', async ({ page }) => {
  const state = await setupMockSupabase(page);
  await configureView(page, 'de', 'light', state.userId);
  const company = state.companies[0];
  const path = `${state.userId}/${company.id}/blocked.webp`;
  Object.assign(company, {
    display_name: 'Acme Laboratory',
    logo_provider: 'logo_dev',
    logo_object_path: path,
    logo_verified_at: '2020-01-01T10:00:00Z',
  });
  state.failLogoStoragePaths.add(path);
  const lookups: string[] = [];
  await page.route('**/api/company-logos/resolve', route => {
    lookups.push(route.request().postDataJSON().companyId);
    return route.abort();
  });

  // Deliver the persisted association after the group is collapsed.
  const associationRoute = '**/rest/v1/job_companies?*';
  let releaseAssociations!: () => void;
  const associationsReady = new Promise<void>(resolve => { releaseAssociations = resolve; });
  await page.route(associationRoute, async route => {
    await associationsReady;
    await route.fallback();
  });
  await page.goto('/timeline');
  const group = page.locator('#heading-today');
  await group.click();
  releaseAssociations();
  const tile = page.getByTestId('activity-row').getByTestId('company-logo');
  await expect(tile).toHaveAttribute('data-company-monogram', 'AL');
  await expect(group).toHaveAttribute('aria-expanded', 'false');
  expect(state.logoStorageGetPaths).toEqual([]);
  expect(lookups).toEqual([]);

  await group.click();
  await expect.poll(() => state.logoStorageGetPaths).toEqual([path]);
  await expect.poll(() => lookups).toEqual([company.id]);
  await expectTile(tile, 24, 'monogram');
  await expect(tile.locator('img')).toHaveCount(0);
  await navigate(page, '/');
  await expectTile(page.locator('main').getByTestId('company-logo').first(), 24, 'monogram');
  expect(state.logoStorageGetPaths).toEqual([path]);
  expect(lookups).toEqual([company.id]);
});
