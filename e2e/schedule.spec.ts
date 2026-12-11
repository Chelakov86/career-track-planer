import { test, expect, Page } from '@playwright/test';
import fs from 'fs/promises';
import { DE, EN, navigateTo } from './helpers';

const toggleLanguage = async (page: Page, isMobile: boolean, target: 'en' | 'de') => {
    if (isMobile) {
        const header = page.locator('header');
        await header.getByRole('button', { name: /^(Sprache|Language):/ }).click();
    } else {
        await page.locator('aside').getByRole('button', { name: target.toUpperCase(), exact: true }).click();
    }
};

test.describe('Schedule View', () => {
    test.beforeEach(async ({ page }) => {
        await navigateTo(page, '/schedule');
    });

    test('should display schedule page title and subtitle', async ({ page }) => {
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible({ timeout: 10000 });
        await expect(page.locator('h1')).toHaveCount(1);
        await expect(page.getByText(DE.schedule.subtitle)).toBeVisible();
    });

    test('should display schedule blocks with time ranges', async ({ page }) => {
        // Schedule has blocks from 09:00 to 15:00
        await expect(page.getByText('09:00 - 10:00')).toBeVisible({ timeout: 10000 });
        await expect(page.getByText('10:00 - 12:00')).toBeVisible();
        await expect(page.getByText('12:00 - 13:00')).toBeVisible();
        await expect(page.getByText('13:00 - 14:00')).toBeVisible();
        await expect(page.getByText('14:00 - 15:00')).toBeVisible();
    });

    test('should display schedule block titles', async ({ page }) => {
        // German block titles
        await expect(page.getByText('Recherche & Screening')).toBeVisible({ timeout: 10000 });
        await expect(page.getByText('Fokusarbeit: Bewerbungen')).toBeVisible();
        await expect(page.getByText('Mittagspause')).toBeVisible();
        await expect(page.getByText('Weiterbildung (Hard Skills)')).toBeVisible();
        await expect(page.getByText('Netzwerken & Admin')).toBeVisible();
    });

    test('should display category badges', async ({ page }) => {
        // Category badges use the translated German category names
        // These appear as small badges on each block
        await expect(page.getByText('Recherche').first()).toBeVisible({ timeout: 10000 });
        await expect(page.getByText('Fokusarbeit').first()).toBeVisible();
        await expect(page.getByText('Pause').first()).toBeVisible();
        await expect(page.getByText('Lernen').first()).toBeVisible();
        await expect(page.getByText('Netzwerken').first()).toBeVisible();
    });

    test('should have export calendar button', async ({ page }) => {
        await expect(page.getByRole('button', { name: /exportieren/i })).toBeVisible({ timeout: 10000 });
    });

    test('should have action buttons on schedule blocks', async ({ page }) => {
        // "Kalender" buttons for adding to calendar
        const calButtons = page.getByRole('button', { name: DE.schedule.addToCal });
        await expect(calButtons.first()).toBeVisible({ timeout: 10000 });
        expect(await calButtons.count()).toBeGreaterThanOrEqual(4);
    });

    test('should have focus buttons on non-Break blocks', async ({ page }) => {
        // "Fokus starten" appears on non-Break blocks (4 out of 5)
        const focusButtons = page.getByRole('button', { name: DE.schedule.getFocus });
        await expect(focusButtons.first()).toBeVisible({ timeout: 10000 });
        expect(await focusButtons.count()).toBe(4);
    });

    test('should use accessible dark-mode foreground blue on focus buttons and category pills', async ({ page }) => {
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(page.locator('html')).toHaveClass(/dark/);

        const focusButton = page.getByRole('button', { name: DE.schedule.getFocus }).first();
        await expect(focusButton).toHaveCSS('color', 'rgb(96, 165, 250)');

        const researchPill = page.getByText('Recherche', { exact: true }).first();
        await expect(researchPill).toHaveCSS('color', 'rgb(96, 165, 250)');
    });

    test('should not persist AI Coach errors and should allow dismissing error banners', async ({ page }) => {
        await page.route('**/api/gemini', async route => {
            await route.fulfill({
                status: 500,
                contentType: 'application/json',
                body: JSON.stringify({ error: 'Upstream failure' }),
            });
        });

        await page.getByRole('button', { name: DE.schedule.getFocus }).first().click();

        const alert = page.getByRole('alert');
        await expect(alert).toBeVisible({ timeout: 5000 });
        await expect(alert).toContainText(DE.schedule.coachAdviceFailed);

        // Error state must never be persisted to localStorage
        const storedAfterError = await page.evaluate(() => localStorage.getItem('careertrack.advice.de'));
        expect(storedAfterError).toBeNull();

        // Dismissing removes the alert
        await alert.getByRole('button', { name: DE.schedule.dismissAdvice }).click();
        await expect(alert).toHaveCount(0);

        // Trigger error again and reload without dismissing: alert must not reappear
        await page.getByRole('button', { name: DE.schedule.getFocus }).first().click();
        await expect(alert).toBeVisible({ timeout: 5000 });

        await page.reload();
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible({ timeout: 10000 });
        await expect(page.getByRole('alert')).toHaveCount(0);
    });

    test('should strip legacy persisted error entries on load and allow dismissing advice', async ({ page }) => {
        await page.evaluate(() => {
            const now = new Date();
            const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            localStorage.setItem(
                'careertrack.advice.de',
                JSON.stringify({
                    date: localDate,
                    advice: {
                        '1': { text: '', error: true },
                        '2': { text: 'Vorhandener gültiger Ratschlag', error: false },
                    },
                })
            );
        });

        await page.reload();
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible({ timeout: 10000 });

        await expect(page.getByRole('alert')).toHaveCount(0);
        await expect(page.getByText('Vorhandener gültiger Ratschlag')).toBeVisible();

        const cleanedStorage = await page.evaluate(() => {
            const raw = localStorage.getItem('careertrack.advice.de');
            return raw ? JSON.parse(raw) : null;
        });
        expect(cleanedStorage?.advice).toEqual({
            '2': { text: 'Vorhandener gültiger Ratschlag', error: false },
        });

        // Dismiss the valid advice banner and verify persistence across reload
        await page.getByRole('button', { name: DE.schedule.dismissAdvice }).click();
        await expect(page.getByText('Vorhandener gültiger Ratschlag')).toHaveCount(0);
        expect(await page.evaluate(() => localStorage.getItem('careertrack.advice.de'))).toBeNull();

        await page.reload();
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible({ timeout: 10000 });
        await expect(page.getByText('Vorhandener gültiger Ratschlag')).toHaveCount(0);
    });

    test('should sync advice on language switch and ignore stale in-flight responses', async ({ page, isMobile }) => {
        await page.evaluate(() => {
            const now = new Date();
            const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
            localStorage.setItem(
                'careertrack.advice.de',
                JSON.stringify({
                    date: localDate,
                    advice: { '1': { text: 'Deutscher Fokus-Tipp', error: false } },
                })
            );
            localStorage.setItem(
                'careertrack.advice.en',
                JSON.stringify({
                    date: localDate,
                    advice: { '1': { text: 'English focus tip', error: false } },
                })
            );
        });

        await page.reload();
        await expect(page.getByText('Deutscher Fokus-Tipp')).toBeVisible({ timeout: 10000 });
        await expect(page.getByText('English focus tip')).toHaveCount(0);

        // Switch DE -> EN: cached English advice replaces German advice
        await toggleLanguage(page, isMobile, 'en');
        await expect(page.getByRole('heading', { level: 1, name: EN.schedule.title })).toBeVisible();
        await expect(page.getByText('English focus tip')).toBeVisible();
        await expect(page.getByText('Deutscher Fokus-Tipp')).toHaveCount(0);

        // Start an in-flight EN request, switch back to DE before it resolves, then resolve it
        let resolveRequest!: () => void;
        const requestStarted = new Promise<void>(resolve => {
            void page.route('**/api/gemini', async route => {
                resolve();
                await new Promise<void>(done => {
                    resolveRequest = done;
                });
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ text: 'Stale English advice' }),
                });
            });
        });

        await page.getByRole('button', { name: EN.schedule.getFocus }).nth(1).click();
        await requestStarted;

        await toggleLanguage(page, isMobile, 'de');
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible();
        await expect(page.getByText('Deutscher Fokus-Tipp')).toBeVisible();

        resolveRequest();
        await page.waitForTimeout(300);

        await expect(page.getByText('Stale English advice')).toHaveCount(0);
        const deStored = await page.evaluate(() => localStorage.getItem('careertrack.advice.de'));
        expect(deStored).not.toContain('Stale English advice');
        const enStored = await page.evaluate(() => localStorage.getItem('careertrack.advice.en'));
        expect(enStored).not.toContain('Stale English advice');
    });

    test('should keep showing generated advice when localStorage writes throw', async ({ page }) => {
        const pageErrors: string[] = [];
        page.on('pageerror', err => pageErrors.push(err.message));

        await page.evaluate(() => {
            const originalSetItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function(key: string, value: string) {
                if (key.startsWith('careertrack.advice.')) {
                    throw new DOMException('Storage full', 'QuotaExceededError');
                }
                return originalSetItem.call(this, key, value);
            };
        });

        await page.route('**/api/gemini', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ text: 'Ratschlag trotz vollem Speicher' }),
            });
        });

        await page.getByRole('button', { name: DE.schedule.getFocus }).first().click();
        await expect(page.getByText('Ratschlag trotz vollem Speicher')).toBeVisible({ timeout: 5000 });
        expect(pageErrors).toEqual([]);
    });
});

