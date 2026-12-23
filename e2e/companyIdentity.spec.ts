import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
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
    expect(state.companies.some((c) => c.normalized_name === 'ghost corp')).toBe(false);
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
    await expect.poll(() => state.jobCompanies.some((a) => a.company_id === betaCompanyId)).toBe(false);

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
    expect(stateA.companies.filter((c) => c.normalized_name === 'shared name co')).toHaveLength(1);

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
    const sharedB = stateB.companies.filter((c) => c.normalized_name === 'shared name co');
    expect(sharedB).toHaveLength(1);
    expect(sharedB[0].user_id).toBe('00000000-0000-4000-8000-0000000000b2');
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

async function saveWithDelayedAssociationFailure(page: import('@playwright/test').Page) {
  const state = await setupMockSupabase(page);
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

  const releaseFailure = async () => {
    const handled = page.waitForEvent('console', msg => msg.text().includes('Error associating job company'));
    release();
    await handled;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByTestId('company-association-retry-banner')).toHaveCount(0);
  };
  return { state, card, releaseFailure };
}

test('a late failure for the old employer cannot restore its retry banner', async ({ page }) => {
  const { card, releaseFailure } = await saveWithDelayedAssociationFailure(page);
  await card.getByRole('button', { name: DE.board.editJob }).click();
  await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Beta');
  await page.getByRole('button', { name: DE.board.save }).click();
  await expect(card).toHaveAttribute('data-company-id', /.+/);
  await releaseFailure();
  await expect(card).toContainText('Beta');
});

test('a late association failure after a remote employer change cannot restore the original retry', async ({ page }) => {
  const { state, card, releaseFailure } = await saveWithDelayedAssociationFailure(page);
  // A second client saves and links the new employer before the original RPC fails.
  const saved = state.jobs.find(job => job.position === 'Designer')!;
  saved.company = 'Acme Corp';
  state.jobCompanies.push({ ...state.jobCompanies[0], job_id: saved.id });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(card).toContainText('Acme Corp');
  await expect(card).toHaveAttribute('data-company-id', state.companies[0].id);
  await releaseFailure();
});

test('a rejected employer edit keeps the original association retry usable', async ({ page }) => {
  const state = await setupMockSupabase(page);
  state.failAssociateCount = 1;
  await page.goto('/');
  await addJobViaModal(page, 'Alpha', 'Designer');
  const banner = page.getByTestId('company-association-retry-banner');
  await expect(banner).toContainText('Alpha');
  const card = page.locator('.job-card').filter({ hasText: 'Designer' }).first();
  await card.getByRole('button', { name: DE.board.editJob }).click();
  await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Beta');
  let rejectEdit!: () => void;
  const pending = new Promise<void>(resolve => { rejectEdit = resolve; });
  await page.route('**/rest/v1/jobs?*', async route => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    await pending;
    await route.fulfill({ status: 403, json: { message: 'Edit rejected' } });
  });
  await page.getByRole('button', { name: DE.board.save }).click();
  await expect(card).toContainText('Beta');
  rejectEdit();
  await expect(card).toContainText('Alpha');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: DE.modal.discard, exact: true }).click();
  await expect(banner).toContainText('Alpha');
  await page.getByTestId('company-association-retry-button').click();
  await expect(card).toHaveAttribute('data-company-id', /.+/);
  await expect(banner).toHaveCount(0);
  expect(state.associateCalls.map(call => call.p_expected_company_name)).toEqual(['Alpha', 'Alpha']);
});

