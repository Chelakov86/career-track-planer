import { expect, test, type Page } from '@playwright/test';
import { TRANSLATIONS } from '../src/constants';
import type { Language } from '../src/types';
import { rangeHeaders, setupMockSupabase } from './mockSupabase';

async function configureView(page: Page, language: Language, isMobile = false) {
  await page.addInitScript(({ language, isMobile, offline }) => {
    localStorage.setItem('career_track_language', language);
    localStorage.setItem('career_track_theme', isMobile ? 'dark' : 'light');
    if (!offline) return;
    document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = `
        svg { width: 16px; height: 16px; }
        .hidden { display: none; }
        @media (min-width: 768px) {
          header.md\\:hidden, .md\\:hidden { display: none; }
          .md\\:flex { display: flex; }
          .md\\:block { display: block; }
        }
      `;
      document.head.append(style);
    });
  }, { language, isMobile, offline: !process.env.TEST_TAILWIND_PATH });
  await page.route('**/api/company-logos/resolve', route => route.fulfill({ json: { outcome: 'disabled' } }));
}

test('unused company settings support retention, cancel, relinking and removal across reloads', async ({ page, isMobile }) => {
  const language = isMobile ? 'de' : 'en';
  const t = TRANSLATIONS[language];
  const state = await setupMockSupabase(page);
  const company = state.companies[0];
  state.companies.push({ ...company, id: 'foreign-company', user_id: 'other-owner', display_name: 'Foreign Corp' });
  await configureView(page, language, isMobile);
  let requests = 0;
  let relink: Record<string, unknown> | null = null;
  await page.route('**/api/company-logos/forget', async route => {
    requests += 1;
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ companyId: company.id, expectedRevision: company.revision });
    expect(route.request().headers().authorization).toMatch(/^Bearer /);
    if (relink) {
      state.jobCompanies.push(relink);
      await route.fulfill({ status: 409, json: { code: 'company_in_use' } });
      return;
    }
    state.companies = state.companies.filter(row => row.id !== company.id);
    await route.fulfill({ status: 204 });
  });

  await page.goto('/');
  await expect(page.locator('html')).toHaveClass(isMobile ? /dark/ : /^(?!.*\bdark\b).*$/);
  const settings = page.getByRole('dialog', { name: t.companyLogoSettings.title });
  const close = async () => {
    await settings.getByRole('button', { name: t.companyLogoSettings.close }).click();
    if (isMobile) await page.getByRole('button', { name: t.nav.closeMenu }).tap();
  };
  const open = async () => {
    if (isMobile) await page.getByRole('button', { name: t.nav.openMenu }).tap();
    await page.getByRole('button', { name: t.companyLogoSettings.title }).click();
  };
  const deleteJob = async () => {
    await page.locator('.job-card').filter({ hasText: 'Frontend Engineer' }).first()
      .getByRole('button', { name: t.board.deleteJob }).click();
    await page.getByRole('button', { name: t.board.confirmDelete, exact: true }).click();
    await expect.poll(() => state.jobCompanies.filter(link => link.company_id === company.id).length).toBe(0);
  };
  const forget = settings.getByRole('button', { name: t.companyLogoSettings.forgetCompany(company.display_name) });
  const confirm = page.getByRole('dialog', { name: t.companyLogoSettings.forgetTitle(company.display_name) });

  await open();
  await expect(settings.getByText(t.companyLogoSettings.unusedEmpty)).toBeVisible();
  await close();
  await deleteJob();
  await open();
  await forget.click();
  const cancel = confirm.getByRole('button', { name: t.companyLogoSettings.forgetCancel });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(forget).toBeFocused();
  expect(requests).toBe(0);
  await close();

  await page.getByRole('button', { name: t.board.addJob }).first().click();
  const companyInput = page.getByRole('textbox', { name: t.board.placeholders.company, exact: true });
  await companyInput.fill('Acme');
  const suggestion = page.getByTestId(`company-suggestion-${company.id}`);
  await expect(suggestion).toContainText(t.modal.companyIdentity.retainedBadge);
  await suggestion.click();
  await page.getByRole('textbox', { name: t.board.placeholders.position, exact: true }).fill('Frontend Engineer');
  await page.getByRole('button', { name: t.board.save, exact: true }).click();
  await expect.poll(() => state.jobCompanies.find(link => link.company_id === company.id)).toBeTruthy();
  relink = state.jobCompanies[0];
  await deleteJob();

  await open();
  await forget.click();
  await confirm.getByRole('button', { name: t.companyLogoSettings.forget, exact: true }).click();
  await expect(settings.getByRole('alert')).toHaveText(t.companyLogoSettings.forgetResult.changed);
  await expect(settings.getByText(t.companyLogoSettings.unusedEmpty)).toBeVisible();
  expect(state.companies).toContain(company);
  // The competing device removes its association before the owner tries again.
  state.jobCompanies = [];
  relink = null;
  await close();
  await open();

  // Fail the second page of an otherwise valid list; no partial result becomes actionable.
  await page.route('**/rest/v1/rpc/list_unused_companies?*', async route => {
    const offset = Number(new URL(route.request().url()).searchParams.get('offset'));
    if (offset > 0) await route.fulfill({ status: 500, json: { message: 'List interrupted' } });
    else await route.fulfill({
      json: [{ id: company.id, display_name: company.display_name, revision: company.revision }],
      headers: rangeHeaders(2, 0, 1),
    });
  });
  await close();
  await open();
  await expect(settings.getByText(t.companyLogoSettings.unusedError)).toBeVisible();
  await expect(forget).toHaveCount(0);
  await page.unroute('**/rest/v1/rpc/list_unused_companies?*');
  await settings.getByRole('button', { name: t.companyLogoSettings.unusedRetry }).click();

  await forget.click();
  await confirm.getByRole('button', { name: t.companyLogoSettings.forget, exact: true }).click();
  await expect(settings.getByText(t.companyLogoSettings.forgetResult.forgotten)).toBeVisible();
  await expect(settings.getByText(t.companyLogoSettings.unusedEmpty)).toBeVisible();
  expect(requests).toBe(2);
  expect(state.companies.map(row => row.id)).toEqual(['foreign-company']);
  await close();

  const verifySuggestionRemoved = async () => {
    await page.getByRole('button', { name: t.board.addJob }).first().click();
    await companyInput.fill('Acme');
    await expect(suggestion).toHaveCount(0);
  };
  await verifySuggestionRemoved();
  await page.reload();
  await verifySuggestionRemoved();
});

