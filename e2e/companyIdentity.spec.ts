import { test, expect } from '@playwright/test';
import { rangeHeaders, setupMockSupabase } from './mockSupabase';
import { TRANSLATIONS } from '../src/constants';

const DE = TRANSLATIONS.de;
const EN = TRANSLATIONS.en;

test.use({ storageState: { cookies: [], origins: [] } });

async function addJobViaModal(
  page: import('@playwright/test').Page,
  company: string,
  position: string,
  t = DE
) {
  await page.getByRole('button', { name: t.board.addJob }).first().click();
  await page.getByRole('textbox', { name: t.board.placeholders.company, exact: true }).fill(company);
  await page.getByRole('textbox', { name: t.board.placeholders.position, exact: true }).fill(position);
  await page.getByRole('button', { name: t.board.save }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 10000 });
}

test.describe('Company identity association UI (#116)', () => {
  test('reuses one account-owned Company across case/whitespace variants while preserving job text and Event Log', async ({ page }) => {
    const state = await setupMockSupabase(page);
    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    const initialUpdatedAt = state.jobs[0].updated_at;

    await addJobViaModal(page, '  Microsoft  ', 'Staff Engineer');
    const firstCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Staff Engineer' }).first();
    await expect(firstCard).toBeVisible({ timeout: 10000 });
    await expect(firstCard).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/);

    const firstCompanyId = await firstCard.getAttribute('data-company-id');
    const firstJobUpdatedAt = state.jobs.find((j) => j.position === 'Staff Engineer')?.updated_at;

    await addJobViaModal(page, 'microsoft', 'Product Manager');
    const secondCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Product Manager' }).first();
    await expect(secondCard).toBeVisible({ timeout: 10000 });
    await expect(secondCard).toHaveAttribute('data-company-id', firstCompanyId!);

    // Original application company text is preserved (trimmed by modal form, original casing kept).
    await expect(firstCard).toContainText('Microsoft');
    await expect(secondCard).toContainText('microsoft');

    // Only one Microsoft Company record created, two job associations pointing to it.
    expect(state.companies.filter((c) => c.normalized_name === 'microsoft')).toHaveLength(1);
    expect(state.jobCompanies.filter((a) => a.company_id === firstCompanyId)).toHaveLength(2);

    // Exactly one creation event per created job (+1 initial Acme job = 3 total).
    expect(state.events).toHaveLength(3);
    expect(state.jobs.find((j) => j.company === 'Acme Corp')?.updated_at).toBe(initialUpdatedAt);
    expect(state.jobs.find((j) => j.position === 'Staff Engineer')?.updated_at).toBe(firstJobUpdatedAt);
  });

  test('failed job creation rolls back optimistic UI and creates no Company', async ({ page }) => {
    const state = await setupMockSupabase(page);
    state.failAddJob = true;

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Ghost Corp');
    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Backend Engineer');
    await page.getByRole('button', { name: DE.board.save }).click();

    await expect(page.getByText(DE.board.errorSave)).toBeVisible({ timeout: 5000 });
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(state.associateCalls).toHaveLength(0);
    expect(state.companies).toHaveLength(0);
    expect(state.jobs.some((j) => j.company === 'Ghost Corp')).toBe(false);
    expect(state.events).toHaveLength(1);
  });

  test('failed association keeps saved job usable with monogram and retries without duplicating the insert (DE/EN, light/dark)', async ({ page }) => {
    const state = await setupMockSupabase(page);
    state.failAssociateCount = 1;

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    await addJobViaModal(page, 'Contoso AG', 'Platform Architect');

    const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Platform Architect' }).first();
    await expect(card).toBeVisible({ timeout: 10000 });
    await expect(card.getByTestId('company-logo')).toHaveAttribute('data-company-monogram', 'CA');
    expect(await card.getAttribute('data-company-id')).toBeNull();

    // German retry banner is visible in light mode.
    const banner = page.getByTestId('company-association-retry-banner');
    await expect(banner).toBeVisible({ timeout: 5000 });
    await expect(banner).toContainText('Contoso AG');
    await expect(page.getByTestId('company-association-retry-button')).toHaveText(DE.board.retryCompanyAssociation);

    // Check dark mode renders cleanly without hiding the banner or retry button.
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await expect(banner).toBeVisible();
    await expect(page.getByTestId('company-association-retry-button')).toBeVisible();

    // Switch language to English via localStorage + reload? Instead verify EN copy on a fresh failure.
    expect(state.postJobsCount).toBe(1);
    expect(state.events).toHaveLength(2);

    // Retry association -> must NOT call POST /rest/v1/jobs again.
    await page.getByTestId('company-association-retry-button').click();
    await expect(banner).not.toBeVisible({ timeout: 5000 });
    await expect(card).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/);

    expect(state.postJobsCount).toBe(1);
    expect(state.associateCalls).toHaveLength(2);
    expect(state.associateCalls[0].p_job_id).toBe(state.associateCalls[1].p_job_id);
    expect(state.events).toHaveLength(2);
  });

  test('shows English retry copy when app language is EN', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('career_track_language', 'en');
    });
    const state = await setupMockSupabase(page);
    state.failAssociateCount = 1;

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    await addJobViaModal(page, 'Northwind GmbH', 'Solutions Engineer', EN);
    const banner = page.getByTestId('company-association-retry-banner');
    await expect(banner).toBeVisible({ timeout: 5000 });
    await expect(banner).toContainText('Northwind GmbH');
    await expect(page.getByTestId('company-association-retry-button')).toHaveText(EN.board.retryCompanyAssociation);

    await page.getByTestId('company-association-retry-button').click();
    await expect(banner).not.toBeVisible({ timeout: 5000 });
    expect(state.postJobsCount).toBe(1);
  });

  test('employer change re-associates while retaining prior Company; non-employer edit skips association; deleted job retains Company', async ({ page }) => {
    const state = await setupMockSupabase(page);
    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    await addJobViaModal(page, 'Alpha GmbH', 'Frontend Dev');
    const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Dev' }).first();
    await expect(card).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/);
    const alphaCompanyId = await card.getAttribute('data-company-id');
    expect(state.associateCalls).toHaveLength(1);

    // Non-employer edit (notes only) should NOT call associate_job_company.
    await card.getByRole('button', { name: DE.board.editJob }).click();
    await page.getByPlaceholder(DE.board.placeholders.notes).fill('Updated notes only');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(200);
    expect(state.associateCalls).toHaveLength(1);

    // Employer change should re-associate to Beta AG while retaining Alpha GmbH.
    await card.getByRole('button', { name: DE.board.editJob }).click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Beta AG');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 10000 });

    await expect(card).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/);
    await expect(card).not.toHaveAttribute('data-company-id', alphaCompanyId!);
    const betaCompanyId = await card.getAttribute('data-company-id');
    expect(betaCompanyId).toMatch(/^[0-9a-f-]{36}$/);
    expect(state.companies.some((c) => c.id === alphaCompanyId)).toBe(true);
    expect(state.companies.some((c) => c.id === betaCompanyId)).toBe(true);

    // Delete the Beta AG job -> Beta AG Company is retained and reused on a later save.
    await card.getByRole('button', { name: DE.board.deleteJob }).click();
    await page.getByRole('button', { name: DE.board.confirmDelete, exact: true }).click();
    await expect(card).not.toBeVisible({ timeout: 10000 });
    expect(state.companies.some((c) => c.id === betaCompanyId)).toBe(true);
    expect(state.jobCompanies).toHaveLength(0);

    await addJobViaModal(page, 'beta ag', 'Senior Dev');
    const reusedCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Senior Dev' }).first();
    await expect(reusedCard).toHaveAttribute('data-company-id', betaCompanyId!);
  });

  test('switching accounts clears prior account company and association state', async ({ page }) => {
    const stateA = await setupMockSupabase(page, {
      userId: '00000000-0000-4000-8000-0000000000a1',
      email: 'account-a@example.invalid',
    });
    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    await addJobViaModal(page, 'Shared Name Co', 'Role A');
    const cardA = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Role A' }).first();
    await expect(cardA).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/);
    const companyIdA = await cardA.getAttribute('data-company-id');
    expect(stateA.companies).toHaveLength(1);

    // Clear route and switch to Account B with its own isolated mock state.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const stateB = await setupMockSupabase(page, {
      userId: '00000000-0000-4000-8000-0000000000b2',
      email: 'account-b@example.invalid',
    });
    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Role A')).not.toBeVisible();

    await addJobViaModal(page, 'Shared Name Co', 'Role B');
    const cardB = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Role B' }).first();
    await expect(cardB).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/);
    expect(stateB.companies).toHaveLength(1);
    expect(stateB.companies[0].user_id).toBe('00000000-0000-4000-8000-0000000000b2');
    // Account B has its own independent companies array and never leaks Account A's jobs or associations.
    expect(companyIdA).toBeTruthy();
  });
});

