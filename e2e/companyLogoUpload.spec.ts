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
    // Track object URLs created & revoked by the app for leak verification.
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
      origRevoke(url);
    };
    (window as any).__objectUrlTracker = { created, revoked };

    if (!offline) return;
    document.addEventListener('DOMContentLoaded', () => {
      const styles = document.createElement('style');
      styles.textContent = `
        svg { width: 16px; height: 16px; }
        [data-testid="company-logo"] img { width: 36px; height: 36px; }
        .hidden { display: none; }
        .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); }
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

async function makePngBuffer(hex = '#2563eb', size = 48): Promise<Buffer> {
  return sharp({
    create: { width: size, height: size, channels: 4, background: hex },
  }).png().toBuffer();
}

async function makeWebpBuffer(hex = '#0f766e', size = 48): Promise<Buffer> {
  return sharp({
    create: { width: size, height: size, channels: 4, background: hex },
  }).webp().toBuffer();
}

async function openEditor(page: Page, companyId: string, language: Language) {
  const t = TRANSLATIONS[language];
  const card = page.locator(`[data-company-id="${companyId}"]`).first();
  await card.getByRole('button', { name: t.board.viewDetails }).click();
  await page.getByRole('button', { name: t.board.edit, exact: true }).click();
  await page.getByTestId('company-identity-toggle').click();
}

async function seedExistingProviderLogo(state: MockState) {
  const company = state.companies[0];
  const path = `${state.userId}/${company.id}/00000000-0000-4000-8000-000000000010.webp`;
  Object.assign(company, {
    website_domain: 'acme.com',
    domain_provenance: 'user_confirmed',
    logo_mode: 'automatic',
    logo_provider: 'logo_dev',
    logo_object_path: path,
    logo_verified_at: new Date().toISOString(),
  });
  state.logoStorageObjects[path] = {
    body: await makeWebpBuffer('#326ab5'),
    contentType: 'image/webp',
  };
  return { company, path };
}

test('upload, paste, permission denial, scoped paste, cancel/revoke, invalid/oversized input, stale revision, and opted-out sharing (#123)', async ({ page, browser, isMobile }) => {
  const language: Language = isMobile ? 'de' : 'en';
  const t = TRANSLATIONS[language];
  const ci = t.modal.companyIdentity;
  const state = await setupMockSupabase(page);
  await configureView(page, language, isMobile ? 'dark' : 'light');

  // Opt out of external logo lookups: uploading and pasting must still work with zero external calls.
  state.logoPreferenceRow = { user_id: state.userId, automatic_lookup_enabled: false, revision: 1 };
  const { company, path: originalPath } = await seedExistingProviderLogo(state);

  // Add a second Job Application linked to the same Company so shared scope & propagation are verified.
  const secondJobId = '00000000-0000-4000-8000-000000000109';
  state.jobs.push({ ...state.jobs[0], id: secondJobId, position: 'Staff Designer' });
  state.jobCompanies.push({ ...state.jobCompanies[0], job_id: secondJobId });

  const originalJobs = structuredClone(state.jobs);
  const originalEvents = structuredClone(state.events);
  const outboundProviderUrls: string[] = [];
  await page.route('**/api/company-logos/{resolve,search}', async (route) => {
    outboundProviderUrls.push(route.request().url());
    await route.fulfill({ json: { outcome: 'disabled', candidates: [] } });
  });

  const deletedStoragePaths: string[] = [];
  const saveRequests: Array<{ mode: string; revision: number }> = [];
  let forceNextSaveStatus: number | null = null;
  let forceNextSaveCode: string | null = null;
  let uploadSeq = 1;

  await page.route('**/api/company-logos/save', async (route) => {
    const req = route.request();
    const ct = req.headers()['content-type'] ?? '';
    if (ct.includes('multipart/form-data')) {
      const buf = req.postDataBuffer()!;
      const parsed = await new Response(buf, { headers: { 'content-type': ct } }).formData();
      const expectedRevision = Number(parsed.get('expectedRevision'));
      const expectedAssociationRevision = Number(parsed.get('expectedAssociationRevision'));
      const file = parsed.get('file') as File;
      saveRequests.push({ mode: 'uploaded', revision: expectedRevision });

      if (forceNextSaveStatus) {
        const status = forceNextSaveStatus;
        const code = forceNextSaveCode ?? 'upload_failed';
        forceNextSaveStatus = null;
        forceNextSaveCode = null;
        await route.fulfill({ status, json: { code } });
        return;
      }

      if (expectedRevision !== company.revision) {
        await route.fulfill({ status: 409, json: { code: 'company_revision_conflict' } });
        return;
      }
      expect(expectedAssociationRevision).toBe(1);
      const rawBytes = Buffer.from(await file.arrayBuffer());
      const reencoded = await sharp(rawBytes).resize(256, 256, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
      const prevPath = company.logo_object_path;
      const nextPath = `${state.userId}/${company.id}/00000000-0000-4000-8000-${String(500 + uploadSeq++).padStart(12, '0')}.webp`;
      state.logoStorageObjects[nextPath] = { body: reencoded, contentType: 'image/webp' };
      if (prevPath) {
        delete state.logoStorageObjects[prevPath];
        deletedStoragePaths.push(prevPath);
      }
      Object.assign(company, {
        logo_mode: 'uploaded',
        logo_provider: null,
        logo_object_path: nextPath,
        logo_verified_at: null,
        revision: company.revision + 1,
      });
      await route.fulfill({ status: 200, json: { company } });
      return;
    }

    const { mode, expectedRevision } = req.postDataJSON();
    saveRequests.push({ mode, revision: expectedRevision });
    if (expectedRevision !== company.revision) {
      await route.fulfill({ status: 409, json: { code: 'company_revision_conflict' } });
      return;
    }
    if (company.logo_object_path) {
      delete state.logoStorageObjects[company.logo_object_path];
      deletedStoragePaths.push(company.logo_object_path);
    }
    Object.assign(company, {
      logo_mode: mode,
      logo_provider: null,
      logo_object_path: null,
      logo_verified_at: null,
      revision: company.revision + 1,
    });
    await route.fulfill({ status: 200, json: { company } });
  });

  const pngBytes = await makePngBuffer('#16a34a', 64);

  await page.goto('/');
  await expect(page.locator('html')).toHaveClass(isMobile ? /dark/ : /^(?!.*\bdark\b).*$/);
  const logos = page.locator(`[data-company-id="${company.id}"] [data-testid="company-logo"]`);
  await expect(logos.first()).toHaveAttribute('data-company-logo-state', 'image');

  // 1. Open editor, verify source & affected count, test clipboard permission denied -> upload still works.
  await openEditor(page, company.id, language);
  await expect(page.getByTestId('company-logo-upload-meta')).toContainText('Logo.dev');
  await expect(page.getByTestId('company-logo-upload-meta')).toContainText(
    ci.affectedShared.replace('{count}', '2')
  );

  // Deny clipboard read permission -> localized notice appears, upload stays enabled.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => {
          const err = new Error('Clipboard permission denied');
          err.name = 'NotAllowedError';
          throw err;
        },
      },
    });
  });
  await page.getByTestId('company-logo-paste-button').click();
  await expect(page.getByTestId('company-logo-upload-feedback')).toContainText(ci.pastePermissionDenied);
  await expect(page.getByTestId('company-logo-upload-button')).toBeEnabled();

  // 2. Pasting an image inside another field (Notes) must NOT trigger logo paste handling,
  //    whereas pasting directly inside the logo control stages and can be discarded cleanly.
  const notesField = page.locator('#job-notes');
  await notesField.focus();
  await notesField.evaluate((el, b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bin], 'note-paste.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, pngBytes.toString('base64'));
  await expect(page.getByTestId('company-logo-discard-upload-button')).toHaveCount(0);

  const logoControl = page.getByTestId('company-logo-upload-control');
  await logoControl.focus();
  await logoControl.evaluate((el, b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bin], 'direct-paste.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, pngBytes.toString('base64'));
  await expect(page.getByTestId('company-logo-upload-meta')).toContainText(ci.sourceUploadedStaged);
  const pastedPreviewSrc = await page.getByTestId('company-logo-upload-preview').locator('img').last().getAttribute('src');
  expect(pastedPreviewSrc).toMatch(/^blob:/);
  await page.getByTestId('company-logo-discard-upload-button').click();
  await expect(page.getByTestId('company-logo-discard-upload-button')).toHaveCount(0);
  const revokedAfterDiscard = await page.evaluate((src) => (window as any).__objectUrlTracker.revoked.includes(src), pastedPreviewSrc);
  expect(revokedAfterDiscard).toBe(true);

  // 3. Invalid MIME & oversized file feedback before staging; cancel discards staged preview & revokes blob URL.
  await page.getByTestId('company-logo-file-input').setInputFiles({
    name: 'vector.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg></svg>'),
  });
  await expect(page.getByTestId('company-logo-upload-feedback')).toContainText(ci.uploadUnsupportedFormat);
  await expect(page.getByTestId('company-logo-discard-upload-button')).toHaveCount(0);

  await page.getByTestId('company-logo-file-input').setInputFiles({
    name: 'huge.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(2 * 1024 * 1024 + 512, 1),
  });
  await expect(page.getByTestId('company-logo-upload-feedback')).toContainText(ci.uploadTooLarge);

  // Stage valid PNG -> preview switches, unsaved-changes guard protects, cancel revokes preview URL.
  await page.getByTestId('company-logo-file-input').setInputFiles({
    name: 'custom.png',
    mimeType: 'image/png',
    buffer: pngBytes,
  });
  await expect(page.getByTestId('company-logo-upload-meta')).toContainText(ci.sourceUploadedStaged);
  await expect(page.getByTestId('company-scope-notice')).toContainText(
    ci.scopeSharedLogo.replace('{count}', '2').replace('{company}', 'Acme Corp')
  );
  const stagedPreviewSrc = await page.getByTestId('company-logo-upload-preview').locator('img').last().getAttribute('src');
  expect(stagedPreviewSrc).toMatch(/^blob:/);

  await page.getByRole('button', { name: t.board.cancel }).click();
  await expect(page.getByText(t.modal.discardTitle)).toBeVisible();
  await page.getByRole('button', { name: t.modal.discard }).click();
  expect(saveRequests).toEqual([]);
  const revokedAfterCancel = await page.evaluate((src) => (window as any).__objectUrlTracker.revoked.includes(src), stagedPreviewSrc);
  expect(revokedAfterCancel).toBe(true);

  // 4. Explicit Paste button succeeds, server 415 rejects bad content preserving last good image,
  //    then stale revision 409 refreshes and inline retry succeeds without touching jobs!
  await openEditor(page, company.id, language);
  await page.evaluate((b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => [
          {
            types: ['image/png'],
            getType: async () => new Blob([bin], { type: 'image/png' }),
          },
        ],
      },
    });
  }, pngBytes.toString('base64'));
  await page.getByTestId('company-logo-paste-button').click();
  await expect(page.getByTestId('company-logo-upload-meta')).toContainText(ci.sourceUploadedStaged);

  const saveBtn = page.locator('button[type="submit"][form="job-form"]');

  // Simulate server rejecting disguised/animated content with 415 -> preserves last good image
  // and does NOT offer logo-only retry for deterministic validation errors.
  forceNextSaveStatus = 415;
  forceNextSaveCode = 'animated_image_not_allowed';
  await saveBtn.click();
  await expect(page.getByTestId('company-identity-save-error')).toContainText(ci.uploadAnimatedNotAllowed);
  await expect(page.getByTestId('company-logo-retry-upload-button')).toHaveCount(0);
  expect(company.logo_object_path).toBe(originalPath);

  // Simulate stale revision (409) on re-save -> refreshes company revision and offers inline retry.
  company.revision = 2;
  await saveBtn.click();
  await expect(page.getByTestId('company-identity-save-error')).toContainText(ci.conflictError);
  await expect(page.getByTestId('company-logo-retry-upload-button')).toBeVisible();
  expect(company.logo_object_path).toBe(originalPath);

  // Editing another job field hides the logo-only retry button so unsaved edits cannot be silently discarded.
  await notesField.fill('Temporary edit');
  await expect(page.getByTestId('company-logo-retry-upload-button')).toHaveCount(0);
  await notesField.fill(originalJobs[0].notes ?? '');
  await expect(page.getByTestId('company-logo-retry-upload-button')).toBeVisible();

  await page.getByTestId('company-logo-retry-upload-button').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Uploaded logo replaced old object, cleaned up old path, updated both linked cards, never touched jobs!
  expect(company.logo_mode).toBe('uploaded');
  expect(company.logo_object_path).not.toBe(originalPath);
  expect(deletedStoragePaths).toContain(originalPath);
  await expect(logos.first()).toHaveAttribute('data-company-logo-state', 'image');
  await expect(logos.nth(1)).toHaveAttribute('data-company-logo-state', 'image');
  expect(state.jobs).toEqual(originalJobs);
  expect(state.events).toEqual(originalEvents);
  expect(state.patchJobsCount).toBe(0);
  expect(state.postJobsCount).toBe(0);
  expect(outboundProviderUrls).toEqual([]);

  // 5. Cross-device fresh context reads the private uploaded logo (even with lookup off);
  //    cross-account fresh context cannot read Owner A's private object.
  const uploadedPath = company.logo_object_path as string;
  const uploadedBytes = state.logoStorageObjects[uploadedPath].body;

  const deviceCtx = await browser.newContext({ viewport: { width: 1280, height: 720 }, isMobile: false, hasTouch: false });
  try {
    const otherDevice = await deviceCtx.newPage();
    const otherState = await setupMockSupabase(otherDevice);
    await configureView(otherDevice, language, 'light');
    otherState.logoPreferenceRow = state.logoPreferenceRow;
    Object.assign(otherState.companies[0], { ...company });
    otherState.logoStorageObjects[uploadedPath] = { body: uploadedBytes, contentType: 'image/webp' };
    await otherDevice.goto('/');
    await expect(otherDevice.locator(`[data-company-id="${company.id}"] [data-testid="company-logo"]`).first())
      .toHaveAttribute('data-company-logo-state', 'image');

    // Cross-account context: pointing a foreign user at Owner A's object path is denied (404 -> monogram fallback).
    const foreignPage = await deviceCtx.newPage();
    const foreignState = await setupMockSupabase(foreignPage, {
      userId: '00000000-0000-4000-8000-000000000099',
    });
    await configureView(foreignPage, language, 'light');
    foreignState.logoStorageObjects[uploadedPath] = { body: uploadedBytes, contentType: 'image/webp' };
    // Simulate a foreign company referencing Owner A's path; mock storage checks owner match -> 404.
    foreignState.companies[0].user_id = state.userId;
    foreignState.companies[0].logo_object_path = uploadedPath;
    await foreignPage.goto('/');
    const foreignLogo = foreignPage.locator('[data-testid="company-logo"]').first();
    await expect(foreignLogo).toHaveAttribute('data-company-logo-state', 'monogram');
  } finally {
    await deviceCtx.close();
  }

  // 6. Restoring automatic mode clears the uploaded image, queues cleanup, and preserves confirmed website.
  await openEditor(page, company.id, language);
  await expect(page.getByTestId('company-logo-upload-meta')).toContainText(ci.sourceUploaded);
  await page.getByRole('button', { name: ci.restoreAutomatic }).click();
  await saveBtn.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(company.logo_mode).toBe('automatic');
  expect(company.website_domain).toBe('acme.com');
  expect(deletedStoragePaths).toContain(uploadedPath);
  expect(state.patchJobsCount).toBe(0);
  expect(outboundProviderUrls).toEqual([]);
});

test('new application saves job first, preserves job on upload failure, and inline logo-only retry succeeds without duplicate job or event (#123)', async ({ page, isMobile }) => {
  const language: Language = isMobile ? 'de' : 'en';
  const t = TRANSLATIONS[language];
  const ci = t.modal.companyIdentity;
  const state = await setupMockSupabase(page);
  await configureView(page, language, isMobile ? 'dark' : 'light');

  const pngBytes = await makePngBuffer('#9333ea', 64);
  let failFirstUpload = true;
  const uploadedCompanies: string[] = [];

  await page.route('**/api/company-logos/save', async (route) => {
    const req = route.request();
    const ct = req.headers()['content-type'] ?? '';
    const parsed = await new Response(req.postDataBuffer()!, { headers: { 'content-type': ct } }).formData();
    const companyId = String(parsed.get('companyId'));
    const jobId = String(parsed.get('jobId'));
    const expectedRevision = Number(parsed.get('expectedRevision'));

    if (failFirstUpload) {
      failFirstUpload = false;
      await route.fulfill({ status: 500, json: { code: 'storage_upload_failed' } });
      return;
    }

    const company = state.companies.find((c) => c.id === companyId);
    expect(company).toBeTruthy();
    expect(jobId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(expectedRevision).toBe(company!.revision);
    const objectPath = `${state.userId}/${companyId}/00000000-0000-4000-8000-000000000801.webp`;
    state.logoStorageObjects[objectPath] = { body: await makeWebpBuffer('#9333ea'), contentType: 'image/webp' };
    Object.assign(company!, {
      logo_mode: 'uploaded',
      logo_provider: null,
      logo_object_path: objectPath,
      logo_verified_at: null,
      revision: company!.revision + 1,
    });
    uploadedCompanies.push(companyId);
    await route.fulfill({ status: 200, json: { company } });
  });

  await page.goto('/');
  const initialJobCount = state.jobs.length;
  const initialEventCount = state.events.length;

  // Create a brand new Job Application with a staged custom logo.
  await page.getByRole('button', { name: t.board.addJob }).first().click();
  await page.locator('#job-company').fill('Studio Nord GmbH');
  await page.locator('#job-position').fill('Product Engineer');
  await page.getByTestId('company-identity-toggle').click();
  await page.getByTestId('company-logo-file-input').setInputFiles({
    name: 'studio-nord.png',
    mimeType: 'image/png',
    buffer: pngBytes,
  });
  await expect(page.getByTestId('company-logo-upload-meta')).toContainText(ci.sourceUploadedStaged);

  await page.locator('button[type="submit"][form="job-form"]').click();

  // First upload fails -> Job Application & its single creation event are preserved, inline retry appears.
  await expect(page.getByTestId('company-identity-save-error')).toContainText(ci.uploadFailedJobSaved);
  await expect(page.getByTestId('company-logo-retry-upload-button')).toBeVisible();
  expect(state.postJobsCount).toBe(1);
  expect(state.patchJobsCount).toBe(0);
  expect(state.jobs.length).toBe(initialJobCount + 1);
  expect(state.events.length).toBe(initialEventCount + 1);

  // Click inline logo-only retry -> succeeds without creating a duplicate job or second creation event!
  await page.getByTestId('company-logo-retry-upload-button').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(state.postJobsCount).toBe(1);
  expect(state.patchJobsCount).toBe(0);
  expect(state.jobs.length).toBe(initialJobCount + 1);
  expect(state.events.length).toBe(initialEventCount + 1);
  expect(uploadedCompanies).toHaveLength(1);

  const createdCompanyId = uploadedCompanies[0];
  const cardLogo = page.locator(`[data-company-id="${createdCompanyId}"] [data-testid="company-logo"]`).first();
  await expect(cardLogo).toHaveAttribute('data-company-logo-state', 'image');

  // A future Job Application for the same employer automatically inherits the uploaded logo!
  await page.getByRole('button', { name: t.board.addJob }).first().click();
  await page.locator('#job-company').fill('Studio Nord GmbH');
  await page.locator('#job-position').fill('Senior Product Engineer');
  await page.locator('button[type="submit"][form="job-form"]').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const allStudioLogos = page.locator(`[data-company-id="${createdCompanyId}"] [data-testid="company-logo"]`);
  await expect(allStudioLogos).toHaveCount(2);
  await expect(allStudioLogos.nth(0)).toHaveAttribute('data-company-logo-state', 'image');
  await expect(allStudioLogos.nth(1)).toHaveAttribute('data-company-logo-state', 'image');
});

test('staging a logo hides refresh/missing UI and failed website saves never offer logo-only retry (#123)', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Regression check runs once on desktop');
  const language: Language = 'en';
  const t = TRANSLATIONS[language];
  const ci = t.modal.companyIdentity;
  const state = await setupMockSupabase(page);
  await configureView(page, language, 'light');

  const company = state.companies[0];
  state.companyLogoStates.push({ company_id: company.id, outcome: 'missing', candidates: [] });
  state.failUpdateWebsiteCount = 1;

  await page.route('**/api/company-logos/resolve', async (route) => {
    await route.fulfill({ json: { outcome: 'missing', revision: company.revision } });
  });

  let uploadCalls = 0;
  await page.route('**/api/company-logos/save', async (route) => {
    uploadCalls += 1;
    const objectPath = `${state.userId}/${company.id}/00000000-0000-4000-8000-000000000809.webp`;
    state.logoStorageObjects[objectPath] = { body: await makeWebpBuffer('#0ea5e9'), contentType: 'image/webp' };
    Object.assign(company, {
      logo_mode: 'uploaded',
      logo_provider: null,
      logo_object_path: objectPath,
      logo_verified_at: null,
      revision: company.revision + 1,
    });
    await route.fulfill({ status: 200, json: { company } });
  });

  await page.goto('/');
  await openEditor(page, company.id, language);

  // Before staging: missing badge/banner and manual refresh button are visible.
  await expect(page.getByTestId('company-missing-badge')).toBeVisible();
  await expect(page.getByTestId('company-missing-banner')).toBeVisible();
  await expect(page.getByRole('button', { name: ci.refreshLogo })).toBeVisible();

  // Staging a custom logo hides missing badge/banner and manual refresh button.
  await page.getByTestId('company-logo-file-input').setInputFiles({
    name: 'custom.png',
    mimeType: 'image/png',
    buffer: await makePngBuffer('#0ea5e9', 48),
  });
  await expect(page.getByTestId('company-missing-badge')).toHaveCount(0);
  await expect(page.getByTestId('company-missing-banner')).toHaveCount(0);
  await expect(page.getByRole('button', { name: ci.refreshLogo })).toHaveCount(0);

  // Edit website too -> website RPC fails before upload -> logo-only retry must NOT appear!
  await page.getByTestId('company-website-input').fill('acme.com');
  await page.locator('button[type="submit"][form="job-form"]').click();
  await expect(page.getByTestId('company-identity-save-error')).toContainText(ci.saveIdentityOnlyError);
  await expect(page.getByTestId('company-logo-retry-upload-button')).toHaveCount(0);
  expect(uploadCalls).toBe(0);

  // Saving via the main Save button retries both website and logo upload cleanly.
  await page.locator('button[type="submit"][form="job-form"]').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(company.website_domain).toBe('acme.com');
  expect(company.logo_mode).toBe('uploaded');
  expect(uploadCalls).toBe(1);
});