test('an open unused-company list refreshes after same-account tab changes and on tab return', async ({ page, context, isMobile }) => {
  test.skip(isMobile, 'Two-tab updates run on desktop');
  const t = TRANSLATIONS.en;
  const sibling = await context.newPage();
  const [state, siblingState] = await Promise.all([setupMockSupabase(page), setupMockSupabase(sibling)]);
  await Promise.all([configureView(page, 'en'), configureView(sibling, 'en')]);
  const acme = state.companies[0];
  const beta = {
    ...acme,
    id: '00000000-0000-4000-8000-000000000399',
    display_name: 'Beta Corp',
    normalized_name: 'beta corp',
    revision: acme.revision,
  };
  state.companies.push(beta);
  siblingState.companies = state.companies;
  state.jobs = [];
  siblingState.jobs = [];
  state.jobCompanies = [];
  siblingState.jobCompanies = state.jobCompanies;

  await sibling.route('**/api/company-logos/forget', async route => {
    expect(route.request().postDataJSON()).toEqual({ companyId: beta.id, expectedRevision: beta.revision });
    state.companies.splice(state.companies.indexOf(beta), 1);
    await route.fulfill({ status: 204 });
  });
  await Promise.all([page.goto('/'), sibling.goto('/')]);
  await page.getByRole('button', { name: t.companyLogoSettings.title }).click();
  const settings = page.getByRole('dialog', { name: t.companyLogoSettings.title });
  const acmeForget = settings.getByRole('button', { name: t.companyLogoSettings.forgetCompany(acme.display_name) });
  const betaForget = settings.getByRole('button', { name: t.companyLogoSettings.forgetCompany(beta.display_name) });
  await expect(acmeForget).toBeVisible();
  await expect(betaForget).toBeVisible();

  await sibling.getByRole('button', { name: t.board.addJob }).first().click();
  await sibling.getByRole('textbox', { name: t.board.placeholders.company, exact: true }).fill('Acme');
  await sibling.getByTestId(`company-suggestion-${acme.id}`).click();
  await sibling.getByRole('textbox', { name: t.board.placeholders.position, exact: true }).fill('Engineer');
  await sibling.getByRole('button', { name: t.board.save, exact: true }).click();
  await expect.poll(() => state.jobCompanies[0]?.company_id).toBe(acme.id);
  await expect(acmeForget).toHaveCount(0);
  await expect(betaForget).toBeVisible();

  await sibling.getByRole('button', { name: t.companyLogoSettings.title }).click();
  const siblingSettings = sibling.getByRole('dialog', { name: t.companyLogoSettings.title });
  await siblingSettings.getByRole('button', { name: t.companyLogoSettings.forgetCompany(beta.display_name) }).click();
  await sibling.getByRole('dialog', { name: t.companyLogoSettings.forgetTitle(beta.display_name) })
    .getByRole('button', { name: t.companyLogoSettings.forget, exact: true }).click();
  await expect(settings.getByText(t.companyLogoSettings.unusedEmpty)).toBeVisible();

  // Simulate a change on another device with no same-origin broadcast.
  state.jobCompanies.splice(0, 1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(acmeForget).toBeVisible();
  await expect(betaForget).toHaveCount(0);

  // Reloading the sibling triggers automatic repair of its now-missing link.
  await sibling.reload();
  await expect.poll(() => state.jobCompanies[0]?.company_id).toBe(acme.id);
  await expect(settings.getByText(t.companyLogoSettings.unusedEmpty)).toBeVisible();
});

test('only the application not-found response removes a company from local caches', async ({ page, isMobile }) => {
  test.skip(isMobile, 'HTTP error handling runs once');
  const t = TRANSLATIONS.en;
  const state = await setupMockSupabase(page);
  await configureView(page, 'en');
  const company = state.companies[0];
  state.jobs = [];
  state.jobCompanies = [];
  let removedElsewhere = false;
  await page.route('**/api/company-logos/forget', async route => {
    if (!removedElsewhere) {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Route not found' });
      return;
    }
    state.companies = [];
    await route.fulfill({ status: 404, json: { code: 'company_not_found' } });
  });

  await page.goto('/');
  const trigger = page.getByRole('button', { name: t.companyLogoSettings.title });
  const settings = page.getByRole('dialog', { name: t.companyLogoSettings.title });
  const forget = settings.getByRole('button', { name: t.companyLogoSettings.forgetCompany(company.display_name) });
  const confirm = page.getByRole('dialog', { name: t.companyLogoSettings.forgetTitle(company.display_name) });
  const attempt = async () => {
    await forget.click();
    await confirm.getByRole('button', { name: t.companyLogoSettings.forget, exact: true }).click();
  };
  await trigger.click();
  await attempt();
  await expect(settings.getByRole('alert')).toHaveText(t.companyLogoSettings.forgetResult.error);
  await expect(forget).toBeFocused();
  await settings.getByRole('button', { name: t.companyLogoSettings.close }).click();
  await trigger.click();
  await expect(forget).toBeVisible();

  removedElsewhere = true;
  await attempt();
  await expect(settings.getByRole('alert')).toHaveText(t.companyLogoSettings.forgetResult.changed);
  await expect(settings.getByText(t.companyLogoSettings.unusedEmpty)).toBeVisible();
});