test('a late initial metadata read cannot erase a newly saved link', async ({ page }) => {
  const state = await setupMockSupabase(page);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const firstRead = page.waitForRequest('**/rest/v1/job_companies?*');
  await page.route('**/rest/v1/job_companies?*', async route => {
    await delayed;
    await route.fulfill({ json: [], headers: rangeHeaders(0) });
  }, { times: 1 });
  await page.goto('/');
  await firstRead;
  await addJobViaModal(page, 'Mercury', 'Designer');
  const card = page.locator('.job-card').filter({ hasText: 'Designer' }).first();
  await expect(card).toHaveAttribute('data-company-id', /.+/);
  const id = await card.getAttribute('data-company-id');
  release();
  await expect.poll(() => state.companyGetCounts.job_companies).toBeGreaterThan(0);
  await expect(card).toHaveAttribute('data-company-id', id!);
});

test('a late failure for the old employer cannot restore its retry banner', async ({ page }) => {
  await setupMockSupabase(page);
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const rpc = '**/rest/v1/rpc/associate_job_company';
  const firstSave = page.waitForRequest(rpc);
  await page.route(rpc, async route => {
    await delayed;
    await route.fulfill({ status: 409, json: { message: 'expected_name_mismatch' } });
  }, { times: 1 });
  await page.goto('/');
  await addJobViaModal(page, 'Alpha', 'Designer');
  await firstSave;
  const card = page.locator('.job-card').filter({ hasText: 'Designer' }).first();
  await card.getByRole('button', { name: DE.board.editJob }).click();
  await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Beta');
  await page.getByRole('button', { name: DE.board.save }).click();
  await expect(card).toHaveAttribute('data-company-id', /.+/);
  const handled = page.waitForEvent('console', msg => msg.text().includes('Error associating job company'));
  release();
  await handled;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByTestId('company-association-retry-banner')).toHaveCount(0);
  await expect(card).toContainText('Beta');
});
