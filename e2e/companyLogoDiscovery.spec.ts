import { test, expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { setupMockSupabase } from './mockSupabase';
import { formatLocalDate } from '../src/lib/date';
import { TRANSLATIONS } from '../src/constants';

const TODAY = formatLocalDate();
const OWNER_A = '00000000-0000-4000-8000-000000000077';

async function makeWebpLogo(r: number, g: number, b: number): Promise<Buffer> {
  return sharp({
    create: { width: 64, height: 64, channels: 4, background: { r, g, b, alpha: 1 } },
  })
    .webp({ quality: 90 })
    .toBuffer();
}

async function installOfflineLayoutStyles(page: Page) {
  await page.addInitScript(() => {
    const inject = () => {
      if (document.getElementById('test-offline-layout')) return;
      const style = document.createElement('style');
      style.id = 'test-offline-layout';
      style.textContent = `
        aside { display: none !important; }
        svg { width: 16px; height: 16px; }
        .hidden { display: none !important; }
        @media (min-width: 640px) {
          .sm\\:block { display: block !important; }
          .sm\\:flex { display: flex !important; }
          .sm\\:inline-flex { display: inline-flex !important; }
          .sm\\:hidden { display: none !important; }
        }
        [data-testid="company-logo"] { width: 36px; height: 36px; position: relative; overflow: hidden; display: flex; align-items: center; justify-content: center; }
        [data-testid="company-logo"] img { max-width: 100%; max-height: 100%; object-fit: contain; }
      `;
      document.head.appendChild(style);
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', inject, { once: true });
    } else {
      inject();
    }
  });
}

test.describe('Company logo discovery, explicit search & disambiguation UI (#120)', () => {
  test('A3, A4, A5: ambiguous homonym keeps monogram with zero retries on scroll, shows candidates in DE/EN + light/dark, Cancel changes nothing, Save confirms domain and updates all linked cards', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Desktop disambiguation flow runs once in Chromium');
    const logoBytes = await makeWebpLogo(30, 64, 175);
    await installOfflineLayoutStyles(page);
    const state = await setupMockSupabase(page, { userId: OWNER_A, seedInitialCompany: false });

    const job1Id = '00000000-0000-4000-8000-000000009001';
    const job2Id = '00000000-0000-4000-8000-000000009002';
    const jobMissingId = '00000000-0000-4000-8000-000000009003';
    const companyMercuryId = '00000000-0000-4000-8000-000000009101';
    const companyMissingId = '00000000-0000-4000-8000-000000009102';
    const confirmedLogoPath = `${OWNER_A}/${companyMercuryId}/v1.webp`;

    state.jobs = [
      { id: job1Id, user_id: OWNER_A, company: 'Mercury', position: 'Backend Engineer', location: 'Berlin', status: 'RESEARCH', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: 'https://www.linkedin.com/jobs/view/111' },
      { id: job2Id, user_id: OWNER_A, company: 'Mercury', position: 'Product Manager', location: 'Remote', status: 'APPLIED', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
      { id: jobMissingId, user_id: OWNER_A, company: 'Kleine Werkstatt GmbH', position: 'Developer', location: 'Hamburg', status: 'RESEARCH', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
    ];
    state.companies = [
      { id: companyMercuryId, user_id: OWNER_A, display_name: 'Mercury', normalized_name: 'mercury', website_domain: null, domain_provenance: null, logo_mode: 'automatic', logo_provider: null, logo_object_path: null, logo_verified_at: null, review_state: 'none', revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { id: companyMissingId, user_id: OWNER_A, display_name: 'Kleine Werkstatt GmbH', normalized_name: 'kleine werkstatt gmbh', website_domain: null, domain_provenance: null, logo_mode: 'automatic', logo_provider: null, logo_object_path: null, logo_verified_at: null, review_state: 'none', revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
    ];
    state.jobCompanies = [
      { job_id: job1Id, user_id: OWNER_A, company_id: companyMercuryId, normalized_company_name_snapshot: 'mercury', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { job_id: job2Id, user_id: OWNER_A, company_id: companyMercuryId, normalized_company_name_snapshot: 'mercury', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { job_id: jobMissingId, user_id: OWNER_A, company_id: companyMissingId, normalized_company_name_snapshot: 'kleine werkstatt gmbh', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
    ];
    state.logoStorageObjects[confirmedLogoPath] = { body: logoBytes, contentType: 'image/webp' };

    const resolveRequests: Array<{ companyId: string; expectedRevision: number }> = [];
    await page.route('**/api/company-logos/resolve', async (route) => {
      const body = route.request().postDataJSON();
      resolveRequests.push(body);

      if (body.companyId === companyMercuryId) {
        const company = state.companies.find((c) => c.id === companyMercuryId)!;
        if (!company.website_domain) {
          company.review_state = 'ambiguous';
          company.revision = 2;
          state.companyLogoStates = [
            ...state.companyLogoStates.filter((s) => s.company_id !== companyMercuryId),
            {
              company_id: companyMercuryId,
              outcome: 'ambiguous',
              candidates: [
                { name: 'Mercury', domain: 'mercury.com' },
                { name: 'Mercury', domain: 'mercury.co.uk' },
              ],
            },
          ];
          await route.fulfill({
            status: 200,
            headers: { 'Cache-Control': 'no-store' },
            json: {
              outcome: 'ambiguous',
              revision: 2,
              candidates: [
                { name: 'Mercury', domain: 'mercury.com' },
                { name: 'Mercury', domain: 'mercury.co.uk' },
              ],
            },
          });
          return;
        }

        // Confirmed domain -> resolve privately cached logo
        const verifiedAt = new Date().toISOString();
        company.revision += 1;
        company.logo_provider = 'logo_dev';
        company.logo_object_path = confirmedLogoPath;
        company.logo_verified_at = verifiedAt;
        await route.fulfill({
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
          json: {
            outcome: 'ready',
            revision: company.revision,
            logoObjectPath: confirmedLogoPath,
            logoProvider: 'logo_dev',
            logoVerifiedAt: verifiedAt,
          },
        });
        return;
      }

      if (body.companyId === companyMissingId) {
        state.companyLogoStates = [
          ...state.companyLogoStates.filter((s) => s.company_id !== companyMissingId),
          { company_id: companyMissingId, outcome: 'missing', candidates: [] },
        ];
        await route.fulfill({
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
          json: {
            outcome: 'missing',
            revision: 1,
            retryAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
          },
        });
      }
    });

    await page.goto('/');

    // Wait for both initial resolutions to finish
    await expect.poll(() => resolveRequests.filter((r) => r.companyId === companyMercuryId).length).toBe(1);
    await expect.poll(() => resolveRequests.filter((r) => r.companyId === companyMissingId).length).toBe(1);

    // Ambiguous Mercury cards keep their monogram and scrolling causes ZERO automatic retries
    const mercuryLogos = page.locator(`[data-company-id="${companyMercuryId}"] [data-testid="company-logo"]`);
    await expect(mercuryLogos).toHaveCount(2);
    await expect(mercuryLogos.first()).toHaveAttribute('data-company-logo-state', 'monogram');
    await page.mouse.wheel(0, 400);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(300);
    expect(resolveRequests.filter((r) => r.companyId === companyMercuryId)).toHaveLength(1);

    // Open Missing company in editor (German default) -> distinguishes missing from ambiguous!
    const missingCard = page.locator(`[data-company-id="${companyMissingId}"]`).first();
    await missingCard.getByRole('button', { name: TRANSLATIONS.de.board.viewDetails }).click();
    await page.getByRole('button', { name: TRANSLATIONS.de.board.edit, exact: true }).click();
    await expect(page.getByTestId('company-missing-badge')).toBeVisible();
    await page.getByTestId('company-identity-toggle').click();
    await expect(page.getByTestId('company-missing-banner')).toBeVisible();
    await expect(page.getByTestId('company-missing-banner')).toContainText(
      TRANSLATIONS.de.modal.companyIdentity.missingBannerTitle
    );
    await expect(page.getByTestId('company-ambiguous-banner')).toHaveCount(0);
    await page.getByRole('button', { name: TRANSLATIONS.de.board.cancel }).click();

    // Open Ambiguous Mercury in editor (German + dark mode check)
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    const mercuryCard = page.locator(`[data-company-id="${companyMercuryId}"]`).first();
    await mercuryCard.getByRole('button', { name: TRANSLATIONS.de.board.viewDetails }).click();
    await page.getByRole('button', { name: TRANSLATIONS.de.board.edit, exact: true }).click();
    await expect(page.getByTestId('company-ambiguous-badge')).toBeVisible();
    await page.getByTestId('company-identity-toggle').click();
    await expect(page.getByTestId('company-ambiguous-banner')).toBeVisible();
    await expect(page.getByTestId('company-ambiguous-banner')).toContainText(
      TRANSLATIONS.de.modal.companyIdentity.ambiguousBannerTitle
    );

    // Candidate list displays ONLY name & domain with ZERO <img> tags
    const candidatesBox = page.getByTestId('company-logo-candidates');
    await expect(candidatesBox).toBeVisible();
    await expect(candidatesBox.locator('img')).toHaveCount(0);
    await expect(page.getByTestId('company-logo-candidate-mercury.com')).toContainText('mercury.com');
    await expect(page.getByTestId('company-logo-candidate-mercury.co.uk')).toContainText('mercury.co.uk');

    // An explicit retry is a single search and a temporary failure keeps the saved choices visible.
    const searchRequests: unknown[] = [];
    let retryOutcome = 'deferred';
    await page.route('**/api/company-logos/search', async (route) => {
      searchRequests.push(route.request().postDataJSON());
      await route.fulfill({ json: { outcome: retryOutcome, candidates: [] } });
    });
    await page.getByTestId('company-logo-search-button').click();
    await expect(page.getByTestId('company-search-status')).toContainText(
      TRANSLATIONS.de.modal.companyIdentity.searchDeferredNotice
    );
    expect(searchRequests).toEqual([{ query: 'Mercury' }]);
    expect(resolveRequests.filter((r) => r.companyId === companyMercuryId)).toHaveLength(1);
    await expect(candidatesBox.getByRole('button')).toHaveCount(2);
    await expect(mercuryLogos.first()).toHaveAttribute('data-company-logo-state', 'monogram');

    // Stage candidate selection, then Cancel -> discard guard activates, Cancel changes nothing!
    await page.getByTestId('company-logo-candidate-mercury.co.uk').click();
    await expect(page.getByTestId('company-website-input')).toHaveValue('mercury.co.uk');
    await expect(page.getByTestId('company-candidate-selected-hint')).toBeVisible();
    await page.getByRole('button', { name: TRANSLATIONS.de.board.cancel }).click();
    await page.getByRole('button', { name: TRANSLATIONS.de.modal.discard }).click();

    // Completed missing or disabled searches hide the cached choices for this editor session.
    await mercuryCard.getByRole('button', { name: TRANSLATIONS.de.board.viewDetails }).click();
    await page.getByRole('button', { name: TRANSLATIONS.de.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    for (const outcome of ['missing', 'disabled']) {
      retryOutcome = outcome;
      await page.getByTestId('company-logo-search-button').click();
      const translations = TRANSLATIONS.de.modal.companyIdentity;
      await expect(page.getByTestId('company-search-status')).toContainText(
        outcome === 'missing' ? translations.searchNoMatches.replace('{query}', 'Mercury') : translations.searchDisabledNotice
      );
      await expect(candidatesBox).toHaveCount(0);
    }
    await page.getByRole('button', { name: TRANSLATIONS.de.board.cancel }).click();

    // Nothing persisted on Cancel!
    expect(state.updateWebsiteCalls).toHaveLength(0);
    expect(state.companies.find((c) => c.id === companyMercuryId)?.website_domain).toBeNull();

    // Switch language to English + light mode, reopen Mercury, select mercury.com and Save!
    await page.evaluate(() => {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('career_track_language', 'en');
    });
    await page.reload();

    const mercuryCardEn = page.locator(`[data-company-id="${companyMercuryId}"]`).first();
    await mercuryCardEn.getByRole('button', { name: TRANSLATIONS.en.board.viewDetails }).click();
    await page.getByRole('button', { name: TRANSLATIONS.en.board.edit, exact: true }).click();
    await page.getByTestId('company-identity-toggle').click();
    await expect(page.getByTestId('company-ambiguous-banner')).toContainText(
      TRANSLATIONS.en.modal.companyIdentity.ambiguousBannerTitle
    );

    await page.getByTestId('company-logo-candidate-mercury.com').click();
    await page.locator('button[type="submit"][form="job-form"]').click();

    // Confirmed via update_company_website with candidate_confirmed provenance, zero job PATCHes!
    await expect.poll(() => state.updateWebsiteCalls.length).toBe(1);
    expect(state.updateWebsiteCalls[0]).toMatchObject({
      p_company_id: companyMercuryId,
      p_website_domain: 'mercury.com',
      p_domain_provenance: 'candidate_confirmed',
    });
    expect(state.patchJobsCount).toBe(0);

    // Both linked Mercury cards across RESEARCH and APPLIED columns now display the resolved logo!
    await expect(
      page.locator(`[data-company-id="${companyMercuryId}"] [data-testid="company-logo"]`).nth(0)
    ).toHaveAttribute('data-company-logo-state', 'image', { timeout: 5000 });
    await expect(
      page.locator(`[data-company-id="${companyMercuryId}"] [data-testid="company-logo"]`).nth(1)
    ).toHaveAttribute('data-company-logo-state', 'image', { timeout: 5000 });
  });

  test('A4 & A9: explicit draft search explains outgoing query before search, sends zero requests while typing, respects disabled preference, and stages choice until Save', async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name !== 'chromium' && testInfo.project.name !== 'mobile',
      'Runs on desktop Chromium and Pixel 5 mobile'
    );
    await installOfflineLayoutStyles(page);
    const state = await setupMockSupabase(page, { userId: OWNER_A, seedInitialCompany: false });
    state.jobs = [];
    state.companies = [];
    state.jobCompanies = [];

    const searchRequests: Array<{ query: string }> = [];
    await page.route('**/api/company-logos/search', async (route) => {
      const body = route.request().postDataJSON();
      searchRequests.push(body);
      await route.fulfill({
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
        json: {
          outcome: 'candidates',
          query: body.query,
          candidates: [
            { name: 'Zalando', domain: 'zalando.de' },
            { name: 'Zalando Lounge', domain: 'zalando-lounge.de' },
          ],
        },
      });
    });

    await page.goto('/');
    await page.getByRole('button', { name: TRANSLATIONS.de.board.addJob }).first().click();
    await page.getByTestId('company-identity-toggle').click();

    // Type a draft company name character by character -> ZERO search calls while typing!
    const companyInput = page.locator('#job-company');
    await companyInput.pressSequentially('Zalando', { delay: 15 });
    await page.waitForTimeout(250);
    expect(searchRequests).toHaveLength(0);

    // Outgoing query disclosure is shown BEFORE clicking Search!
    await expect(page.getByTestId('company-search-disclosure')).toContainText('Zalando');

    // Entering contact info disables Search and warns instead of sending externally
    await companyInput.fill('hr@zalando.de');
    await expect(page.getByTestId('company-search-unsafe-notice')).toBeVisible();
    await expect(page.getByTestId('company-logo-search-button')).toBeDisabled();

    // Restore clean company name and click explicit Search on unsaved draft
    await companyInput.fill('Zalando');
    await expect(page.getByTestId('company-logo-search-button')).toBeEnabled();
    await page.getByTestId('company-logo-search-button').click();

    await expect.poll(() => searchRequests.length).toBe(1);
    expect(searchRequests[0]).toEqual({ query: 'Zalando' });
    // Draft search persisted nothing!
    expect(state.postJobsCount).toBe(0);
    expect(state.companies).toHaveLength(0);

    // Candidates render without any third-party <img> tags; clicking stages website only
    await expect(page.getByTestId('company-logo-candidates').locator('img')).toHaveCount(0);
    await page.getByTestId('company-logo-candidate-zalando.de').click();
    await expect(page.getByTestId('company-website-input')).toHaveValue('zalando.de');

    // Editing the company name clears previous search candidates so stale matches cannot be misapplied
    await companyInput.fill('Another Corp');
    await expect(page.getByTestId('company-logo-candidates')).toHaveCount(0);

    // Invalid website syntax shows the website-specific hint rather than contact/notes warning
    await page.getByTestId('company-website-input').fill('invalidhost');
    await expect(page.getByTestId('company-search-unsafe-notice')).toContainText(
      TRANSLATIONS.de.modal.companyIdentity.searchInvalidWebsite
    );
    await expect(page.getByTestId('company-logo-search-button')).toBeDisabled();

    // Cancel discards draft -> nothing created
    await page.getByRole('button', { name: TRANSLATIONS.de.board.cancel }).click();
    await page.getByRole('button', { name: TRANSLATIONS.de.modal.discard }).click();
    expect(state.postJobsCount).toBe(0);

    // Now test disabled account preference (A9): search button disabled and zero search requests leave browser!
    state.logoPreferenceRow = { user_id: OWNER_A, automatic_lookup_enabled: false, revision: 2 };
    await page.reload();

    await page.getByRole('button', { name: TRANSLATIONS.de.board.addJob }).first().click();
    await page.getByTestId('company-identity-toggle').click();
    await page.locator('#job-company').fill('Zalando');
    await expect(page.getByTestId('company-search-disabled-notice')).toBeVisible();
    await expect(page.getByTestId('company-logo-search-button')).toBeDisabled();
    expect(searchRequests).toHaveLength(1);
  });
});