test.describe('Company pagination, error isolation and link repair (#117)', () => {
  test('fetches companies and links completely across capped pages without triggering unnecessary repairs', async ({ page }) => {
    const state = await setupMockSupabase(page, { seedInitialCompany: false });
    state.cap = 2;
    const today = state.jobs[0].date_added;
    state.jobs = [];
    state.companies = [];
    state.jobCompanies = [];

    for (let i = 1; i <= 5; i++) {
      const jobId = `00000000-0000-4000-8000-00000000100${i}`;
      const companyId = `00000000-0000-4000-8000-00000000200${i}`;
      const name = `Paginated Co ${i}`;
      state.jobs.push({
        id: jobId,
        user_id: state.userId,
        company: name,
        position: `Engineer ${i}`,
        location: 'Remote',
        status: 'RESEARCH',
        date_added: today,
        last_updated: today,
        updated_at: `${today}T10:0${i}:00Z`,
        notes: '',
        salary: null,
        link: null,
      });
      state.companies.push({
        id: companyId,
        user_id: state.userId,
        display_name: name,
        normalized_name: name.toLowerCase(),
        website_domain: null,
        domain_provenance: null,
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T10:00:00Z`,
        updated_at: `${today}T10:00:00Z`,
      });
      state.jobCompanies.push({
        job_id: jobId,
        user_id: state.userId,
        company_id: companyId,
        normalized_company_name_snapshot: name.toLowerCase(),
        association_source: 'automatic',
        needs_review: false,
        domain_hint: null,
        revision: 1,
        created_at: `${today}T10:00:00Z`,
        updated_at: `${today}T10:00:00Z`,
      });
    }

    await page.goto('/');
    for (let i = 1; i <= 5; i++) {
      const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: `Engineer ${i}` }).first();
      await expect(card).toHaveAttribute('data-company-id', `00000000-0000-4000-8000-00000000200${i}`, { timeout: 10000 });
      await expect(card).toHaveAttribute('data-company-discovery-eligible', 'true');
    }

    expect(state.companyOffsets).toEqual([0, 2, 4]);
    expect(state.jobCompanyOffsets).toEqual([0, 2, 4]);
    expect(state.associateCalls).toHaveLength(0);
  });

  test('interrupted company reads keep jobs and Timeline usable with monograms and trigger zero repairs', async ({ page, isMobile }) => {
    const state = await setupMockSupabase(page, { seedInitialCompany: false });
    state.cap = 2;
    state.failJobCompaniesAtOffset = 2;
    const today = state.jobs[0].date_added;
    state.jobs = [];
    state.companies = [];
    state.jobCompanies = [];
    state.events = [];

    for (let i = 1; i <= 4; i++) {
      const jobId = `00000000-0000-4000-8000-00000000300${i}`;
      const companyId = `00000000-0000-4000-8000-00000000400${i}`;
      const name = `Isolated Corp ${i}`;
      state.jobs.push({
        id: jobId,
        user_id: state.userId,
        company: name,
        position: `Role ${i}`,
        location: 'Berlin',
        status: 'RESEARCH',
        date_added: today,
        last_updated: today,
        updated_at: `${today}T10:0${i}:00Z`,
        notes: '',
        salary: null,
        link: null,
      });
      if (i === 1) {
        state.events.push({
          id: '00000000-0000-4000-8000-000000006001',
          job_id: jobId,
          user_id: state.userId,
          from_status: null,
          to_status: 'RESEARCH',
          occurred_on: today,
          created_at: `${today}T10:01:00Z`,
          backfilled: false,
        });
      }
      state.companies.push({
        id: companyId,
        user_id: state.userId,
        display_name: name,
        normalized_name: name.toLowerCase(),
        website_domain: null,
        domain_provenance: null,
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T10:00:00Z`,
        updated_at: `${today}T10:00:00Z`,
      });
      state.jobCompanies.push({
        job_id: jobId,
        user_id: state.userId,
        company_id: companyId,
        normalized_company_name_snapshot: name.toLowerCase(),
        association_source: 'automatic',
        needs_review: false,
        domain_hint: null,
        revision: 1,
        created_at: `${today}T10:00:00Z`,
        updated_at: `${today}T10:00:00Z`,
      });
    }

    await page.goto('/');
    for (let i = 1; i <= 4; i++) {
      const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: `Role ${i}` }).first();
      await expect(card).toBeVisible({ timeout: 10000 });
      await expect(card.getByTestId('company-logo')).toHaveAttribute('data-company-monogram', 'IC');
      await expect(card).toHaveAttribute('data-company-discovery-eligible', 'false');
    }

    // Wait briefly to confirm interrupted page never triggers create/repair calls.
    await page.waitForTimeout(300);
    expect(state.jobCompanyOffsets).toContain(2);
    expect(state.associateCalls).toHaveLength(0);
    await expect(page.getByText(DE.board.errorLoad)).toHaveCount(0);

    // Navigating to Timeline still renders cleanly without error state.
    if (isMobile) {
      await page.locator('header button[aria-controls="app-sidebar"]').click();
    }
    await page.locator('aside').getByRole('link', { name: DE.nav.timeline }).click();
    await expect(page.getByTestId('activity-row')).toHaveCount(1, { timeout: 10000 });
  });

  test('repairs missing links on load while skipping blank legacy company names without mutating job history', async ({ page }) => {
    const state = await setupMockSupabase(page, { seedInitialCompany: false });
    const today = state.jobs[0].date_added;
    const initialUpdatedAt = state.jobs[0].updated_at;
    state.jobs.push(
      {
        id: '00000000-0000-4000-8000-000000005001',
        user_id: state.userId,
        company: 'Beta GmbH',
        position: 'Site Reliability Engineer',
        location: 'Munich',
        status: 'APPLIED',
        date_added: today,
        last_updated: today,
        updated_at: `${today}T11:00:00Z`,
        notes: '',
        salary: null,
        link: null,
      },
      {
        id: '00000000-0000-4000-8000-000000005002',
        user_id: state.userId,
        company: '   ',
        position: 'Legacy Blank Job',
        location: '',
        status: 'RESEARCH',
        date_added: today,
        last_updated: today,
        updated_at: `${today}T11:05:00Z`,
        notes: '',
        salary: null,
        link: null,
      }
    );

    await page.goto('/');
    const acmeCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    const betaCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Site Reliability Engineer' }).first();
    const blankCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Legacy Blank Job' }).first();

    await expect(acmeCard).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/, { timeout: 10000 });
    await expect(betaCard).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/, { timeout: 10000 });
    await expect(blankCard).toBeVisible();
    await expect(blankCard.getByTestId('company-logo')).toHaveAttribute('data-company-logo-state', 'fallback-icon');
    await expect(blankCard.getByTestId('company-logo')).toHaveAttribute('data-company-monogram', '');
    expect(await blankCard.getAttribute('data-company-id')).toBeNull();

    // Only the two non-blank jobs called associate_job_company; zero job inserts/updates or extra events.
    expect(state.associateCalls).toHaveLength(2);
    expect(state.postJobsCount).toBe(0);
    expect(state.jobs[0].updated_at).toBe(initialUpdatedAt);
    expect(state.events).toHaveLength(1);
  });

  test('shows application monogram and suppresses discovery while stale, then repairs older-client edit on tab return', async ({ page }) => {
    const state = await setupMockSupabase(page);
    const initialCompanyId = state.companies[0].id;
    const initialUpdatedAt = state.jobs[0].updated_at;

    await page.goto('/');
    const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    await expect(card).toHaveAttribute('data-company-id', initialCompanyId, { timeout: 10000 });
    await expect(card).toHaveAttribute('data-company-discovery-eligible', 'true');

    // Simulate an older client updating jobs.company directly without updating job_companies.
    state.jobs[0].company = 'Zeta Labs';

    // Hold the repair RPC so we can assert the stale state before repair completes.
    let releaseRepair!: () => void;
    const repairGate = new Promise<void>((resolve) => {
      releaseRepair = resolve;
    });
    const repairRequested = page.waitForRequest('**/rest/v1/rpc/associate_job_company');
    await page.route('**/rest/v1/rpc/associate_job_company', async (route) => {
      await repairGate;
      await route.fallback();
    }, { times: 1 });

    // Return to the tab.
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await repairRequested;

    // While stale: shows Zeta Labs' own monogram (ZL), hides stale company ID, suppresses discovery.
    await expect(card).toContainText('Zeta Labs');
    await expect(card.getByTestId('company-logo')).toHaveAttribute('data-company-monogram', 'ZL');
    await expect(card).toHaveAttribute('data-company-stale', 'true');
    await expect(card).toHaveAttribute('data-company-discovery-eligible', 'false');
    expect(await card.getAttribute('data-company-id')).toBeNull();

    // Release repair -> card receives new Zeta Labs Company ID and clears stale flag.
    releaseRepair();
    await expect(card).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/, { timeout: 10000 });
    const repairedId = await card.getAttribute('data-company-id');
    expect(repairedId).not.toBe(initialCompanyId);
    expect(await card.getAttribute('data-company-stale')).toBeNull();
    await expect(card).toHaveAttribute('data-company-discovery-eligible', 'true');

    // Server repair passed the expected previous association revision and preserved job history.
    expect(state.associateCalls).toHaveLength(1);
    expect(state.associateCalls[0]).toMatchObject({
      p_job_id: state.jobs[0].id,
      p_expected_company_name: 'Zeta Labs',
      p_expected_association_revision: 1,
    });
    expect(state.jobs[0].updated_at).toBe(initialUpdatedAt);
    expect(state.events).toHaveLength(1);
  });

  test('ignores a late repair result after the user edits the job to a newer employer', async ({ page }) => {
    const state = await setupMockSupabase(page, { seedInitialCompany: false });
    const jobId = state.jobs[0].id;
    let releaseStaleRepair!: () => void;
    const staleGate = new Promise<void>((resolve) => {
      releaseStaleRepair = resolve;
    });

    const rpcUrl = '**/rest/v1/rpc/associate_job_company';
    const firstRepair = page.waitForRequest(rpcUrl);
    await page.route(rpcUrl, async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      if (body.p_expected_company_name === 'Acme Corp') {
        await staleGate;
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify([{
            job_id: jobId,
            company_id: '00000000-0000-4000-8000-000000009999',
            company_display_name: 'Acme Corp',
            company_normalized_name: 'acme corp',
            company_website_domain: null,
            company_domain_provenance: null,
            company_logo_mode: 'automatic',
            company_review_state: 'none',
            company_revision: 1,
            association_source: 'automatic',
            normalized_company_name_snapshot: 'acme corp',
            needs_review: false,
            domain_hint: null,
            association_revision: 99,
            created_company: true,
          }]),
        });
        return;
      }
      await route.fallback();
    });

    await page.goto('/');
    await firstRepair;

    // User edits the job to Beta AG while the initial Acme Corp repair is still in flight.
    const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    await card.getByRole('button', { name: DE.board.editJob }).click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Beta AG');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible({ timeout: 10000 });
    await expect(card).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/, { timeout: 10000 });
    const betaCompanyId = await card.getAttribute('data-company-id');
    expect(betaCompanyId).not.toBe('00000000-0000-4000-8000-000000009999');

    // Release the outdated Acme Corp repair response (even with higher revision 99) -> must be ignored!
    releaseStaleRepair();
    await page.waitForTimeout(250);
    await expect(card).toHaveAttribute('data-company-id', betaCompanyId!);
    await expect(card).toContainText('Beta AG');
    expect(state.jobs[0].company).toBe('Beta AG');
  });

  test('ignores a late repair result from a previous account after switching accounts', async ({ page }) => {
    const accountAId = '00000000-0000-4000-8000-0000000000a1';
    const accountBId = '00000000-0000-4000-8000-0000000000b2';
    const stateA = await setupMockSupabase(page, {
      userId: accountAId,
      email: 'account-a@example.invalid',
      seedInitialCompany: false,
    });
    const sharedJobId = stateA.jobs[0].id;

    let releaseAccountARepair!: () => void;
    const accountAGate = new Promise<void>((resolve) => {
      releaseAccountARepair = resolve;
    });
    const rpcUrl = '**/rest/v1/rpc/associate_job_company';
    const accountARepair = page.waitForRequest(rpcUrl);
    await page.route(rpcUrl, async (route) => {
      await accountAGate;
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify([{
          job_id: sharedJobId,
          company_id: '00000000-0000-4000-8000-00000000aaaa',
          company_display_name: 'Account A Company',
          company_normalized_name: 'acme corp',
          company_website_domain: null,
          company_domain_provenance: null,
          company_logo_mode: 'automatic',
          company_review_state: 'none',
          company_revision: 1,
          association_source: 'automatic',
          normalized_company_name_snapshot: 'acme corp',
          needs_review: false,
          domain_hint: null,
          association_revision: 99,
          created_company: true,
        }]),
      });
    }, { times: 1 });

    await page.goto('/');
    await accountARepair;

    // Switch session to Account B in the same SPA session via storage event while Account A's repair is still pending.
    const accountBCompanyId = '00000000-0000-4000-8000-00000000bbbb';
    const expiresAt = Math.floor(Date.now() / 1000) + 86400 * 30;
    const tokenB = [
      'eyJhbGciOiJIUzI1NiJ9',
      Buffer.from(JSON.stringify({ exp: expiresAt, sub: accountBId })).toString('base64url'),
      'test-signature',
    ].join('.');
    const sessionB = {
      access_token: tokenB,
      refresh_token: 'test-refresh-b',
      expires_at: expiresAt,
      expires_in: 86400 * 30,
      token_type: 'bearer',
      user: {
        id: accountBId,
        email: 'account-b@example.invalid',
        user_metadata: { full_name: 'Account B' },
        app_metadata: {},
        aud: 'authenticated',
        created_at: '2026-01-01T00:00:00Z',
      },
    };
    const today = stateA.jobs[0].date_added;
    await page.route('https://netbudget.supabase.co/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/auth/v1/user') {
        await route.fulfill({ json: sessionB.user });
        return;
      }
      if (url.pathname === '/rest/v1/jobs') {
        await route.fulfill({
          json: [{
            id: sharedJobId,
            user_id: accountBId,
            company: 'Acme Corp',
            position: 'Account B Role',
            location: 'Berlin',
            status: 'RESEARCH',
            date_added: today,
            last_updated: today,
            updated_at: `${today}T12:00:00Z`,
            notes: '',
            salary: null,
            link: null,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      if (url.pathname === '/rest/v1/interview_rounds') {
        await route.fulfill({ json: [], headers: rangeHeaders(0) });
        return;
      }
      if (url.pathname === '/rest/v1/companies') {
        await route.fulfill({
          json: [{
            id: accountBCompanyId,
            user_id: accountBId,
            display_name: 'Acme Corp',
            normalized_name: 'acme corp',
            website_domain: null,
            domain_provenance: null,
            logo_mode: 'automatic',
            review_state: 'none',
            revision: 1,
            created_at: `${today}T12:00:00Z`,
            updated_at: `${today}T12:00:00Z`,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      if (url.pathname === '/rest/v1/job_companies') {
        await route.fulfill({
          json: [{
            job_id: sharedJobId,
            user_id: accountBId,
            company_id: accountBCompanyId,
            normalized_company_name_snapshot: 'acme corp',
            association_source: 'automatic',
            needs_review: false,
            domain_hint: null,
            revision: 1,
            created_at: `${today}T12:00:00Z`,
            updated_at: `${today}T12:00:00Z`,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      await route.fallback();
    });

    await page.evaluate(async (nextSession) => {
      const client = (window as unknown as {
        __mockSupabase: {
          auth: {
            setSession: (session: { access_token: string; refresh_token: string }) => Promise<unknown>;
          };
        };
      }).__mockSupabase;
      await client.auth.setSession({
        access_token: nextSession.access_token,
        refresh_token: nextSession.refresh_token,
      });
    }, sessionB);

    const cardB = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Account B Role' }).first();
    await expect(cardB).toHaveAttribute('data-company-id', accountBCompanyId, { timeout: 10000 });

    // Release Account A's delayed repair response (same job_id, higher revision 99) -> must be ignored!
    releaseAccountARepair();
    await page.waitForTimeout(250);
    await expect(cardB).toHaveAttribute('data-company-id', accountBCompanyId);
  });

  test('retrying after an initial jobs load failure triggers initial missing-link repair immediately', async ({ page }) => {
    const state = await setupMockSupabase(page, { seedInitialCompany: false });
    state.failJobs = true;

    await page.goto('/');
    await expect(page.getByText(DE.board.errorLoad)).toBeVisible({ timeout: 10000 });
    expect(state.associateCalls).toHaveLength(0);

    // Recover jobs fetch and click Retry -> board loads and repairs Acme Corp without reload or tab return.
    state.failJobs = false;
    await page.getByRole('button', { name: DE.board.retry }).click();
    const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    await expect(card).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/, { timeout: 10000 });
    await expect(card).toHaveAttribute('data-company-discovery-eligible', 'true');
    expect(state.associateCalls).toHaveLength(1);
  });

  test('clears the failed association retry banner once background repair succeeds on tab return', async ({ page }) => {
    const state = await setupMockSupabase(page);
    state.failAssociateCount = 1;

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    await addJobViaModal(page, 'Contoso AG', 'Cloud Architect');
    const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Cloud Architect' }).first();
    await expect(card).toBeVisible({ timeout: 10000 });
    const banner = page.getByTestId('company-association-retry-banner');
    await expect(banner).toBeVisible({ timeout: 5000 });

    // Return to tab -> background repair links Contoso AG and automatically clears the stale warning banner.
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(card).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/, { timeout: 10000 });
    await expect(banner).toHaveCount(0, { timeout: 5000 });
  });

  test('account switching never sends the previous account repair request under the new session', async ({ page }) => {
    const accountAId = '00000000-0000-4000-8000-0000000000a1';
    const accountBId = '00000000-0000-4000-8000-0000000000b2';
    const stateA = await setupMockSupabase(page, {
      userId: accountAId,
      email: 'account-a@example.invalid',
      seedInitialCompany: false,
    });
    // Fail Account A's initial repair so Account A's persisted snapshot retains an unlinked job.
    stateA.failAssociateCount = 1;
    const accountAJobId = stateA.jobs[0].id;
    const accountBJobId = '00000000-0000-4000-8000-0000000009b2';
    const accountBCompanyId = '00000000-0000-4000-8000-00000000bbbb';

    const repairRequests: Array<{ sub: string | null; jobId: string }> = [];
    await page.route('**/rest/v1/rpc/associate_job_company', async (route) => {
      const authHeader = route.request().headers().authorization ?? '';
      let sub: string | null = null;
      const token = authHeader.replace(/^Bearer\s+/i, '');
      const parts = token.split('.');
      if (parts.length >= 2) {
        try {
          sub = (JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: string }).sub ?? null;
        } catch {
          sub = null;
        }
      }
      const body = (route.request().postDataJSON() ?? {}) as { p_job_id?: string };
      repairRequests.push({ sub, jobId: String(body.p_job_id ?? '') });
      await route.fallback();
    });

    await page.goto('/');
    await expect.poll(() => repairRequests.length).toBe(1);
    expect(repairRequests[0]).toEqual({ sub: accountAId, jobId: accountAJobId });

    const expiresAt = Math.floor(Date.now() / 1000) + 86400 * 30;
    const tokenB = [
      'eyJhbGciOiJIUzI1NiJ9',
      Buffer.from(JSON.stringify({ exp: expiresAt, sub: accountBId })).toString('base64url'),
      'test-signature',
    ].join('.');
    const userB = {
      id: accountBId,
      email: 'account-b@example.invalid',
      user_metadata: { full_name: 'Account B' },
      app_metadata: {},
      aud: 'authenticated',
      created_at: '2026-01-01T00:00:00Z',
    };
    const today = stateA.jobs[0].date_added;

    await page.route('https://netbudget.supabase.co/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/auth/v1/user') {
        await route.fulfill({ json: userB });
        return;
      }
      if (url.pathname === '/rest/v1/jobs') {
        await route.fulfill({
          json: [{
            id: accountBJobId,
            user_id: accountBId,
            company: 'Account B Corp',
            position: 'Staff Engineer B',
            location: 'Remote',
            status: 'RESEARCH',
            date_added: today,
            last_updated: today,
            updated_at: `${today}T12:00:00Z`,
            notes: '',
            salary: null,
            link: null,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      if (url.pathname === '/rest/v1/interview_rounds') {
        await route.fulfill({ json: [], headers: rangeHeaders(0) });
        return;
      }
      if (url.pathname === '/rest/v1/companies') {
        await route.fulfill({
          json: [{
            id: accountBCompanyId,
            user_id: accountBId,
            display_name: 'Account B Corp',
            normalized_name: 'account b corp',
            website_domain: null,
            domain_provenance: null,
            logo_mode: 'automatic',
            review_state: 'none',
            revision: 1,
            created_at: `${today}T12:00:00Z`,
            updated_at: `${today}T12:00:00Z`,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      if (url.pathname === '/rest/v1/job_companies') {
        await route.fulfill({
          json: [{
            job_id: accountBJobId,
            user_id: accountBId,
            company_id: accountBCompanyId,
            normalized_company_name_snapshot: 'account b corp',
            association_source: 'automatic',
            needs_review: false,
            domain_hint: null,
            revision: 1,
            created_at: `${today}T12:00:00Z`,
            updated_at: `${today}T12:00:00Z`,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      await route.fallback();
    });

    await page.evaluate(async (nextSession) => {
      const client = (window as unknown as {
        __mockSupabase: {
          auth: {
            setSession: (session: { access_token: string; refresh_token: string }) => Promise<unknown>;
          };
        };
      }).__mockSupabase;
      await client.auth.setSession({
        access_token: nextSession.access_token,
        refresh_token: nextSession.refresh_token,
      });
    }, { access_token: tokenB, refresh_token: 'test-refresh-b' });

    const cardB = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Staff Engineer B' }).first();
    await expect(cardB).toHaveAttribute('data-company-id', accountBCompanyId, { timeout: 10000 });
    await page.waitForTimeout(250);

    // Account B's session must NEVER send a repair request for Account A's job!
    expect(repairRequests.filter((req) => req.sub === accountBId)).toEqual([]);
  });

  test('clears obsolete employer retry banner when another client changes the employer and background repair succeeds', async ({ page }) => {
    const state = await setupMockSupabase(page);
    state.failAssociateCount = 1;

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    await addJobViaModal(page, 'Contoso AG', 'Solutions Architect');
    const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Solutions Architect' }).first();
    await expect(card).toBeVisible({ timeout: 10000 });
    const banner = page.getByTestId('company-association-retry-banner');
    await expect(banner).toBeVisible({ timeout: 5000 });
    await expect(banner).toContainText('Contoso AG');

    // Another client renames the job's employer to Northwind GmbH before tab return.
    const savedJob = state.jobs.find((j) => j.position === 'Solutions Architect')!;
    savedJob.company = 'Northwind GmbH';

    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(card).toContainText('Northwind GmbH', { timeout: 10000 });
    await expect(card).toHaveAttribute('data-company-id', /^[0-9a-f-]{36}$/, { timeout: 10000 });
    await expect(banner).toHaveCount(0, { timeout: 5000 });
  });

  test('account switching during a pending save does not stall the new account board or associate under the new session', async ({ page }) => {
    const accountAId = '00000000-0000-4000-8000-0000000000a1';
    const accountBId = '00000000-0000-4000-8000-0000000000b2';
    const stateA = await setupMockSupabase(page, {
      userId: accountAId,
      email: 'account-a@example.invalid',
    });
    const today = stateA.jobs[0].date_added;
    const accountBJobId = '00000000-0000-4000-8000-0000000009b2';
    const accountBCompanyId = '00000000-0000-4000-8000-00000000bbbb';

    const associateRequests: Array<{ sub: string | null; jobId: string }> = [];
    await page.route('**/rest/v1/rpc/associate_job_company', async (route) => {
      const token = (route.request().headers().authorization ?? '').replace(/^Bearer\s+/i, '');
      let sub: string | null = null;
      const parts = token.split('.');
      if (parts.length >= 2) {
        try {
          sub = (JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { sub?: string }).sub ?? null;
        } catch {
          sub = null;
        }
      }
      const body = (route.request().postDataJSON() ?? {}) as { p_job_id?: string };
      associateRequests.push({ sub, jobId: String(body.p_job_id ?? '') });
      await route.fallback();
    });

    let releasePendingSave!: () => void;
    const pendingSaveGate = new Promise<void>((resolve) => {
      releasePendingSave = resolve;
    });
    const postJobRequest = page.waitForRequest(
      (req) => req.url().includes('/rest/v1/jobs') && req.method() === 'POST'
    );
    await page.route('**/rest/v1/jobs*', async (route) => {
      if (route.request().method() === 'POST') {
        await pendingSaveGate;
      }
      await route.fallback();
    });

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    // Start creating a job under Account A; POST /rest/v1/jobs stays pending.
    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Pending Save Co');
    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Pending Role A');
    await page.getByRole('button', { name: DE.board.save }).click();
    await postJobRequest;

    // Prepare Account B routes with a gated GET /rest/v1/jobs so we can release Account A's save
    // while Account B's initial load is actively in flight.
    let releaseAccountBJobs!: () => void;
    const accountBJobsGate = new Promise<void>((resolve) => {
      releaseAccountBJobs = resolve;
    });
    const accountBJobsRequested = page.waitForRequest(
      (req) => req.url().includes('/rest/v1/jobs') && req.method() === 'GET' && req.url().includes(accountBId)
    );

    const expiresAt = Math.floor(Date.now() / 1000) + 86400 * 30;
    const tokenB = [
      'eyJhbGciOiJIUzI1NiJ9',
      Buffer.from(JSON.stringify({ exp: expiresAt, sub: accountBId })).toString('base64url'),
      'test-signature',
    ].join('.');
    const userB = {
      id: accountBId,
      email: 'account-b@example.invalid',
      user_metadata: { full_name: 'Account B' },
      app_metadata: {},
      aud: 'authenticated',
      created_at: '2026-01-01T00:00:00Z',
    };

    await page.route('https://netbudget.supabase.co/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/auth/v1/user') {
        await route.fulfill({ json: userB });
        return;
      }
      if (url.pathname === '/rest/v1/jobs' && route.request().method() === 'GET' && url.search.includes(accountBId)) {
        await accountBJobsGate;
        await route.fulfill({
          json: [{
            id: accountBJobId,
            user_id: accountBId,
            company: 'Account B Corp',
            position: 'Loaded Role B',
            location: 'Berlin',
            status: 'RESEARCH',
            date_added: today,
            last_updated: today,
            updated_at: `${today}T12:00:00Z`,
            notes: '',
            salary: null,
            link: null,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      if (url.pathname === '/rest/v1/interview_rounds' && url.search.includes(accountBId)) {
        await route.fulfill({ json: [], headers: rangeHeaders(0) });
        return;
      }
      if (url.pathname === '/rest/v1/companies' && url.search.includes(accountBId)) {
        await route.fulfill({
          json: [{
            id: accountBCompanyId,
            user_id: accountBId,
            display_name: 'Account B Corp',
            normalized_name: 'account b corp',
            website_domain: null,
            domain_provenance: null,
            logo_mode: 'automatic',
            review_state: 'none',
            revision: 1,
            created_at: `${today}T12:00:00Z`,
            updated_at: `${today}T12:00:00Z`,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      if (url.pathname === '/rest/v1/job_companies' && url.search.includes(accountBId)) {
        await route.fulfill({
          json: [{
            job_id: accountBJobId,
            user_id: accountBId,
            company_id: accountBCompanyId,
            normalized_company_name_snapshot: 'account b corp',
            association_source: 'automatic',
            needs_review: false,
            domain_hint: null,
            revision: 1,
            created_at: `${today}T12:00:00Z`,
            updated_at: `${today}T12:00:00Z`,
          }],
          headers: rangeHeaders(1),
        });
        return;
      }
      await route.fallback();
    });

    // Switch to Account B while Account A's POST /rest/v1/jobs is still in flight.
    await page.evaluate(async (nextSession) => {
      const client = (window as unknown as {
        __mockSupabase: {
          auth: {
            setSession: (session: { access_token: string; refresh_token: string }) => Promise<unknown>;
          };
        };
      }).__mockSupabase;
      await client.auth.setSession({
        access_token: nextSession.access_token,
        refresh_token: nextSession.refresh_token,
      });
    }, { access_token: tokenB, refresh_token: 'test-refresh-b' });

    await accountBJobsRequested;

    // Release Account A's pending save while Account B's initial jobs fetch is still pending,
    // then release Account B's jobs fetch.
    releasePendingSave();
    await page.waitForTimeout(100);
    releaseAccountBJobs();

    // Account B's board must finish loading (not stuck) with Account B's job and zero leaked association RPCs.
    const cardB = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Loaded Role B' }).first();
    await expect(cardB).toHaveAttribute('data-company-id', accountBCompanyId, { timeout: 10000 });
    await expect(page.getByText(DE.board.loading)).toHaveCount(0);
    await expect(page.getByText('Pending Role A')).toHaveCount(0);
    await page.waitForTimeout(200);
    expect(associateRequests).toEqual([]);
  });
});

test.describe('Company selection, website corrections, separation and review resolution (#118)', () => {
  test('shared website correction updates linked applications and preserves job history and CSV', async ({ page, isMobile }) => {
    const state = await setupMockSupabase(page);
    const today = state.jobs[0].date_added;
    const acmeCompanyId = state.companies[0].id;

    // Add a second Acme Corp application sharing the same Company.
    const secondJobId = '00000000-0000-4000-8000-000000000102';
    state.jobs.push({
      id: secondJobId,
      user_id: state.userId,
      company: 'Acme Corp',
      position: 'Backend Engineer',
      location: 'Berlin',
      status: 'APPLIED',
      date_added: today,
      last_updated: today,
      updated_at: `${today}T10:05:00Z`,
      notes: '',
      salary: null,
      link: 'https://www.linkedin.com/jobs/view/999',
    });
    state.jobCompanies.push({
      job_id: secondJobId,
      user_id: state.userId,
      company_id: acmeCompanyId,
      normalized_company_name_snapshot: 'acme corp',
      association_source: 'automatic',
      needs_review: false,
      domain_hint: null,
      revision: 1,
      created_at: `${today}T10:05:00Z`,
      updated_at: `${today}T10:05:00Z`,
    });

    await page.goto('/');
    if (isMobile) {
      const accordion = page.locator('[data-column-id="APPLIED"] .column-accordion-button');
      if (await accordion.getAttribute('aria-expanded') === 'false') await accordion.click();
    }
    await expect(page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Backend Engineer' }).first()).toBeVisible({ timeout: 10000 });

    const job1UpdatedBefore = state.jobs[0].updated_at;
    const job2UpdatedBefore = state.jobs[1].updated_at;
    const eventsBefore = state.events.length;
    const exportCsv = async () => {
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: DE.board.exportCSV, exact: true }).click();
      return readFile(await (await download).path(), 'utf8');
    };
    const csvBefore = isMobile ? null : await exportCsv();

    // Open Edit modal for the second Acme application and update only the employer website.
    const card2 = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Backend Engineer' }).first();
    await card2.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();

    await page.getByTestId('company-identity-toggle').click();
    await expect(page.getByTestId('company-identity-toggle')).toContainText('2');
    await page.getByTestId('company-website-input').fill('https://WWW.Acme.de/careers');
    await expect(page.getByTestId('company-scope-notice')).toContainText('2');

    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    // Identity-only save must NOT PATCH public.jobs, change updated_at, or append events.
    expect(state.patchJobsCount).toBe(0);
    expect(state.jobs[0].updated_at).toBe(job1UpdatedBefore);
    expect(state.jobs[1].updated_at).toBe(job2UpdatedBefore);
    expect(state.events).toHaveLength(eventsBefore);
    expect(state.companies[0].website_domain).toBe('acme.de');
    expect(state.companies[0].domain_provenance).toBe('user_confirmed');
    expect(state.companies[0].revision).toBe(2);
    if (csvBefore !== null) {
      expect(csvBefore).toContain('Backend Engineer');
      expect(await exportCsv()).toBe(csvBefore);
    }

    // Reopen the other linked application after reload to verify the shared website.
    await page.reload();
    const card1AfterReload = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    await expect(card1AfterReload).toBeVisible({ timeout: 10000 });
    await card1AfterReload.getByRole('button', { name: DE.board.viewDetails }).click();
    await expect(page.getByTestId('job-modal-view-company-domain')).toHaveText('acme.de');
  });

  test('separates one same-name Mercury application, keeps Google GmbH/Cloud distinct, and never silently renames shared Company', async ({ page }) => {
    const state = await setupMockSupabase(page);
    const today = state.jobs[0].date_added;

    // Seed Google GmbH (google.com) and two shared Mercury applications (mercury.com).
    const googleCompanyId = '00000000-0000-4000-8000-000000000310';
    const mercuryCompanyId = '00000000-0000-4000-8000-000000000311';
    state.companies.push(
      {
        id: googleCompanyId,
        user_id: state.userId,
        display_name: 'Google GmbH',
        normalized_name: 'google gmbh',
        website_domain: 'google.com',
        domain_provenance: 'user_confirmed',
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T10:00:00Z`,
        updated_at: `${today}T10:00:00Z`,
      },
      {
        id: mercuryCompanyId,
        user_id: state.userId,
        display_name: 'Mercury',
        normalized_name: 'mercury',
        website_domain: 'mercury.com',
        domain_provenance: 'user_confirmed',
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T10:00:00Z`,
        updated_at: `${today}T10:00:00Z`,
      }
    );

    const mJob1 = '00000000-0000-4000-8000-000000000111';
    const mJob2 = '00000000-0000-4000-8000-000000000112';
    state.jobs.push(
      {
        id: mJob1,
        user_id: state.userId,
        company: 'Mercury',
        position: 'Fintech Engineer',
        location: 'Remote',
        status: 'RESEARCH',
        date_added: today,
        last_updated: today,
        updated_at: `${today}T10:10:00Z`,
        notes: '',
        salary: null,
        link: null,
      },
      {
        id: mJob2,
        user_id: state.userId,
        company: 'Mercury',
        position: 'UK Logistics Engineer',
        location: 'London',
        status: 'RESEARCH',
        date_added: today,
        last_updated: today,
        updated_at: `${today}T10:11:00Z`,
        notes: '',
        salary: null,
        link: null,
      }
    );
    state.jobCompanies.push(
      {
        job_id: mJob1,
        user_id: state.userId,
        company_id: mercuryCompanyId,
        normalized_company_name_snapshot: 'mercury',
        association_source: 'automatic',
        needs_review: false,
        domain_hint: null,
        revision: 1,
        created_at: `${today}T10:10:00Z`,
        updated_at: `${today}T10:10:00Z`,
      },
      {
        job_id: mJob2,
        user_id: state.userId,
        company_id: mercuryCompanyId,
        normalized_company_name_snapshot: 'mercury',
        association_source: 'automatic',
        needs_review: false,
        domain_hint: null,
        revision: 1,
        created_at: `${today}T10:11:00Z`,
        updated_at: `${today}T10:11:00Z`,
      }
    );

    await page.goto('/');
    const mCard2 = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'UK Logistics Engineer' }).first();
    await expect(mCard2).toHaveAttribute('data-company-id', mercuryCompanyId, { timeout: 10000 });

    // 1. Separate the UK Mercury job and assign mercury.co.uk -> sibling stays on mercury.com!
    await mCard2.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('separate-company-button').click();
    await expect(page.getByTestId('company-scope-notice')).toHaveText(DE.modal.companyIdentity.scopeSeparateCompany);
    await page.getByTestId('company-website-input').fill('mercury.co.uk');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    expect(state.patchJobsCount).toBe(0);
    const separatedAssoc = state.jobCompanies.find((a) => a.job_id === mJob2);
    const siblingAssoc = state.jobCompanies.find((a) => a.job_id === mJob1);
    expect(separatedAssoc?.company_id).not.toBe(mercuryCompanyId);
    expect(siblingAssoc?.company_id).toBe(mercuryCompanyId);
    expect(state.companies.find((c) => c.id === separatedAssoc?.company_id)?.website_domain).toBe('mercury.co.uk');
    expect(state.companies.find((c) => c.id === mercuryCompanyId)?.website_domain).toBe('mercury.com');

    // 2. Create Google Cloud with google.com -> surfaces related Google GmbH notice,
    //    but saving without selecting it keeps Google Cloud distinct (never renames/merges Google GmbH).
    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Google Cloud');
    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Cloud Architect');
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('google.com');
    await expect(page.getByTestId('related-domain-notice')).toContainText('Google GmbH');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    const googleCloudJob = state.jobs.find((j) => j.position === 'Cloud Architect');
    const googleCloudAssoc = state.jobCompanies.find((a) => a.job_id === googleCloudJob?.id);
    expect(googleCloudAssoc?.company_id).not.toBe(googleCompanyId);
    expect(state.companies.find((c) => c.id === googleCompanyId)?.display_name).toBe('Google GmbH');
    expect(state.companies.find((c) => c.id === googleCloudAssoc?.company_id)).toMatchObject({
      display_name: 'Google Cloud',
      website_domain: 'google.com',
    });
  });

  test('reuses retained employer via suggestions (including touch), resolves flagged link, handles revision conflict and cancel', async ({ page }) => {
    const state = await setupMockSupabase(page);
    const today = state.jobs[0].date_added;
    const retainedCompanyId = '00000000-0000-4000-8000-000000000320';
    const flaggedCompanyId = '00000000-0000-4000-8000-000000000321';
    const flaggedJobId = '00000000-0000-4000-8000-000000000121';

    // Seed a retained employer (0 active jobs) and a flagged conflict job.
    state.companies.push(
      {
        id: retainedCompanyId,
        user_id: state.userId,
        display_name: 'Stripe',
        normalized_name: 'stripe',
        website_domain: 'stripe.com',
        domain_provenance: 'user_confirmed',
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T09:00:00Z`,
        updated_at: `${today}T09:00:00Z`,
      },
      {
        id: flaggedCompanyId,
        user_id: state.userId,
        display_name: 'Stripe',
        normalized_name: 'stripe',
        website_domain: null,
        domain_provenance: null,
        logo_mode: 'automatic',
        review_state: 'conflict',
        revision: 1,
        created_at: `${today}T10:00:00Z`,
        updated_at: `${today}T10:00:00Z`,
      }
    );
    state.jobs.push({
      id: flaggedJobId,
      user_id: state.userId,
      company: 'Stripe',
      position: 'Payments Engineer',
      location: 'Remote',
      status: 'RESEARCH',
      date_added: today,
      last_updated: today,
      updated_at: `${today}T10:00:00Z`,
      notes: '',
      salary: null,
      link: null,
    });
    state.jobCompanies.push({
      job_id: flaggedJobId,
      user_id: state.userId,
      company_id: flaggedCompanyId,
      normalized_company_name_snapshot: 'stripe',
      association_source: 'automatic',
      needs_review: true,
      domain_hint: null,
      revision: 1,
      created_at: `${today}T10:00:00Z`,
      updated_at: `${today}T10:00:00Z`,
    });

    await page.goto('/');
    await expect(page.getByText('Payments Engineer').first()).toBeVisible({ timeout: 10000 });

    const externalRequests: string[] = [];
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1' && url.hostname !== 'netbudget.supabase.co') {
        externalRequests.push(req.url());
      }
    });

    // 1. Create a new job selecting the retained employer from local suggestions.
    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    const companyInput = page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true });
    await companyInput.fill('Str');
    const retainedOption = page.getByTestId(`company-suggestion-${retainedCompanyId}`);
    await expect(retainedOption).toBeVisible();
    await expect(retainedOption).toContainText('stripe.com');
    await expect(retainedOption).toContainText(DE.modal.companyIdentity.retainedBadge);
    await retainedOption.click();

    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('API Engineer');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    expect(externalRequests).toEqual([]);
    const newJob = state.jobs.find((j) => j.position === 'API Engineer');
    expect(state.jobCompanies.find((a) => a.job_id === newJob?.id)?.company_id).toBe(retainedCompanyId);

    // 2. Open the flagged job, resolve review explicitly to the retained Stripe Company.
    const flaggedCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Payments Engineer' }).first();
    await flaggedCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await expect(page.getByTestId('company-needs-review-badge')).toBeVisible();
    await page.getByTestId('company-identity-toggle').click();
    await expect(page.getByTestId('company-review-banner')).toBeVisible();
    await page.getByTestId(`review-candidate-${retainedCompanyId}`).click();
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    expect(state.jobCompanies.find((a) => a.job_id === flaggedJobId)).toMatchObject({
      company_id: retainedCompanyId,
      needs_review: false,
      association_source: 'explicit',
    });

    // 3. Simulate a stale revision conflict on shared website edit -> inline error, refetch, retry succeeds.
    await flaggedCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('stripe.dev');

    // Concurrent edit bumps server revision before user clicks Save.
    const stripeRecord = state.companies.find((c) => c.id === retainedCompanyId)!;
    stripeRecord.revision += 1;

    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByTestId('company-identity-save-error')).toHaveText(DE.modal.companyIdentity.conflictError);
    await expect(page.getByRole('dialog')).toBeVisible();

    // Retry Save now uses the refreshed revision and succeeds cleanly without patching public.jobs.
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });
    expect(stripeRecord.website_domain).toBe('stripe.dev');
    expect(state.patchJobsCount).toBe(0);

    // 4. Stage another website edit and Cancel/Discard -> saved Company remains unchanged.
    await flaggedCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('discarded.example.com');
    await page.getByRole('button', { name: DE.board.cancel }).click();
    await page.getByRole('dialog', { name: DE.modal.discardTitle }).getByRole('button', { name: DE.modal.discard }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(stripeRecord.website_domain).toBe('stripe.dev');
  });

  test('adding a free-text job with collapsed website never clears the matched employer website, and free-text domain disambiguates homonyms', async ({ page }) => {
    const state = await setupMockSupabase(page);
    const today = state.jobs[0].date_added;
    // Give existing Acme Corp a confirmed website and seed two Mercury Companies.
    state.companies[0].website_domain = 'acme.com';
    state.companies[0].domain_provenance = 'user_confirmed';

    const mercuryUsId = '00000000-0000-4000-8000-000000000331';
    const mercuryUkId = '00000000-0000-4000-8000-000000000332';
    state.companies.push(
      {
        id: mercuryUsId,
        user_id: state.userId,
        display_name: 'Mercury',
        normalized_name: 'mercury',
        website_domain: 'mercury.com',
        domain_provenance: 'user_confirmed',
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T09:00:00Z`,
        updated_at: `${today}T09:00:00Z`,
      },
      {
        id: mercuryUkId,
        user_id: state.userId,
        display_name: 'Mercury',
        normalized_name: 'mercury',
        website_domain: 'mercury.co.uk',
        domain_provenance: 'user_confirmed',
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T09:01:00Z`,
        updated_at: `${today}T09:01:00Z`,
      }
    );

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    // 1. Free-text add "Acme Corp" with website section untouched -> must NOT clear acme.com!
    await addJobViaModal(page, 'Acme Corp', 'Site Reliability Engineer');
    const acmeJob2 = state.jobs.find((j) => j.position === 'Site Reliability Engineer');
    await expect.poll(() => state.jobCompanies.find((a) => a.job_id === acmeJob2?.id)?.company_id).toBe(state.companies[0].id);
    expect(state.companies[0].website_domain).toBe('acme.com');
    expect(state.updateWebsiteCalls).toHaveLength(0);

    // 2. Free-text add "Mercury" + "mercury.co.uk" -> passes domain hint and matches mercuryUkId cleanly without creating a 3rd conflict Company.
    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Mercury');
    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('UK Platform Engineer');
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('mercury.co.uk');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    const mercuryNewJob = state.jobs.find((j) => j.position === 'UK Platform Engineer');
    const mercuryNewAssoc = state.jobCompanies.find((a) => a.job_id === mercuryNewJob?.id);
    expect(mercuryNewAssoc?.company_id).toBe(mercuryUkId);
    expect(mercuryNewAssoc?.needs_review).toBe(false);
    expect(state.companies.filter((c) => c.normalized_name === 'mercury')).toHaveLength(2);
  });

  test('renaming an explicitly linked application refuses to overwrite the previous employer website, and second separation isolates siblings', async ({ page }) => {
    const state = await setupMockSupabase(page);
    const today = state.jobs[0].date_added;
    // Initial Acme job has an explicit link with acme.com.
    state.companies[0].website_domain = 'acme.com';
    state.companies[0].domain_provenance = 'user_confirmed';
    state.jobCompanies[0].association_source = 'explicit';

    // Seed a previously separated Company shared by two siblings (Job S1 has association_source='separated').
    const sharedSepCompanyId = '00000000-0000-4000-8000-000000000340';
    state.companies.push({
      id: sharedSepCompanyId,
      user_id: state.userId,
      display_name: 'Orbit',
      normalized_name: 'orbit',
      website_domain: 'orbit-us.com',
      domain_provenance: 'user_confirmed',
      logo_mode: 'automatic',
      review_state: 'none',
      revision: 1,
      created_at: `${today}T09:00:00Z`,
      updated_at: `${today}T09:00:00Z`,
    });
    const sepJob1 = '00000000-0000-4000-8000-000000000141';
    const sepJob2 = '00000000-0000-4000-8000-000000000142';
    state.jobs.push(
      {
        id: sepJob1,
        user_id: state.userId,
        company: 'Orbit',
        position: 'Orbit EU Role',
        location: 'Berlin',
        status: 'RESEARCH',
        date_added: today,
        last_updated: today,
        updated_at: `${today}T10:00:00Z`,
        notes: '',
        salary: null,
        link: null,
      },
      {
        id: sepJob2,
        user_id: state.userId,
        company: 'Orbit',
        position: 'Orbit US Role',
        location: 'Austin',
        status: 'RESEARCH',
        date_added: today,
        last_updated: today,
        updated_at: `${today}T10:01:00Z`,
        notes: '',
        salary: null,
        link: null,
      }
    );
    state.jobCompanies.push(
      {
        job_id: sepJob1,
        user_id: state.userId,
        company_id: sharedSepCompanyId,
        normalized_company_name_snapshot: 'orbit',
        association_source: 'separated',
        needs_review: false,
        domain_hint: null,
        revision: 2,
        created_at: `${today}T10:00:00Z`,
        updated_at: `${today}T10:00:00Z`,
      },
      {
        job_id: sepJob2,
        user_id: state.userId,
        company_id: sharedSepCompanyId,
        normalized_company_name_snapshot: 'orbit',
        association_source: 'automatic',
        needs_review: false,
        domain_hint: null,
        revision: 1,
        created_at: `${today}T10:01:00Z`,
        updated_at: `${today}T10:01:00Z`,
      }
    );

    await page.goto('/');
    await expect(page.getByText('Orbit EU Role').first()).toBeVisible({ timeout: 10000 });

    // 1. Rename explicitly-linked Acme job to Beta and enter beta.com -> Acme's acme.com must NOT be overwritten!
    const acmeCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    await acmeCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Beta');
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('beta.com');
    await page.getByRole('button', { name: DE.board.save }).click();

    await expect(page.getByTestId('company-identity-save-error')).toHaveText(
      DE.modal.companyIdentity.reviewRequiredBeforeWebsite
    );
    expect(state.companies[0].website_domain).toBe('acme.com');
    expect(state.updateWebsiteCalls).toHaveLength(0);

    // Now click Separate inside the open modal and save -> creates Beta with beta.com without touching Acme!
    await page.getByTestId('separate-company-button').click();
    await page.getByTestId('company-website-input').fill('beta.com');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });
    expect(state.companies[0].website_domain).toBe('acme.com');
    const betaAssoc = state.jobCompanies.find((a) => a.job_id === state.jobs[0].id);
    expect(betaAssoc?.company_id).not.toBe(state.companies[0].id);
    expect(state.companies.find((c) => c.id === betaAssoc?.company_id)?.website_domain).toBe('beta.com');

    // 2. Separate Orbit EU Role a second time and assign orbit-eu.de -> Orbit US Role keeps orbit-us.com!
    const orbitEuCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Orbit EU Role' }).first();
    await orbitEuCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('separate-company-button').click();
    await page.getByTestId('company-website-input').fill('orbit-eu.de');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    const orbitEuAssoc = state.jobCompanies.find((a) => a.job_id === sepJob1);
    const orbitUsAssoc = state.jobCompanies.find((a) => a.job_id === sepJob2);
    expect(orbitEuAssoc?.company_id).not.toBe(sharedSepCompanyId);
    expect(orbitUsAssoc?.company_id).toBe(sharedSepCompanyId);
    expect(state.companies.find((c) => c.id === sharedSepCompanyId)?.website_domain).toBe('orbit-us.com');
    expect(state.companies.find((c) => c.id === orbitEuAssoc?.company_id)?.website_domain).toBe('orbit-eu.de');
  });

  test('tab-return refresh and select-plus-website save preserve captured revision guard against concurrent edits', async ({ page }) => {
    const state = await setupMockSupabase(page);
    const today = state.jobs[0].date_added;
    state.companies[0].website_domain = 'acme.com';
    state.companies[0].domain_provenance = 'user_confirmed';

    const otherCompanyId = '00000000-0000-4000-8000-000000000350';
    state.companies.push({
      id: otherCompanyId,
      user_id: state.userId,
      display_name: 'Linear',
      normalized_name: 'linear',
      website_domain: 'linear.app',
      domain_provenance: 'user_confirmed',
      logo_mode: 'automatic',
      review_state: 'none',
      revision: 1,
      created_at: `${today}T09:00:00Z`,
      updated_at: `${today}T09:00:00Z`,
    });

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    // 1. Stage a website edit on Acme (rev 1), then simulate concurrent edit + tab-return visibility refresh (rev 2).
    const acmeCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    await acmeCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('acme-draft.de');

    // Concurrent edit bumps server revision to 2 and tab-return fetches the refreshed company.
    state.companies[0].website_domain = 'acme-concurrent.com';
    state.companies[0].revision = 2;
    const prevGets = state.companyGetCounts.companies;
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => state.companyGetCounts.companies).toBeGreaterThan(prevGets);

    // Saving must STILL send captured expectedRevision = 1 and fail with conflict instead of overwriting acme-concurrent.com!
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByTestId('company-identity-save-error')).toHaveText(DE.modal.companyIdentity.conflictError);
    expect(state.companies[0].website_domain).toBe('acme-concurrent.com');
    expect(state.updateWebsiteCalls[state.updateWebsiteCalls.length - 1]).toMatchObject({
      p_company_id: state.companies[0].id,
      p_expected_revision: 1,
    });

    // Discard modal cleanly.
    await page.getByRole('button', { name: DE.board.cancel }).click();
    await page.getByRole('dialog', { name: DE.modal.discardTitle }).getByRole('button', { name: DE.modal.discard }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // 2. Select saved Company Linear (seen at rev 1) + edit its website while server concurrently bumps Linear to rev 2.
    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Lin');
    await page.getByTestId(`company-suggestion-${otherCompanyId}`).click();
    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Design Engineer');
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('linear.dev');

    // Concurrent edit on server before Save!
    const linearRecord = state.companies.find((c) => c.id === otherCompanyId)!;
    linearRecord.website_domain = 'linear-concurrent.app';
    linearRecord.revision = 2;

    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByTestId('company-identity-save-error')).toHaveText(DE.modal.companyIdentity.conflictError);
    expect(linearRecord.website_domain).toBe('linear-concurrent.app');
    expect(state.updateWebsiteCalls).toHaveLength(1);
    expect(state.associateCalls[state.associateCalls.length - 1]).toMatchObject({
      p_selected_company_id: otherCompanyId,
      p_expected_company_revision: 1,
    });
  });

  test('concurrent relink after refresh rejects website edit, failed website retry reuses separated Company, and confirming conflict guards revision', async ({ page }) => {
    const state = await setupMockSupabase(page);
    const today = state.jobs[0].date_added;
    const acmeAId = state.companies[0].id;
    state.companies[0].website_domain = 'acme-a.com';
    state.companies[0].domain_provenance = 'user_confirmed';

    const acmeBId = '00000000-0000-4000-8000-000000000360';
    const flaggedId = '00000000-0000-4000-8000-000000000361';
    const flaggedJobId = '00000000-0000-4000-8000-000000000161';
    state.companies.push(
      {
        id: acmeBId,
        user_id: state.userId,
        display_name: 'Acme B',
        normalized_name: 'acme b',
        website_domain: 'acme-b.com',
        domain_provenance: 'user_confirmed',
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T09:00:00Z`,
        updated_at: `${today}T09:00:00Z`,
      },
      {
        id: flaggedId,
        user_id: state.userId,
        display_name: 'Flagged Co',
        normalized_name: 'flagged co',
        website_domain: null,
        domain_provenance: null,
        logo_mode: 'automatic',
        review_state: 'conflict',
        revision: 1,
        created_at: `${today}T09:01:00Z`,
        updated_at: `${today}T09:01:00Z`,
      }
    );
    state.jobs.push({
      id: flaggedJobId,
      user_id: state.userId,
      company: 'Flagged Co',
      position: 'Flagged Engineer',
      location: 'Remote',
      status: 'RESEARCH',
      date_added: today,
      last_updated: today,
      updated_at: `${today}T10:00:00Z`,
      notes: '',
      salary: null,
      link: null,
    });
    state.jobCompanies.push({
      job_id: flaggedJobId,
      user_id: state.userId,
      company_id: flaggedId,
      normalized_company_name_snapshot: 'flagged co',
      association_source: 'automatic',
      needs_review: true,
      domain_hint: null,
      revision: 1,
      created_at: `${today}T10:00:00Z`,
      updated_at: `${today}T10:00:00Z`,
    });

    await page.goto('/');
    await expect(page.getByText('Flagged Engineer').first()).toBeVisible({ timeout: 10000 });

    // 1. Stage website edit for Acme A, then simulate another tab relinking the job to Acme B + tab-return refresh.
    const acmeCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    await acmeCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('acme-a-updated.com');

    // Another tab relinks the job from Acme A -> Acme B (bumping association revision 1 -> 2).
    state.jobCompanies[0].company_id = acmeBId;
    state.jobCompanies[0].association_source = 'explicit';
    state.jobCompanies[0].revision = 2;
    const prevGets = state.companyGetCounts.companies;
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => state.companyGetCounts.companies).toBeGreaterThan(prevGets);

    // Clicking Save MUST reject with conflict and MUST NOT overwrite Acme B's website (or Acme A's)!
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByTestId('company-identity-save-error')).toHaveText(DE.modal.companyIdentity.conflictError);
    expect(state.companies.find((c) => c.id === acmeAId)?.website_domain).toBe('acme-a.com');
    expect(state.companies.find((c) => c.id === acmeBId)?.website_domain).toBe('acme-b.com');
    expect(state.updateWebsiteCalls).toHaveLength(0);

    // 2. Separate this job + set website, fail the website save once, then retry -> must NOT create a 2nd separated Company!
    const companiesCountBeforeSeparate = state.companies.length;
    await page.getByTestId('separate-company-button').click();
    await page.getByTestId('company-website-input').fill('separated-once.com');
    state.failUpdateWebsiteCount = 1;

    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByTestId('company-identity-save-error')).toHaveText(
      DE.modal.companyIdentity.saveIdentityOnlyError
    );
    expect(state.companies).toHaveLength(companiesCountBeforeSeparate + 1);
    const firstSeparatedCompanyId = state.jobCompanies[0].company_id;
    expect(firstSeparatedCompanyId).not.toBe(acmeBId);

    // Retry Save -> resumes website update on firstSeparatedCompanyId without creating another Company!
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });
    expect(state.companies).toHaveLength(companiesCountBeforeSeparate + 1);
    expect(state.jobCompanies[0].company_id).toBe(firstSeparatedCompanyId);
    expect(state.companies.find((c) => c.id === firstSeparatedCompanyId)?.website_domain).toBe('separated-once.com');

    // 3. Confirm a flagged conflict Company + stage website while another tab clears conflict & updates website first.
    const flaggedCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Flagged Engineer' }).first();
    await flaggedCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('review-confirm-current-button').click();
    await page.getByTestId('company-website-input').fill('stale-confirm.com');

    // Another tab clears conflict and updates Flagged Co to concurrent-win.com (revision 1 -> 2).
    const flaggedRecord = state.companies.find((c) => c.id === flaggedId)!;
    flaggedRecord.review_state = 'none';
    flaggedRecord.website_domain = 'concurrent-win.com';
    flaggedRecord.domain_provenance = 'user_confirmed';
    flaggedRecord.revision = 2;

    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByTestId('company-identity-save-error')).toHaveText(DE.modal.companyIdentity.conflictError);
    expect(flaggedRecord.website_domain).toBe('concurrent-win.com');
  });

  test('guards un-refreshed relinks at RPC boundary, clears stale domain hints, counts stale confirm accurately, and keeps revision guard across separate toggle', async ({ page }) => {
    const state = await setupMockSupabase(page);
    const today = state.jobs[0].date_added;
    const acmeId = state.companies[0].id;
    state.companies[0].website_domain = 'acme.com';
    state.companies[0].domain_provenance = 'user_confirmed';

    const otherCompanyId = '00000000-0000-4000-8000-000000000370';
    const staleCompanyId = '00000000-0000-4000-8000-000000000371';
    const staleJobId = '00000000-0000-4000-8000-000000000171';
    state.companies.push(
      {
        id: otherCompanyId,
        user_id: state.userId,
        display_name: 'Other Co',
        normalized_name: 'other co',
        website_domain: 'other.com',
        domain_provenance: 'user_confirmed',
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T09:00:00Z`,
        updated_at: `${today}T09:00:00Z`,
      },
      {
        id: staleCompanyId,
        user_id: state.userId,
        display_name: 'Old Name GmbH',
        normalized_name: 'old name gmbh',
        website_domain: 'oldname.de',
        domain_provenance: 'user_confirmed',
        logo_mode: 'automatic',
        review_state: 'none',
        revision: 1,
        created_at: `${today}T09:01:00Z`,
        updated_at: `${today}T09:01:00Z`,
      }
    );
    state.jobs.push({
      id: staleJobId,
      user_id: state.userId,
      company: 'Renamed Brand',
      position: 'Stale Link Engineer',
      location: 'Berlin',
      status: 'RESEARCH',
      date_added: today,
      last_updated: today,
      updated_at: `${today}T10:00:00Z`,
      notes: '',
      salary: null,
      link: null,
    });
    state.jobCompanies.push({
      job_id: staleJobId,
      user_id: state.userId,
      company_id: staleCompanyId,
      normalized_company_name_snapshot: 'old name gmbh',
      association_source: 'explicit',
      needs_review: true,
      domain_hint: null,
      revision: 2,
      created_at: `${today}T10:00:00Z`,
      updated_at: `${today}T10:00:00Z`,
    });

    await page.goto('/');
    await expect(page.getByText('Stale Link Engineer').first()).toBeVisible({ timeout: 10000 });

    // 1. Stale needs_review link (isStale: true) -> clicking Confirm must show single-application
    //    affected count (NOT double-counted 2) and reviewResolvedNotice!
    const staleCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Stale Link Engineer' }).first();
    await staleCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('review-confirm-current-button').click();
    await expect(page.getByTestId('company-identity-summary')).toContainText(DE.modal.companyIdentity.affectedSingle);
    await expect(page.getByTestId('company-scope-notice')).toHaveText(
      DE.modal.companyIdentity.reviewResolvedNotice.replace('{company}', 'Old Name GmbH')
    );
    await page.getByRole('button', { name: DE.board.cancel }).click();
    await page.getByRole('dialog', { name: DE.modal.discardTitle }).getByRole('button', { name: DE.modal.discard }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // 2. Un-refreshed concurrent relink: another tab relinks Acme job to Other Co WITHOUT any
    //    visibilitychange refresh in this tab. Saving an identity-only website edit must fail at
    //    update_company_website with association_revision_conflict and leave Acme untouched!
    const acmeCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Frontend Engineer' }).first();
    await acmeCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('acme-stale-tab.com');

    // Server relinks jobCompanies[0] away from acmeId -> otherCompanyId while acmeId.revision stays 1.
    state.jobCompanies[0].company_id = otherCompanyId;
    state.jobCompanies[0].revision = 2;

    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByTestId('company-identity-save-error')).toHaveText(DE.modal.companyIdentity.conflictError);
    expect(state.companies.find((c) => c.id === acmeId)?.website_domain).toBe('acme.com');
    expect(state.companies.find((c) => c.id === otherCompanyId)?.website_domain).toBe('other.com');
    await page.getByRole('button', { name: DE.board.cancel }).click();
    await page.getByRole('dialog', { name: DE.modal.discardTitle }).getByRole('button', { name: DE.modal.discard }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // 3. Toggling Separate ON and back OFF preserves the captured revision guard against a
    //    concurrent edit + tab-return refresh.
    await acmeCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('other-draft.com');

    // Concurrent edit bumps Other Co revision 1 -> 2 and tab-return refreshes the modal.
    const otherRecord = state.companies.find((c) => c.id === otherCompanyId)!;
    otherRecord.website_domain = 'other-concurrent.com';
    otherRecord.revision = 2;
    const prevGets = state.companyGetCounts.companies;
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => state.companyGetCounts.companies).toBeGreaterThan(prevGets);

    // Toggle Separate ON then immediately back OFF -> captured rev 1 must still trigger conflict!
    await page.getByTestId('separate-company-button').click();
    await page.getByTestId('separate-company-button').click();
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByTestId('company-identity-save-error')).toHaveText(DE.modal.companyIdentity.conflictError);
    expect(otherRecord.website_domain).toBe('other-concurrent.com');
    await page.getByRole('button', { name: DE.board.cancel }).click();
    await page.getByRole('dialog', { name: DE.modal.discardTitle }).getByRole('button', { name: DE.modal.discard }).click();
    await expect(page.getByRole('dialog')).toBeHidden();

    // 4. Create job with website -> clear website -> create second same-name job with a new
    //    website: stale domain_hint is cleared so both jobs reuse one Company cleanly!
    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Pulse');
    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Pulse Role 1');
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('pulse.com');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    const pulseCard = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Pulse Role 1' }).first();
    await pulseCard.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Pulse');
    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Pulse Role 2');
    await page.getByTestId('company-identity-toggle').click();
    await page.getByTestId('company-website-input').fill('pulse.io');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden({ timeout: 10000 });

    const pulseCompanies = state.companies.filter((c) => c.normalized_name === 'pulse');
    expect(pulseCompanies).toHaveLength(1);
    expect(pulseCompanies[0].website_domain).toBe('pulse.io');
  });
});
