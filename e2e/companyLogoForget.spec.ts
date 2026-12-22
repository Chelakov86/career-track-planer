import { expect, test } from '@playwright/test';
import { TRANSLATIONS } from '../src/constants';
import { rangeHeaders, setupMockSupabase } from './mockSupabase';

test('unused company settings support retention, cancel, relinking and removal across reloads', async ({ page, isMobile }) => {
  const language = isMobile ? 'de' : 'en';
  const t = TRANSLATIONS[language];
  const state = await setupMockSupabase(page);
  const company = state.companies[0];
  state.companies.push({ ...company, id: 'foreign-company', user_id: 'other-owner', display_name: 'Foreign Corp' });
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
