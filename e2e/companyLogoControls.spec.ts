import { test, expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { setupMockSupabase } from './mockSupabase';
import { TRANSLATIONS } from '../src/constants';
import type { Language } from '../src/types';

type MockState = Awaited<ReturnType<typeof setupMockSupabase>>;

async function configureView(page: Page, language: Language, theme: 'light' | 'dark') {
  await page.addInitScript(({ language, theme, offline }) => {
    localStorage.setItem('career_track_language', language);
    localStorage.setItem('career_track_theme', theme);
    if (!offline) return;
    document.addEventListener('DOMContentLoaded', () => {
      const styles = document.createElement('style');
      styles.textContent = `
        svg { width: 16px; height: 16px; }
        [data-testid="company-logo"] img { width: 36px; height: 36px; }
        .hidden { display: none; }
        @media (min-width: 768px) {
          header.md\\:hidden, .md\\:hidden { display: none; }
          .md\\:flex { display: flex; }
          .md\\:block { display: block; }
        }
      `;
      document.head.appendChild(styles);
    });
  }, { language, theme, offline: !process.env.TEST_TAILWIND_PATH });
}

async function cacheArtwork(state: MockState, stale = false) {
  const company = state.companies[0];
  const path = `${state.userId}/${company.id}/saved.webp`;
  Object.assign(company, {
    website_domain: 'acme.com', domain_provenance: 'user_confirmed', logo_provider: 'logo_dev',
    logo_object_path: path, logo_verified_at: stale ? '2025-01-01T00:00:00Z' : new Date().toISOString(),
  });
  state.logoStorageObjects[path] = {
    body: await sharp({ create: { width: 32, height: 32, channels: 3, background: '#326ab5' } }).webp().toBuffer(),
    contentType: 'image/webp',
  };
  return company;
}

async function openEditor(page: Page, companyId: string, language: Language) {
  const t = TRANSLATIONS[language];
  const card = page.locator(`[data-company-id="${companyId}"]`).first();
  await card.getByRole('button', { name: t.board.viewDetails }).click();
  await page.getByRole('button', { name: t.board.edit, exact: true }).click();
  await page.getByTestId('company-identity-toggle').click();
}

async function openPreferences(page: Page, language: Language, interaction: 'touch' | 'keyboard' | 'click') {
  const t = TRANSLATIONS[language];
  if (interaction === 'touch') await page.getByRole('button', { name: t.nav.openMenu }).tap();
  const trigger = page.getByRole('button', { name: t.companyLogoSettings.title });
  if (interaction === 'touch') await trigger.tap();
  else if (interaction === 'keyboard') {
    await trigger.focus();
    await expect(trigger).toBeFocused();
    await trigger.press('Enter');
  } else await trigger.click();
  return page.getByRole('dialog', { name: t.companyLogoSettings.title });
}

test('account preference works in each sidebar layout, keeps artwork and fails closed on a fresh device', async ({ page, browser, isMobile }) => {
  const language = isMobile ? 'de' : 'en';
  const t = TRANSLATIONS[language];
  const state = await setupMockSupabase(page);
  await configureView(page, language, isMobile ? 'dark' : 'light');
  const company = await cacheArtwork(state);
  await page.goto('/');
  const logo = page.locator(`[data-company-id="${company.id}"] [data-testid="company-logo"]`).first();
  await expect(logo).toHaveAttribute('data-company-logo-state', 'image');
  await expect(page.locator('html')).toHaveClass(isMobile ? /dark/ : /^(?!.*\bdark\b).*$/);
  const interaction = isMobile ? 'touch' : 'keyboard';
  const expanded = await openPreferences(page, language, interaction);
  await expect(expanded.getByText(t.companyLogoSettings.description)).toBeVisible();
  await expect(expanded.getByRole('switch')).toBeChecked();
  await expanded.getByRole('button', { name: t.companyLogoSettings.close }).click();
  if (isMobile) await page.getByRole('button', { name: t.nav.closeMenu }).tap();
  else await page.getByRole('button', { name: t.nav.collapseSidebar }).click();

  const preferences = await openPreferences(page, language, interaction);
  const lookup = preferences.getByRole('switch', { name: t.companyLogoSettings.lookup });
  if (isMobile) await lookup.tap();
  else await lookup.press('Space');
  await expect(lookup).not.toBeChecked();
  await expect(lookup).toHaveAttribute('aria-disabled', 'false');
  expect(state.logoPreferenceRow).toMatchObject({ automatic_lookup_enabled: false, revision: 1 });
  await page.keyboard.press('Escape');
  await expect(preferences).toBeHidden();
  await expect(page.getByRole('button', { name: t.companyLogoSettings.title })).toBeFocused();
  if (isMobile) await page.getByRole('button', { name: t.nav.closeMenu }).tap();
  await expect(logo).toHaveAttribute('data-company-logo-state', 'image');

  const device = await browser.newContext({ viewport: { width: 1280, height: 720 }, isMobile: false, hasTouch: false });
  try {
    const otherPage = await device.newPage();
    const other = await setupMockSupabase(otherPage);
    await configureView(otherPage, language, 'light');
    await cacheArtwork(other, true);
    other.logoPreferenceRow = state.logoPreferenceRow;
    const outbound: string[] = [];
    await otherPage.route('**/api/company-logos/{resolve,search}', async route => {
      outbound.push(route.request().url());
      await route.fulfill({ json: { outcome: 'disabled', candidates: [] } });
    });
    await otherPage.goto('/');
    await expect(otherPage.locator(`[data-company-id="${company.id}"] [data-testid="company-logo"]`).first())
      .toHaveAttribute('data-company-logo-state', 'image');
    await openEditor(otherPage, company.id, language);
    await expect(otherPage.getByTestId('company-search-disabled-notice')).toBeVisible();
    await expect(otherPage.getByRole('button', { name: t.modal.companyIdentity.refreshLogo })).toHaveCount(0);
    expect(outbound).toEqual([]);

    other.failLogoPreference = true;
    await otherPage.reload();
    const readFailure = await openPreferences(otherPage, language, 'click');
    await expect(readFailure.getByText(t.companyLogoSettings.readError)).toBeVisible();
    await expect(readFailure.getByRole('switch')).toHaveAttribute('aria-disabled', 'true');
    expect(outbound).toEqual([]);
    await readFailure.getByRole('button', { name: t.companyLogoSettings.close }).click();
    await otherPage.getByRole('button', { name: t.nav.logout }).click();
    await expect(otherPage.getByRole('heading', { name: t.login.title })).toBeVisible();
    await expect(otherPage.getByTestId('company-logo')).toHaveCount(0);

    const switchedPage = await device.newPage();
    const switched = await setupMockSupabase(switchedPage, { userId: '00000000-0000-4000-8000-000000000088' });
    await configureView(switchedPage, language, 'light');
    switched.logoPreferenceRow = state.logoPreferenceRow;
    await cacheArtwork(switched);
    await switchedPage.goto('/');
    const switchedPreferences = await openPreferences(switchedPage, language, 'click');
    await expect(switchedPreferences.getByRole('switch')).toBeChecked();
  } finally {
    await device.close();
  }
});

test('stages and cancels generated icons, refreshes conflicts, and restores automatic mode without job writes', async ({ page, isMobile }) => {
  const language = isMobile ? 'de' : 'en';
  const t = TRANSLATIONS[language];
  const state = await setupMockSupabase(page);
  await configureView(page, language, isMobile ? 'dark' : 'light');
  state.logoPreferenceRow = { user_id: state.userId, automatic_lookup_enabled: false, revision: 1 };
  const company = await cacheArtwork(state);
  const secondId = '00000000-0000-4000-8000-000000000109';
  state.jobs.push({ ...state.jobs[0], id: secondId, position: 'QA Engineer' });
  state.jobCompanies.push({ ...state.jobCompanies[0], job_id: secondId });
  const originalJobs = structuredClone(state.jobs);
  const originalEvents = structuredClone(state.events);
  const modeRequests: number[] = [];
  await page.route('**/api/company-logos/save', async route => {
    const { companyId, mode, expectedRevision, expectedAssociationRevision } = route.request().postDataJSON();
    expect(companyId).toBe(company.id);
    expect(expectedAssociationRevision).toBe(1);
    modeRequests.push(expectedRevision);
    if (expectedRevision !== company.revision) {
      await route.fulfill({ status: 409, json: { code: 'company_revision_conflict' } });
      return;
    }
    Object.assign(company, {
      logo_mode: mode, logo_provider: null, logo_object_path: null, logo_verified_at: null, revision: company.revision + 1,
    });
    await route.fulfill({ json: { company } });
  });
  const resolutions: string[] = [];
  await page.route('**/api/company-logos/resolve', async route => {
    resolutions.push(route.request().url());
    await route.fulfill({ json: { outcome: 'disabled' } });
  });
  await page.goto('/');
  const logos = page.locator(`[data-company-id="${company.id}"] [data-testid="company-logo"]`);
  await expect(logos.first()).toHaveAttribute('data-company-logo-state', 'image');
  await openEditor(page, company.id, language);
  const toggle = page.getByTestId('company-identity-toggle');
  const generated = page.getByRole('button', { name: t.modal.companyIdentity.useGenerated });
  const save = page.locator('button[type="submit"][form="job-form"]');
  await expect(toggle).toContainText('Logo.dev');
  await expect(toggle).toContainText(t.modal.companyIdentity.affectedShared.replace('{count}', '2'));
  if (isMobile) await generated.tap();
  else await generated.press('Enter');
  await expect(page.getByRole('dialog').getByTestId('company-logo').first()).toHaveAttribute('data-company-logo-state', 'monogram');
  await page.getByRole('button', { name: t.board.cancel }).click();
  await page.getByRole('button', { name: t.modal.discard }).click();
  expect(modeRequests).toEqual([]);
  await expect(logos.first()).toHaveAttribute('data-company-logo-state', 'image');

  await openEditor(page, company.id, language);
  await generated.click();
  company.revision = 2;
  await save.click();
  await expect(page.getByText(t.modal.companyIdentity.conflictError)).toBeVisible();
  expect(modeRequests).toEqual([1]);
  await generated.click();
  await save.click();
  await expect(logos.first()).toHaveAttribute('data-company-logo-state', 'monogram');
  await expect(logos.nth(1)).toHaveAttribute('data-company-logo-state', 'monogram');
  expect(modeRequests).toEqual([1, 2]);
  expect(state.jobs).toEqual(originalJobs);
  expect(state.events).toEqual(originalEvents);
  expect(state.patchJobsCount).toBe(0);
  expect(state.postJobsCount).toBe(0);

  await page.reload();
  await expect(logos.first()).toHaveAttribute('data-company-logo-state', 'monogram');
  await openEditor(page, company.id, language);
  await page.getByRole('button', { name: t.modal.companyIdentity.restoreAutomatic }).click();
  await save.click();
  await expect.poll(() => company.logo_mode).toBe('automatic');
  expect(company.website_domain).toBe('acme.com');
  expect(modeRequests).toEqual([1, 2, 3]);
  expect(resolutions).toEqual([]);
  expect(state.patchJobsCount).toBe(0);
});

test('changing lookup in another tab discards a pending explicit search', async ({ page, context, isMobile }) => {
  test.skip(isMobile, 'One two-tab check is sufficient');
  const state = await setupMockSupabase(page);
  await configureView(page, 'en', 'light');
  const company = await cacheArtwork(state);
  const sibling = await context.newPage();
  const sharedAccount = await setupMockSupabase(sibling);
  await configureView(sibling, 'en', 'light');
  await cacheArtwork(sharedAccount);
  Object.defineProperty(sharedAccount, 'logoPreferenceRow', {
    get: () => state.logoPreferenceRow,
    set: row => { state.logoPreferenceRow = row; },
  });
  let finishSearch!: () => void;
  const pendingSearch = new Promise<void>(resolve => { finishSearch = resolve; });
  await page.route('**/api/company-logos/search', async route => {
    await pendingSearch;
    await route.fulfill({ json: { outcome: 'candidates', candidates: [{ name: 'Acme', domain: 'acme.net' }] } });
  });
  try {
    await page.goto('/');
    await openEditor(page, company.id, 'en');
    const request = page.waitForRequest('**/api/company-logos/search');
    await page.getByTestId('company-logo-search-button').click();
    await request;
    await sibling.goto('/');
    const settings = await openPreferences(sibling, 'en', 'click');
    await settings.getByRole('switch').click();
    await expect.poll(() => state.logoPreferenceRow?.automatic_lookup_enabled).toBe(false);
    await expect(page.getByTestId('company-search-disabled-notice')).toBeVisible();
    const response = page.waitForResponse('**/api/company-logos/search');
    finishSearch();
    await (await response).finished();
    await expect(page.getByTestId('company-logo-candidate-acme.net')).toHaveCount(0);
    await expect(page.getByTestId('company-logo-search-button')).toBeDisabled();
  } finally {
    finishSearch();
  }
});
