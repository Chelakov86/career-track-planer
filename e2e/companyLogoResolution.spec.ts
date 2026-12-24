import { test, expect, type BrowserContext, type Page } from '@playwright/test';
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

/**
 * Because mockSupabase stubs cdn.tailwindcss.com offline, inject minimal
 * sizing & visibility rules so 36x36 tiles, collapsed mobile accordions
 * (.hidden), and viewport intersection match production layout.
 */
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

test.describe('Company logo resolution & private caching in browser (#119)', () => {
  test('A1: first paint renders distinctive monograms, delayed private image decodes without layout shift in light/dark themes, and failures never block job CRUD', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Runs once in Chromium');
    const logoBytes = await makeWebpLogo(30, 120, 240);
    if (!process.env.TEST_TAILWIND_PATH) await installOfflineLayoutStyles(page);
    const state = await setupMockSupabase(page, { userId: OWNER_A, seedInitialCompany: false });

    const jobAmazonId = '00000000-0000-4000-8000-000000001001';
    const jobAppleId = '00000000-0000-4000-8000-000000001002';
    const jobAdobeId = '00000000-0000-4000-8000-000000001003';
    const companyAmazonId = '00000000-0000-4000-8000-000000002001';
    const companyAppleId = '00000000-0000-4000-8000-000000002002';
    const companyAdobeId = '00000000-0000-4000-8000-000000002003';
    const amazonPath = `${OWNER_A}/${companyAmazonId}/v1.webp`;
    const appleBrokenPath = `${OWNER_A}/${companyAppleId}/broken.webp`;

    state.jobs = [
      { id: jobAmazonId, user_id: OWNER_A, company: 'Amazon', position: 'SDE', location: 'Berlin', status: 'RESEARCH', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
      { id: jobAppleId, user_id: OWNER_A, company: 'Apple', position: 'iOS Dev', location: 'Munich', status: 'RESEARCH', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
      { id: jobAdobeId, user_id: OWNER_A, company: 'Adobe', position: 'Designer', location: 'Remote', status: 'RESEARCH', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
    ];
    state.companies = [
      { id: companyAmazonId, user_id: OWNER_A, display_name: 'Amazon', normalized_name: 'amazon', website_domain: 'amazon.com', domain_provenance: 'user_confirmed', logo_mode: 'automatic', logo_provider: 'logo_dev', logo_object_path: amazonPath, logo_verified_at: new Date().toISOString(), review_state: 'none', revision: 2, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { id: companyAppleId, user_id: OWNER_A, display_name: 'Apple', normalized_name: 'apple', website_domain: 'apple.com', domain_provenance: 'user_confirmed', logo_mode: 'automatic', logo_provider: 'logo_dev', logo_object_path: appleBrokenPath, logo_verified_at: new Date().toISOString(), review_state: 'none', revision: 2, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { id: companyAdobeId, user_id: OWNER_A, display_name: 'Adobe', normalized_name: 'adobe', website_domain: 'adobe.com', domain_provenance: 'user_confirmed', logo_mode: 'automatic', logo_provider: null, logo_object_path: null, logo_verified_at: null, review_state: 'none', revision: 2, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
    ];
    state.jobCompanies = [
      { job_id: jobAmazonId, user_id: OWNER_A, company_id: companyAmazonId, normalized_company_name_snapshot: 'amazon', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { job_id: jobAppleId, user_id: OWNER_A, company_id: companyAppleId, normalized_company_name_snapshot: 'apple', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { job_id: jobAdobeId, user_id: OWNER_A, company_id: companyAdobeId, normalized_company_name_snapshot: 'adobe', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
    ];
    state.logoStorageObjects[amazonPath] = { body: logoBytes, contentType: 'image/webp' };
    state.failLogoStoragePaths.add(appleBrokenPath);

    let releaseImage!: () => void;
    const imageReady = new Promise<void>(resolve => { releaseImage = resolve; });
    await page.route('**/storage/v1/object/company-logos/**/v1.webp', async route => {
      await imageReady;
      await route.fallback();
    });

    const failedResolutions = new Set<string>();
    await page.route('**/api/company-logos/{resolve,search}', async route => {
      await route.fulfill({ status: 503, json: { error: 'Provider unavailable' } });
      if (new URL(route.request().url()).pathname === '/api/company-logos/resolve') {
        failedResolutions.add(route.request().postDataJSON().companyId);
      }
    });

    await page.goto('/');

    const amazonCard = page.locator(`[data-company-id="${companyAmazonId}"]`);
    const appleCard = page.locator(`[data-company-id="${companyAppleId}"]`);
    const adobeCard = page.locator(`[data-company-id="${companyAdobeId}"]`);

    await expect(amazonCard).toBeVisible();
    await expect(appleCard).toBeVisible();
    await expect(adobeCard).toBeVisible();

    const amazonLogo = amazonCard.getByTestId('company-logo');
    const appleLogo = appleCard.getByTestId('company-logo');
    const adobeLogo = adobeCard.getByTestId('company-logo');

    // Distinctive monograms immediately on first paint
    await expect(amazonLogo).toHaveAttribute('data-company-monogram', 'AM');
    await expect(appleLogo).toHaveAttribute('data-company-monogram', 'AP');
    await expect(adobeLogo).toHaveAttribute('data-company-monogram', 'AD');

    const measureCard = async () => {
      const bounds = await Promise.all([
        amazonLogo.boundingBox(),
        amazonCard.getByText('SDE', { exact: true }).boundingBox(),
        amazonCard.getByRole('button', { name: TRANSLATIONS.de.board.editJob }).boundingBox(),
        amazonCard.getByRole('button', { name: TRANSLATIONS.de.board.viewDetails }).boundingBox(),
      ]);
      for (const box of bounds) expect(box).not.toBeNull();
      return bounds;
    };
    let beforeBounds;
    try {
      await expect(amazonLogo).toHaveAttribute('data-company-logo-state', 'monogram');
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      beforeBounds = await measureCard();
    } finally {
      releaseImage();
    }

    // Delayed private image loads for Amazon; Apple & Adobe gracefully keep monograms
    await expect(amazonLogo).toHaveAttribute('data-company-logo-state', 'image', { timeout: 5000 });
    await expect(appleLogo).toHaveAttribute('data-company-logo-state', 'monogram');
    await expect(adobeLogo).toHaveAttribute('data-company-logo-state', 'monogram');
    await expect.poll(() => failedResolutions.has(companyAdobeId)).toBe(true);

    expect(await measureCard()).toEqual(beforeBounds);

    // Verify decorative image semantics in dark mode
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    const imgEl = amazonLogo.locator('img');
    await expect(imgEl).toBeVisible();
    expect(await imgEl.getAttribute('alt')).toBe('');

    // Verify job creation still works despite blocked /resolve and broken Storage image
    await page.getByRole('button', { name: /Bewerbung hinzufügen|Add Application/i }).first().click();
    await page.getByRole('combobox', { name: TRANSLATIONS.de.board.placeholders.company }).or(
      page.getByRole('textbox', { name: TRANSLATIONS.de.board.placeholders.company, exact: true })
    ).fill('Stripe');
    await page.getByRole('textbox', { name: TRANSLATIONS.de.board.placeholders.position, exact: true }).fill('Staff Engineer');
    await page.locator('button[type="submit"][form="job-form"]').click();
    const board = page.getByTestId('job-board');
    const stripeCard = board.locator('.job-card').filter({ hasText: 'Stripe' });
    await expect(stripeCard).toContainText('Staff Engineer');

    await stripeCard.getByRole('button', { name: TRANSLATIONS.de.board.editJob }).click();
    await page.getByRole('textbox', { name: TRANSLATIONS.de.board.placeholders.position, exact: true })
      .fill('Principal Engineer');
    await page.getByRole('button', { name: TRANSLATIONS.de.board.save, exact: true }).click();
    await expect(stripeCard).toContainText('Principal Engineer');

    await page.getByTestId('view-toggle-table').click();
    const stripeRow = page.getByRole('row').filter({ hasText: 'Principal Engineer' });
    await stripeRow.getByRole('button', { name: /Verschieben/ }).click();
    await page.getByRole('dialog', { name: /Verschieben nach/ })
      .getByRole('button', { name: 'Beworben', exact: true }).click();
    await expect.poll(() => state.jobs.find(job => job.company === 'Stripe')?.status).toBe('APPLIED');

    await page.getByTestId('view-toggle-board').click();
    await stripeCard.getByRole('button', { name: TRANSLATIONS.de.board.deleteJob }).click();
    await page.getByRole('dialog').getByRole('button', { name: TRANSLATIONS.de.board.confirmDelete }).click();
    await expect(stripeCard).toHaveCount(0);
    await expect.poll(() => state.jobs.some(job => job.company === 'Stripe')).toBe(false);
  });

  async function setupStripeTabs(context: BrowserContext) {
    const logoBytes = await makeWebpLogo(99, 91, 255);
    const page1 = await context.newPage();
    const page2 = await context.newPage();

    await installOfflineLayoutStyles(page1);
    await installOfflineLayoutStyles(page2);
    const state1 = await setupMockSupabase(page1, { userId: OWNER_A, seedInitialCompany: false });
    const state2 = await setupMockSupabase(page2, { userId: OWNER_A, seedInitialCompany: false });

    const jobVisible1 = '00000000-0000-4000-8000-000000003001';
    const jobVisible2 = '00000000-0000-4000-8000-000000003002';
    const companyStripeId = '00000000-0000-4000-8000-000000004001';
    const resolvedPath = `${OWNER_A}/${companyStripeId}/v1.webp`;

    const seedState = (st: typeof state1) => {
      st.jobs = [
        { id: jobVisible1, user_id: OWNER_A, company: 'Stripe', position: 'Backend 1', location: 'Remote', status: 'RESEARCH', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
        { id: jobVisible2, user_id: OWNER_A, company: 'Stripe', position: 'Backend 2', location: 'Remote', status: 'APPLIED', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
      ];
      st.companies = [
        { id: companyStripeId, user_id: OWNER_A, display_name: 'Stripe', normalized_name: 'stripe', website_domain: 'stripe.com', domain_provenance: 'user_confirmed', logo_mode: 'automatic', logo_provider: null, logo_object_path: null, logo_verified_at: null, review_state: 'none', revision: 2, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      ];
      st.jobCompanies = [
        { job_id: jobVisible1, user_id: OWNER_A, company_id: companyStripeId, normalized_company_name_snapshot: 'stripe', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
        { job_id: jobVisible2, user_id: OWNER_A, company_id: companyStripeId, normalized_company_name_snapshot: 'stripe', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      ];
      st.logoStorageObjects[resolvedPath] = { body: logoBytes, contentType: 'image/webp' };
    };
    seedState(state1);
    seedState(state2);

    return { page1, page2, state1, state2, resolvedPath, companyStripeId };
  }

  test('A5: reload respects a retry deadline until the company revision changes', async ({ context }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Runs once in Chromium');
    const { page1: page, state1 } = await setupStripeTabs(context);
    const revisions: number[] = [];
    await page.route('**/api/company-logos/resolve', async route => {
      const { expectedRevision } = route.request().postDataJSON();
      revisions.push(expectedRevision);
      await route.fulfill({ json: { outcome: 'missing', revision: expectedRevision,
        retryAt: new Date(Date.now() + 86400_000).toISOString() } });
    });
    await page.goto('/');
    await expect.poll(() => revisions).toEqual([2]);
    await page.waitForLoadState('networkidle');
    await page.reload();
    await expect(page.getByTestId('company-logo').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(revisions).toEqual([2]);
    state1.companies[0].revision = 3;
    await page.reload();
    await expect.poll(() => revisions).toEqual([2, 3]);
  });

  test('A7: manual refresh updates both tabs without editing jobs or events', async ({ context }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Multi-tab check runs once in Chromium');
    const { page1, page2, state1, state2, resolvedPath, companyStripeId } = await setupStripeTabs(context);
    const snapshot = () => [state1, state2].map(({ jobs, events }) => ({ jobs, events }));
    const before = structuredClone(snapshot());
    const refreshes: unknown[] = [];
    for (const tab of [page1, page2]) await tab.route('**/api/company-logos/resolve', async route => {
      const body = route.request().postDataJSON();
      if (body.intent === 'refresh') {
        refreshes.push(body);
        for (const state of [state1, state2]) {
          Object.assign(state.companies[0], { revision: 3, logo_object_path: resolvedPath,
            logo_provider: 'hunter', logo_verified_at: new Date().toISOString() });
        }
        await route.fulfill({ json: {
          outcome: 'ready', revision: 3, logoObjectPath: resolvedPath,
          logoProvider: 'hunter', logoVerifiedAt: new Date().toISOString(),
        } });
      } else {
        await route.fulfill({ json: { outcome: 'missing', revision: 2,
          retryAt: new Date(Date.now() + 30 * 86400_000).toISOString() } });
      }
    });
    for (const page of [page1, page2]) {
      await page.goto('/');
      await expect(page.getByTestId('company-logo').first()).toHaveAttribute('data-company-logo-state', 'monogram');
    }
    await page2.getByRole('button', { name: TRANSLATIONS.de.board.viewDetails }).first().click();
    await page2.getByRole('button', { name: TRANSLATIONS.de.board.edit, exact: true }).click();
    await page2.getByTestId('company-identity-toggle').click();
    const refresh = page2.getByRole('button', { name: TRANSLATIONS.de.modal.companyIdentity.refreshLogo });
    for (const dark of [false, true]) {
      await page2.evaluate(enabled => document.documentElement.classList.toggle('dark', enabled), dark);
      await expect(refresh).toBeVisible();
    }
    await refresh.click();
    await expect(page1.getByTestId('company-logo').first()).toHaveAttribute('data-company-logo-state', 'image');
    // The editor can scroll the board out of view. Returning to the card
    // should load its new private image without saving any form changes.
    await page2.getByRole('button', { name: TRANSLATIONS.de.board.cancel }).click();
    await page2.getByTestId('company-logo').first().scrollIntoViewIfNeeded();
    await expect(page2.getByTestId('company-logo').first()).toHaveAttribute('data-company-logo-state', 'image');
    expect(refreshes).toEqual([{ companyId: companyStripeId, expectedRevision: 2, intent: 'refresh' }]);
    expect(snapshot()).toEqual(before);
  });

  test('A5: coalesces visible resolution across two tabs and skips hidden/collapsed cards', async ({ context }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Multi-tab check runs once in Chromium');
    const { page1, page2, state1, state2, resolvedPath, companyStripeId } = await setupStripeTabs(context);
    let providerCalls = 0;
    let inFlightClaim = false;
    let resolvedOnce = false;

    const attachResolveRoute = async (p: Page) => {
      await p.route('**/api/company-logos/resolve', async (route) => {
        const body = route.request().postDataJSON();
        expect(body).toEqual({ companyId: companyStripeId, expectedRevision: 2 });

        if (resolvedOnce) {
          await route.fulfill({
            status: 200,
            headers: { 'Cache-Control': 'no-store' },
            json: {
              outcome: 'ready',
              revision: 3,
              logoObjectPath: resolvedPath,
              logoProvider: 'logo_dev',
              logoVerifiedAt: new Date().toISOString(),
            },
          });
          return;
        }

        if (inFlightClaim) {
          await route.fulfill({
            status: 200,
            headers: { 'Cache-Control': 'no-store' },
            json: {
              outcome: 'pending',
              revision: 2,
              retryAt: new Date(Date.now() + 30_000).toISOString(),
            },
          });
          return;
        }

        inFlightClaim = true;
        providerCalls += 1;
        await new Promise((r) => setTimeout(r, 150));

        const verifiedAt = new Date().toISOString();
        for (const st of [state1, state2]) {
          st.companies[0].revision = 3;
          st.companies[0].logo_object_path = resolvedPath;
          st.companies[0].logo_provider = 'logo_dev';
          st.companies[0].logo_verified_at = verifiedAt;
        }
        resolvedOnce = true;
        inFlightClaim = false;

        await route.fulfill({
          status: 200,
          headers: { 'Cache-Control': 'no-store' },
          json: {
            outcome: 'ready',
            revision: 3,
            logoObjectPath: resolvedPath,
            logoProvider: 'logo_dev',
            logoVerifiedAt: verifiedAt,
          },
        });
      });
    };

    await attachResolveRoute(page1);
    await attachResolveRoute(page2);

    await Promise.all([page1.goto('/'), page2.goto('/')]);

    // Both cards in tab 1 and both cards in tab 2 display the privately cached image!
    await expect(page1.locator(`[data-company-id="${companyStripeId}"] [data-testid="company-logo"]`)).toHaveCount(2);
    await expect(page1.locator(`[data-company-id="${companyStripeId}"] [data-testid="company-logo"]`).first()).toHaveAttribute(
      'data-company-logo-state',
      'image',
      { timeout: 5000 }
    );
    await expect(page2.locator(`[data-company-id="${companyStripeId}"] [data-testid="company-logo"]`).first()).toHaveAttribute(
      'data-company-logo-state',
      'image',
      { timeout: 5000 }
    );

    // Exactly ONE provider resolution ran across both duplicate cards and both tabs.
    expect(providerCalls).toBe(1);

    await page1.close();
    await page2.close();
  });

  test('A5 mobile: an isolated touch drag preview does not restart an eligible logo lookup', async ({ page, context, isMobile }) => {
    test.skip(!isMobile, 'Uses the Pixel 5 touch profile.');
    test.skip(!process.env.TEST_TAILWIND_PATH, 'Requires the app layout CSS.');
    await page.clock.install();
    const state = await setupMockSupabase(page);
    const companyId = state.companies[0].id;
    const retryDelay = 60_000;
    const requests: string[] = [];
    await page.route('**/api/company-logos/resolve', async route => {
      requests.push(route.request().postDataJSON().companyId);
      const json = requests.length === 1
        ? { outcome: 'missing', revision: 1, retryAt: new Date(Date.now() + retryDelay).toISOString() }
        : { outcome: 'disabled', revision: 1 };
      await route.fulfill({ json });
    });

    await page.goto('/');
    const card = page.getByTestId('job-board').locator('.job-card').filter({ hasText: state.jobs[0].position });
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => requests).toEqual([companyId]);

    const touch = await context.newCDPSession(page);
    const box = await card.boundingBox();
    if (!box) throw new Error('Expected the persisted job card to be visible');
    const touchPoint = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [touchPoint] });
    const preview = page.getByTestId('job-card-drag-preview');
    try {
      await expect(preview).toBeVisible();
      await expect(preview.getByTestId('company-logo')).toHaveAttribute('data-company-monogram', 'AC');

      // Remove the source from intersection testing while keeping the preview
      // mounted, so the two instances cannot mask an extra lookup by coalescing.
      await card.evaluate(element => { element.style.display = 'none'; });
      await expect(card).toBeHidden();
      await page.clock.runFor(250);
      await page.clock.fastForward(retryDelay);
      await expect(preview).toBeVisible();
      expect(requests).toEqual([companyId]);
      expect(state.logoStorageGetPaths).toEqual([]);
    } finally {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }

    await expect(preview).toBeHidden();
    await card.evaluate(element => { element.style.removeProperty('display'); });
    await card.scrollIntoViewIfNeeded();
    await expect.poll(() => requests).toEqual([companyId, companyId]);
  });

  test('A5 mobile: collapsed status accordion skips resolution until expanded', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'mobile', 'Mobile accordion check runs on Pixel 5');
    const logoBytes = await makeWebpLogo(16, 185, 129);
    await installOfflineLayoutStyles(page);
    const state = await setupMockSupabase(page, { userId: OWNER_A, seedInitialCompany: false });

    const jobOpenId = '00000000-0000-4000-8000-000000005001';
    const jobCollapsedId = '00000000-0000-4000-8000-000000005002';
    const companyOpenId = '00000000-0000-4000-8000-000000006001';
    const companyCollapsedId = '00000000-0000-4000-8000-000000006002';
    const collapsedPath = `${OWNER_A}/${companyCollapsedId}/v1.webp`;

    state.jobs = [
      { id: jobOpenId, user_id: OWNER_A, company: 'OpenCorp', position: 'Role 1', location: 'Remote', status: 'APPLIED', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
      { id: jobCollapsedId, user_id: OWNER_A, company: 'HiddenCorp', position: 'Role 2', location: 'Remote', status: 'REJECTED', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
    ];
    state.companies = [
      { id: companyOpenId, user_id: OWNER_A, display_name: 'OpenCorp', normalized_name: 'opencorp', website_domain: 'opencorp.com', domain_provenance: 'user_confirmed', logo_mode: 'automatic', logo_provider: null, logo_object_path: null, logo_verified_at: null, review_state: 'none', revision: 2, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { id: companyCollapsedId, user_id: OWNER_A, display_name: 'HiddenCorp', normalized_name: 'hiddencorp', website_domain: 'hiddencorp.com', domain_provenance: 'user_confirmed', logo_mode: 'automatic', logo_provider: null, logo_object_path: null, logo_verified_at: null, review_state: 'none', revision: 2, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
    ];
    state.jobCompanies = [
      { job_id: jobOpenId, user_id: OWNER_A, company_id: companyOpenId, normalized_company_name_snapshot: 'opencorp', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { job_id: jobCollapsedId, user_id: OWNER_A, company_id: companyCollapsedId, normalized_company_name_snapshot: 'hiddencorp', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
    ];
    state.logoStorageObjects[collapsedPath] = { body: logoBytes, contentType: 'image/webp' };

    const resolvedIds: string[] = [];
    await page.route('**/api/company-logos/resolve', async (route) => {
      const { companyId } = route.request().postDataJSON();
      resolvedIds.push(companyId);
      if (companyId === companyCollapsedId) {
        const verifiedAt = new Date().toISOString();
        state.companies[1].revision = 3;
        state.companies[1].logo_object_path = collapsedPath;
        state.companies[1].logo_provider = 'logo_dev';
        state.companies[1].logo_verified_at = verifiedAt;
        await route.fulfill({
          status: 200,
          json: { outcome: 'ready', revision: 3, logoObjectPath: collapsedPath, logoProvider: 'logo_dev', logoVerifiedAt: verifiedAt },
        });
        return;
      }
      await route.fulfill({ status: 200, json: { outcome: 'missing', revision: 2, retryAt: new Date(Date.now() + 86400_000).toISOString() } });
    });

    await page.goto('/');
    await expect.poll(() => resolvedIds.includes(companyOpenId)).toBe(true);
    // Give any stray work a brief moment; collapsed REJECTED group must NOT resolve!
    await page.waitForTimeout(300);
    expect(resolvedIds).not.toContain(companyCollapsedId);

    // Expanding the REJECTED accordion triggers resolution and paints the logo.
    const rejectedAccordion = page.locator('[data-column-id="REJECTED"] .column-accordion-button');
    await rejectedAccordion.click();
    await page.locator(`[data-company-id="${companyCollapsedId}"]`).scrollIntoViewIfNeeded();
    await expect.poll(() => resolvedIds.includes(companyCollapsedId)).toBe(true);
    await expect(
      page.locator(`[data-company-id="${companyCollapsedId}"] [data-testid="company-logo"]`)
    ).toHaveAttribute('data-company-logo-state', 'image', { timeout: 5000 });
  });

  test('A7 & A9: unreadable preference stops outbound work, working logo survives failed replacement, and sign-out revokes local object URLs', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Runs once in Chromium');
    const logoBytes = await makeWebpLogo(240, 80, 60);
    await installOfflineLayoutStyles(page);

    // Spy on URL.createObjectURL & URL.revokeObjectURL to prove sign-out cleanup.
    await page.addInitScript(() => {
      const created: string[] = [];
      const revoked: string[] = [];
      const origCreate = URL.createObjectURL.bind(URL);
      const origRevoke = URL.revokeObjectURL.bind(URL);
      URL.createObjectURL = (obj: Blob | MediaSource) => {
        const url = origCreate(obj);
        created.push(url);
        return url;
      };
      URL.revokeObjectURL = (url: string) => {
        revoked.push(url);
        return origRevoke(url);
      };
      (window as any).__logoUrlSpy = { created, revoked };
    });

    const state = await setupMockSupabase(page, { userId: OWNER_A, seedInitialCompany: false });

    const jobCachedId = '00000000-0000-4000-8000-000000007001';
    const jobUnresolvedId = '00000000-0000-4000-8000-000000007002';
    const companyCachedId = '00000000-0000-4000-8000-000000008001';
    const companyUnresolvedId = '00000000-0000-4000-8000-000000008002';
    const cachedPath = `${OWNER_A}/${companyCachedId}/v1.webp`;

    state.failLogoPreference = true; // Simulate unreadable preference (A9 fail-closed!)
    state.jobs = [
      { id: jobCachedId, user_id: OWNER_A, company: 'CachedCo', position: 'Dev', location: 'Remote', status: 'RESEARCH', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
      { id: jobUnresolvedId, user_id: OWNER_A, company: 'UnresolvedCo', position: 'PM', location: 'Remote', status: 'RESEARCH', date_added: TODAY, last_updated: TODAY, updated_at: `${TODAY}T10:00:00Z`, notes: '', salary: null, link: null },
    ];
    state.companies = [
      { id: companyCachedId, user_id: OWNER_A, display_name: 'CachedCo', normalized_name: 'cachedco', website_domain: 'cachedco.com', domain_provenance: 'user_confirmed', logo_mode: 'automatic', logo_provider: 'logo_dev', logo_object_path: cachedPath, logo_verified_at: new Date().toISOString(), review_state: 'none', revision: 2, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { id: companyUnresolvedId, user_id: OWNER_A, display_name: 'UnresolvedCo', normalized_name: 'unresolvedco', website_domain: 'unresolvedco.com', domain_provenance: 'user_confirmed', logo_mode: 'automatic', logo_provider: null, logo_object_path: null, logo_verified_at: null, review_state: 'none', revision: 2, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
    ];
    state.jobCompanies = [
      { job_id: jobCachedId, user_id: OWNER_A, company_id: companyCachedId, normalized_company_name_snapshot: 'cachedco', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
      { job_id: jobUnresolvedId, user_id: OWNER_A, company_id: companyUnresolvedId, normalized_company_name_snapshot: 'unresolvedco', association_source: 'automatic', needs_review: false, domain_hint: null, revision: 1, created_at: `${TODAY}T10:00:00Z`, updated_at: `${TODAY}T10:00:00Z` },
    ];
    state.logoStorageObjects[cachedPath] = { body: logoBytes, contentType: 'image/webp' };

    let resolveCalls = 0;
    await page.route('**/api/company-logos/resolve', async (route) => {
      resolveCalls += 1;
      await route.fulfill({ status: 500, json: { error: 'Should never be called' } });
    });

    await page.goto('/');

    // Cached private logo still displays even while preference read failed!
    await expect(
      page.locator(`[data-company-id="${companyCachedId}"] [data-testid="company-logo"]`)
    ).toHaveAttribute('data-company-logo-state', 'image', { timeout: 5000 });

    await page.waitForTimeout(300);
    // Zero outbound /resolve calls when preference is unreadable!
    expect(resolveCalls).toBe(0);

    // Verify a failed replacement download (broken v2 path on tab refresh) keeps the working v1 image!
    const brokenV2Path = `${OWNER_A}/${companyCachedId}/v2-broken.webp`;
    state.failLogoStoragePaths.add(brokenV2Path);
    state.companies[0].logo_object_path = brokenV2Path;
    state.companies[0].revision = 3;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => state.logoStorageGetPaths.includes(brokenV2Path)).toBe(true);
    await expect(
      page.locator(`[data-company-id="${companyCachedId}"] [data-testid="company-logo"]`)
    ).toHaveAttribute('data-company-logo-state', 'image');

    // Sign out -> all created blob URLs are revoked immediately!
    const createdBeforeSignOut = await page.evaluate(() => (window as any).__logoUrlSpy.created.slice());
    expect(createdBeforeSignOut.length).toBeGreaterThan(0);

    await page.route('https://netbudget.supabase.co/auth/v1/logout*', (route) =>
      route.fulfill({ status: 204 })
    );
    await page.evaluate(async () => {
      await (window as any).__mockSupabase.auth.signOut();
    });

    await expect
      .poll(async () => {
        const { created, revoked } = await page.evaluate(() => (window as any).__logoUrlSpy);
        return created.every((u: string) => revoked.includes(u));
      })
      .toBe(true);
  });
});