test.describe('Schedule View - Local date and object URL cleanup (Europe/Berlin midnight)', () => {
    test.use({ timezoneId: 'Europe/Berlin' });

    test('should use local date for .ics export, Google Calendar, and advice cache, and revoke blob URL', async ({ page }) => {
        await page.addInitScript(() => {
            const created: string[] = [];
            const revoked: string[] = [];
            (window as unknown as { __blobUrls: { created: string[]; revoked: string[] } }).__blobUrls = {
                created,
                revoked,
            };

            const originalCreate = URL.createObjectURL.bind(URL);
            const originalRevoke = URL.revokeObjectURL.bind(URL);

            URL.createObjectURL = ((obj: Blob | MediaSource) => {
                const url = originalCreate(obj);
                created.push(url);
                return url;
            }) as typeof URL.createObjectURL;

            URL.revokeObjectURL = ((url: string) => {
                revoked.push(url);
                return originalRevoke(url);
            }) as typeof URL.revokeObjectURL;

            const openedUrls: string[] = [];
            (window as unknown as { __openedUrls: string[] }).__openedUrls = openedUrls;
            window.open = ((url?: string | URL) => {
                if (url) openedUrls.push(String(url));
                return null;
            }) as typeof window.open;
        });

        await navigateTo(page, '/schedule');
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible({ timeout: 10000 });

        // 2026-12-11T23:30:00Z is 2026-12-12 00:30 in Europe/Berlin (UTC+1)
        await page.clock.setFixedTime(new Date('2026-12-11T23:30:00.000Z'));

        // 1. Export .ics and verify filename, local DTSTART/DTEND, and URL.revokeObjectURL
        const downloadPromise = page.waitForEvent('download');
        await page.getByRole('button', { name: DE.schedule.export }).click();
        const download = await downloadPromise;

        expect(download.suggestedFilename()).toBe('career_track_2026-12-12.ics');
        const downloadPath = await download.path();
        expect(downloadPath).toBeTruthy();
        const icsContent = await fs.readFile(downloadPath!, 'utf-8');
        expect(icsContent).toContain('DTSTART:20261212T090000');
        expect(icsContent).toContain('DTEND:20261212T100000');
        expect(icsContent).not.toContain('20261211T');

        const blobTracking = await page.evaluate(
            () => (window as unknown as { __blobUrls: { created: string[]; revoked: string[] } }).__blobUrls
        );
        expect(blobTracking.created.length).toBe(1);
        expect(blobTracking.revoked).toEqual(blobTracking.created);

        // 2. Verify Google Calendar uses matching local date 20261212
        await page.getByRole('button', { name: DE.schedule.addToCal }).first().click();
        const openedUrls = await page.evaluate(() => (window as unknown as { __openedUrls: string[] }).__openedUrls);
        expect(openedUrls.length).toBe(1);
        expect(openedUrls[0]).toContain('dates=20261212T090000%2F20261212T100000');

        // 3. Verify daily advice cache stores local date 2026-12-12
        await page.route('**/api/gemini', async route => {
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({ text: 'Mitternachts-Tipp' }),
            });
        });

        await page.getByRole('button', { name: DE.schedule.getFocus }).first().click();
        await expect(page.getByText('Mitternachts-Tipp')).toBeVisible({ timeout: 5000 });

        const stored = await page.evaluate(() => {
            const raw = localStorage.getItem('careertrack.advice.de');
            return raw ? JSON.parse(raw) : null;
        });
        expect(stored?.date).toBe('2026-12-12');
    });
});
