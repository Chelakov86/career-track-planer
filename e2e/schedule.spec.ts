import { test, expect } from '@playwright/test';
import fs from 'fs/promises';
import { DE, EN, navigateTo, selectLanguage } from './helpers';
import { setupMockSupabase } from './mockSupabase';
import { TRANSLATIONS } from '../src/constants';
import { getScheduleProgressStorageKey } from '../src/lib/schedule';

test.describe('Schedule View', () => {
    test.beforeEach(async ({ page }) => {
        await navigateTo(page, '/schedule');
    });

    test('should display schedule page title, subtitle and centered max-w-3xl container', async ({ page }) => {
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible({ timeout: 10000 });
        await expect(page.locator('h1')).toHaveCount(1);
        await expect(page.getByText(DE.schedule.subtitle)).toBeVisible();
        await expect(page.locator('main .max-w-3xl.mx-auto')).toHaveCount(1);
    });

    test('should display schedule blocks with time ranges', async ({ page }) => {
        await expect(page.getByText('09:00 - 10:00')).toBeVisible({ timeout: 10000 });
        await expect(page.getByText('10:00 - 12:00')).toBeVisible();
        await expect(page.getByText('12:00 - 13:00')).toBeVisible();
        await expect(page.getByText('13:00 - 14:00')).toBeVisible();
        await expect(page.getByText('14:00 - 15:00')).toBeVisible();
    });

    test('should display schedule block titles', async ({ page }) => {
        await expect(page.getByText('Recherche & Screening')).toBeVisible({ timeout: 10000 });
        await expect(page.getByText('Fokusarbeit: Bewerbungen')).toBeVisible();
        await expect(page.getByText('Mittagspause')).toBeVisible();
        await expect(page.getByText('Weiterbildung (Hard Skills)')).toBeVisible();
        await expect(page.getByText('Netzwerken & Admin')).toBeVisible();
    });

    test('should display category badges using DESIGN.md palette without orange pill', async ({ page }) => {
        await expect(page.getByText('Recherche', { exact: true }).first()).toBeVisible({ timeout: 10000 });
        const deepWorkPill = page.getByText('Fokusarbeit', { exact: true }).first();
        await expect(deepWorkPill).toBeVisible();
        await expect(deepWorkPill).toHaveClass(/amber/);
        await expect(deepWorkPill).not.toHaveClass(/orange/);
        await expect(page.getByText('Pause', { exact: true }).first()).toBeVisible();
        await expect(page.getByText('Lernen', { exact: true }).first()).toBeVisible();
        await expect(page.getByText('Netzwerken', { exact: true }).first()).toBeVisible();
    });

    test('should have export calendar button', async ({ page }) => {
        await expect(page.getByRole('button', { name: /exportieren/i })).toBeVisible({ timeout: 10000 });
    });

    test('should have action buttons on schedule blocks', async ({ page }) => {
        const calButtons = page.getByRole('button', { name: DE.schedule.addToCal });
        await expect(calButtons.first()).toBeVisible({ timeout: 10000 });
        expect(await calButtons.count()).toBe(5);
    });

    test('should have AI Coach buttons on non-Break blocks and not old Start Focus labels', async ({ page }) => {
        const aiCoachButtons = page.getByRole('button', { name: DE.schedule.aiCoach });
        await expect(aiCoachButtons.first()).toBeVisible({ timeout: 10000 });
        expect(await aiCoachButtons.count()).toBe(4);
        await expect(page.getByRole('button', { name: 'Fokus starten' })).toHaveCount(0);

        await selectLanguage(page, 'en');
        const enAiCoachButtons = page.getByRole('button', { name: EN.schedule.aiCoach });
        await expect(enAiCoachButtons.first()).toBeVisible();
        expect(await enAiCoachButtons.count()).toBe(4);
        await expect(page.getByRole('button', { name: 'Get Focus' })).toHaveCount(0);
    });

    test('should use accessible dark-mode foreground blue on AI Coach buttons and DESIGN.md colors on pills', async ({ page }) => {
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(page.locator('html')).toHaveClass(/dark/);

        const aiCoachButton = page.getByRole('button', { name: DE.schedule.aiCoach }).first();
        await expect(aiCoachButton).toHaveCSS('color', 'rgb(96, 165, 250)');

        const deepWorkPill = page.getByText('Fokusarbeit', { exact: true }).first();
        await expect(deepWorkPill).toHaveCSS('color', 'rgb(252, 211, 77)');
    });

    test('should keep centered max-w-3xl layout without horizontal overflow across desktop, tablet and mobile viewports in light and dark mode', async ({ page }) => {
        const consoleErrors: string[] = [];
        const pageErrors: string[] = [];
        page.on('console', msg => {
            if (msg.type() === 'error') consoleErrors.push(msg.text());
        });
        page.on('pageerror', err => pageErrors.push(err.message));

        const viewports = [
            { width: 1440, height: 900 },
            { width: 1280, height: 720 },
            { width: 768, height: 1024 },
            { width: 390, height: 844 },
            { width: 360, height: 800 },
        ];

        for (const colorScheme of ['light', 'dark'] as const) {
            await page.emulateMedia({ colorScheme });
            for (const viewport of viewports) {
                await page.setViewportSize(viewport);
                const metrics = await page.evaluate(() => {
                    const main = document.querySelector('main');
                    const container = document.querySelector('main .max-w-3xl.mx-auto');
                    return {
                        docOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                        mainOverflow: main ? main.scrollWidth > main.clientWidth : false,
                        containerWidth: container ? container.getBoundingClientRect().width : 0,
                    };
                });
                expect(metrics.docOverflow, `doc overflow at ${viewport.width}x${viewport.height} (${colorScheme})`).toBe(false);
                expect(metrics.mainOverflow, `main overflow at ${viewport.width}x${viewport.height} (${colorScheme})`).toBe(false);
                if (viewport.width >= 1280) {
                    expect(metrics.containerWidth).toBeLessThanOrEqual(770);
                    expect(metrics.containerWidth).toBeGreaterThan(600);
                }
            }
        }

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
    });

    test('should not persist AI Coach errors and should allow dismissing error banners', async ({ page }) => {
        await page.route('**/api/gemini', async route => {
            await route.fulfill({
                status: 500,
                contentType: 'application/json',
                body: JSON.stringify({ error: 'Upstream failure' }),
            });
        });

        await page.getByRole('button', { name: DE.schedule.aiCoach }).first().click();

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
        await page.getByRole('button', { name: DE.schedule.aiCoach }).first().click();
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

    test('should sync advice on language switch and ignore stale in-flight responses', async ({ page }) => {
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
        await selectLanguage(page, 'en');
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

        await page.getByRole('button', { name: EN.schedule.aiCoach }).nth(1).click();
        await requestStarted;

        await selectLanguage(page, 'de');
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

        await page.getByRole('button', { name: DE.schedule.aiCoach }).first().click();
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

        await page.getByRole('button', { name: DE.schedule.aiCoach }).first().click();
        await expect(page.getByText('Mitternachts-Tipp')).toBeVisible({ timeout: 5000 });

        const stored = await page.evaluate(() => {
            const raw = localStorage.getItem('careertrack.advice.de');
            return raw ? JSON.parse(raw) : null;
        });
        expect(stored?.date).toBe('2026-12-12');
    });
});

test.describe('Schedule View - Daily progress, live clock, interviews & storage resilience', () => {
    test.use({
        storageState: { cookies: [], origins: [] },
        timezoneId: 'Europe/Berlin',
    });

    test('highlights active local block at start inclusive / end exclusive, ticks without reload, and refreshes on tab return', async ({ page }) => {
        const startTime = new Date('2026-12-12T08:59:30+01:00');
        await page.clock.install({ time: startTime });
        await page.clock.pauseAt(startTime);
        await setupMockSupabase(page, { nowMs: startTime.getTime() });

        await page.goto('/schedule');
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible();

        // 08:59:30 -> before first block
        await expect(page.locator('[aria-current="time"]')).toHaveCount(0);
        await expect(page.getByTestId('active-block-badge')).toHaveCount(0);

        // Advance 29s to 08:59:59 -> still before first block
        await page.clock.runFor(29_000);
        await expect(page.locator('[aria-current="time"]')).toHaveCount(0);

        // Advance 1s to 09:00:00 (start inclusive) -> block 1 active without reload
        await page.clock.runFor(1_000);
        await expect(page.getByTestId('schedule-block-1')).toHaveAttribute('aria-current', 'time');
        await expect(page.getByTestId('schedule-block-1')).toHaveAttribute('data-active', 'true');
        await expect(page.getByTestId('schedule-block-1').getByTestId('active-block-badge')).toHaveText(DE.schedule.nowBadge);
        await expect(page.locator('[aria-current="time"]')).toHaveCount(1);

        // Advance 59m59s to 09:59:59 -> block 1 still active
        await page.clock.fastForward(59 * 60 * 1000 + 59 * 1000);
        await expect(page.getByTestId('schedule-block-1')).toHaveAttribute('aria-current', 'time');

        // Advance 1s to 10:00:00 (end exclusive for block 1, start inclusive for block 2)
        await page.clock.runFor(1_000);
        await expect(page.getByTestId('schedule-block-1')).not.toHaveAttribute('aria-current', 'time');
        await expect(page.getByTestId('schedule-block-2')).toHaveAttribute('aria-current', 'time');

        // Jump to 12:30:00 (Lunch Break) while hidden, then return to tab via visibilitychange
        await page.clock.setFixedTime(new Date('2026-12-12T12:30:00+01:00'));
        await page.evaluate(() => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await expect(page.getByTestId('schedule-block-3')).toHaveAttribute('aria-current', 'time');
        await expect(page.getByTestId('schedule-block-2')).not.toHaveAttribute('aria-current', 'time');

        // Jump to 15:00:00 (end exclusive for block 5) and return to tab -> no active block
        await page.clock.setFixedTime(new Date('2026-12-12T15:00:00+01:00'));
        await page.evaluate(() => {
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await expect(page.locator('[aria-current="time"]')).toHaveCount(0);
    });

    test('tracks manual checkboxes for all 5 blocks including lunch, persists across reloads & language switches, resets at midnight and isolates accounts', async ({ page }) => {
        const startTime = new Date('2026-12-12T23:59:30+01:00');
        await page.clock.install({ time: startTime });
        const userAId = '00000000-0000-4000-8000-0000000000a1';
        const userBId = '00000000-0000-4000-8000-0000000000b2';
        await setupMockSupabase(page, { userId: userAId, email: 'user-a@example.invalid', nowMs: startTime.getTime() });

        await page.goto('/schedule');
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible();

        const checkboxes = page.getByRole('checkbox');
        await expect(checkboxes).toHaveCount(5);

        const progressbar = page.getByRole('progressbar', { name: TRANSLATIONS.de.schedule.progressAriaLabel });
        await expect(progressbar).toHaveAttribute('aria-valuenow', '0');
        await expect(progressbar).toHaveAttribute('aria-valuemax', '5');
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('0/5 Blöcke erledigt');

        // Toggle block 1 via click and block 3 (Lunch Break) via keyboard Space
        const block1Check = page.getByTestId('schedule-block-1').getByRole('checkbox');
        const lunchCheck = page.getByTestId('schedule-block-3').getByRole('checkbox');
        await block1Check.click();
        await lunchCheck.focus();
        await page.keyboard.press('Space');

        await expect(block1Check).toBeChecked();
        await expect(lunchCheck).toBeChecked();
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('2/5 Blöcke erledigt');
        await expect(progressbar).toHaveAttribute('aria-valuenow', '2');

        // Persisted under userA key with local date and stable block IDs
        const storedA = await page.evaluate(
            key => localStorage.getItem(key),
            getScheduleProgressStorageKey(userAId)
        );
        expect(JSON.parse(storedA!)).toEqual({
            date: '2026-12-12',
            completedBlockIds: ['1', '3'],
        });

        // Switch language DE -> EN: progress and checkmarks stay intact
        await selectLanguage(page, 'en');
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('2/5 blocks done');
        await expect(page.getByTestId('schedule-block-1').getByRole('checkbox')).toBeChecked();
        await expect(page.getByTestId('schedule-block-3').getByRole('checkbox')).toBeChecked();

        // Reload: progress persists
        await page.reload();
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('2/5 blocks done');
        await expect(page.getByTestId('schedule-block-1').getByRole('checkbox')).toBeChecked();
        await expect(page.getByTestId('schedule-block-3').getByRole('checkbox')).toBeChecked();

        // Switch authenticated account to user B (same browser localStorage) -> isolated progress starts at 0/5
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await setupMockSupabase(page, { userId: userBId, email: 'user-b@example.invalid', nowMs: startTime.getTime() });
        await page.reload();
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('0/5 blocks done');
        await expect(page.getByTestId('schedule-block-1').getByRole('checkbox')).not.toBeChecked();

        // Switch back to user A -> user A's 2/5 progress is still intact
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await setupMockSupabase(page, { userId: userAId, email: 'user-a@example.invalid', nowMs: startTime.getTime() });
        await page.reload();
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('2/5 blocks done');

        // Cross local midnight (23:59:30 -> 00:00:05) without reload -> daily progress resets to 0/5
        await page.clock.runFor(35_000);
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('0/5 blocks done');
        await expect(page.getByTestId('schedule-block-1').getByRole('checkbox')).not.toBeChecked();
        await expect(page.getByTestId('schedule-block-3').getByRole('checkbox')).not.toBeChecked();
    });

    test('handles corrupt storage, inaccessible reads, and failed writes gracefully', async ({ page }) => {
        const pageErrors: string[] = [];
        page.on('pageerror', err => pageErrors.push(err.message));

        const now = new Date('2026-12-12T10:30:00+01:00');
        await page.clock.install({ time: now });
        const state = await setupMockSupabase(page, { nowMs: now.getTime() });
        const progressKey = getScheduleProgressStorageKey(state.userId);

        // 1. Corrupt JSON in storage must fall back cleanly to 0/5
        await page.addInitScript(key => {
            localStorage.setItem(key, '{corrupt-json');
        }, progressKey);

        await page.goto('/schedule');
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('0/5 Blöcke erledigt');
        expect(pageErrors).toEqual([]);

        // 2. Failed write updates UI in memory and displays dismissible warning without throwing
        await page.evaluate(key => {
            const originalSetItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function(k: string, value: string) {
                if (k === key) {
                    throw new DOMException('Quota exceeded', 'QuotaExceededError');
                }
                return originalSetItem.call(this, k, value);
            };
        }, progressKey);

        await page.getByTestId('schedule-block-1').getByRole('checkbox').click();
        await expect(page.getByTestId('schedule-block-1').getByRole('checkbox')).toBeChecked();
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('1/5 Blöcke erledigt');

        const warning = page.getByTestId('schedule-progress-warning');
        await expect(warning).toBeVisible();
        await expect(warning).toContainText(TRANSLATIONS.de.schedule.progressSaveWarning);
        await warning.getByRole('button', { name: TRANSLATIONS.de.schedule.dismissWarning }).click();
        await expect(warning).toHaveCount(0);
        expect(pageErrors).toEqual([]);

        // 3. Inaccessible storage on read falls back cleanly to 0/5
        await page.addInitScript(key => {
            const originalGetItem = Storage.prototype.getItem;
            Storage.prototype.getItem = function(k: string) {
                if (k === key) {
                    throw new DOMException('Access denied', 'SecurityError');
                }
                return originalGetItem.call(this, k);
            };
        }, progressKey);

        await page.reload();
        await expect(page.getByTestId('schedule-progress-count')).toHaveText('0/5 Blöcke erledigt');
        expect(pageErrors).toEqual([]);
    });

    test('renders today scheduled interviews in time order, separates untimed, indicates overlaps, opens read-only JobModal with focus restoration, guards Join links, and excludes interviews from .ics export', async ({ page }) => {
        const now = new Date('2026-12-12T10:30:00+01:00');
        await page.clock.install({ time: now });
        const state = await setupMockSupabase(page, { nowMs: now.getTime() });
        const today = '2026-12-12';

        state.jobs = [
            {
                id: 'job-alpha',
                user_id: state.userId,
                company: 'Alpha Systems',
                position: 'Staff Frontend Engineer',
                location: 'Berlin',
                status: 'INTERVIEW',
                date_added: '2026-12-01',
                last_updated: today,
                updated_at: `${today}T08:00:00Z`,
                notes: 'Prepare architecture questions',
                salary: '95k',
                link: 'https://alpha.example/jobs/1',
            },
            {
                id: 'job-beta',
                user_id: state.userId,
                company: 'Beta Cloud',
                position: 'Platform Engineer',
                location: 'Remote',
                status: 'INTERVIEW',
                date_added: '2026-12-02',
                last_updated: today,
                updated_at: `${today}T08:30:00Z`,
                notes: 'System design round',
                salary: '90k',
                link: null,
            },
        ];

        state.rounds = [
            // Late timed round (imported from Google Calendar, valid https link, overlaps blocks 4 & 5)
            {
                id: 'round-late',
                job_id: 'job-beta',
                user_id: state.userId,
                round_name: 'System Design',
                interview_date: today,
                start_time: '13:30:00',
                end_time: '14:30:00',
                status: 'scheduled',
                notes: 'Imported from GCal',
                meeting_link: 'https://meet.google.com/valid-room',
                source_provider: 'google_calendar',
                source_event_id: 'gcal-evt-1',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            },
            // Early timed round (unsafe javascript: link -> NO Join link, overlaps blocks 1 & 2)
            {
                id: 'round-early',
                job_id: 'job-alpha',
                user_id: state.userId,
                round_name: 'Hiring Manager Chat',
                interview_date: today,
                start_time: '09:30:00',
                end_time: '10:30:00',
                status: 'scheduled',
                notes: 'Intro call',
                meeting_link: 'javascript:alert(1)',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            },
            // Untimed round with valid http link
            {
                id: 'round-untimed-valid',
                job_id: 'job-alpha',
                user_id: state.userId,
                round_name: 'Recruiter Follow-up',
                interview_date: today,
                start_time: null,
                end_time: null,
                status: 'scheduled',
                notes: 'Flexible time',
                meeting_link: 'http://localhost:8080/call',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            },
            // Untimed round with non-HTTP(S) link -> NO Join link
            {
                id: 'round-untimed-invalid',
                job_id: 'job-beta',
                user_id: state.userId,
                round_name: 'Culture Chat',
                interview_date: today,
                start_time: null,
                end_time: null,
                status: 'scheduled',
                notes: '',
                meeting_link: 'meet.google.com/missing-protocol',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            },
            // Non-qualifying rounds (must NOT appear)
            {
                id: 'round-completed',
                job_id: 'job-alpha',
                user_id: state.userId,
                round_name: 'Completed Screen',
                interview_date: today,
                start_time: '08:00:00',
                end_time: '08:30:00',
                status: 'completed',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            },
            {
                id: 'round-feedback',
                job_id: 'job-beta',
                user_id: state.userId,
                round_name: 'Feedback Round',
                interview_date: today,
                start_time: '12:15:00',
                end_time: '12:45:00',
                status: 'awaiting_feedback',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            },
            {
                id: 'round-tomorrow',
                job_id: 'job-alpha',
                user_id: state.userId,
                round_name: 'Tomorrow Final',
                interview_date: '2026-12-13',
                start_time: '10:00:00',
                end_time: '11:00:00',
                status: 'scheduled',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            },
        ];

        await page.goto('/schedule');
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible();

        // Timed interviews appear in ascending time order
        const timedList = page.getByTestId('scheduled-interviews-timed');
        const timedItems = timedList.locator('li');
        await expect(timedItems).toHaveCount(2);
        await expect(timedItems.nth(0)).toContainText('09:30 – 10:30');
        await expect(timedItems.nth(0)).toContainText('Alpha Systems');
        await expect(timedItems.nth(0)).toContainText('Staff Frontend Engineer');
        await expect(timedItems.nth(1)).toContainText('13:30 – 14:30');
        await expect(timedItems.nth(1)).toContainText('Beta Cloud');
        await expect(timedItems.nth(1)).toContainText('Platform Engineer');

        // Untimed interviews appear in a separate section without overlap badges
        const untimedSection = page.getByTestId('scheduled-interviews-untimed-section');
        await expect(untimedSection).toBeVisible();
        await expect(untimedSection).toContainText(DE.schedule.untimedInterviews);
        const untimedItems = page.getByTestId('scheduled-interviews-untimed').locator('li');
        await expect(untimedItems).toHaveCount(2);
        await expect(untimedItems.nth(0)).toContainText('Alpha Systems');
        await expect(untimedItems.nth(1)).toContainText('Beta Cloud');
        await expect(untimedSection.locator('[data-testid^="interview-overlap-"]')).toHaveCount(0);

        // Excluded rounds never render
        await expect(page.getByText('Completed Screen')).toHaveCount(0);
        await expect(page.getByText('Feedback Round')).toHaveCount(0);
        await expect(page.getByText('Tomorrow Final')).toHaveCount(0);

        // Join link rendered ONLY for valid http/https links
        await expect(page.getByTestId('scheduled-interview-round-early').getByRole('link', { name: DE.schedule.joinMeeting })).toHaveCount(0);
        await expect(page.getByTestId('scheduled-interview-round-untimed-invalid').getByRole('link', { name: DE.schedule.joinMeeting })).toHaveCount(0);

        const validHttpsJoin = page.getByTestId('scheduled-interview-round-late').getByRole('link', { name: DE.schedule.joinMeeting });
        await expect(validHttpsJoin).toHaveAttribute('href', 'https://meet.google.com/valid-room');
        await expect(validHttpsJoin).toHaveAttribute('rel', /noopener/);

        const validHttpJoin = page.getByTestId('scheduled-interview-round-untimed-valid').getByRole('link', { name: DE.schedule.joinMeeting });
        await expect(validHttpJoin).toHaveAttribute('href', 'http://localhost:8080/call');

        // Overlaps indicated on interviews AND on routine blocks without altering routine times
        await expect(page.getByTestId('interview-overlap-round-early')).toContainText('09:00–10:00');
        await expect(page.getByTestId('interview-overlap-round-early')).toContainText('10:00–12:00');
        await expect(page.getByTestId('block-overlap-badge-1')).toBeVisible();
        await expect(page.getByTestId('block-overlap-badge-2')).toBeVisible();
        await expect(page.getByTestId('block-overlap-badge-3')).toHaveCount(0);
        await expect(page.getByTestId('block-overlap-badge-4')).toBeVisible();
        await expect(page.getByTestId('block-overlap-badge-5')).toBeVisible();

        // Routine blocks remain completely intact and unmodified
        await expect(page.getByTestId('schedule-block-1')).toContainText('09:00 - 10:00');
        await expect(page.getByTestId('schedule-block-2')).toContainText('10:00 - 12:00');
        await expect(page.getByTestId('schedule-block-3')).toContainText('12:00 - 13:00');
        await expect(page.getByTestId('schedule-block-4')).toContainText('13:00 - 14:00');
        await expect(page.getByTestId('schedule-block-5')).toContainText('14:00 - 15:00');

        // Read-only JobModal via keyboard Enter + focus restoration on Escape
        const detailsBtn = page.getByTestId('scheduled-interview-round-early').getByRole('button', { name: DE.schedule.viewDetails });
        await detailsBtn.focus();
        await page.keyboard.press('Enter');

        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('Alpha Systems');
        await expect(dialog).toContainText('Staff Frontend Engineer');
        await expect(dialog).toContainText('Prepare architecture questions');
        await expect(dialog.getByRole('textbox')).toHaveCount(0);
        await expect(dialog.getByRole('button', { name: DE.board.edit })).toHaveCount(0);

        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(detailsBtn).toBeFocused();

        // Routine .ics export MUST NOT duplicate imported or scheduled interview rounds
        const downloadPromise = page.waitForEvent('download');
        await page.getByRole('button', { name: DE.schedule.export }).click();
        const download = await downloadPromise;
        const icsPath = await download.path();
        const icsContent = await fs.readFile(icsPath!, 'utf-8');
        const veventCount = (icsContent.match(/BEGIN:VEVENT/g) ?? []).length;
        expect(veventCount).toBe(5);
        expect(icsContent).not.toContain('Alpha Systems');
        expect(icsContent).not.toContain('Beta Cloud');
        expect(icsContent).not.toContain('System Design');
    });

    test('distinguishes loading, error with retry, and empty results for today interviews', async ({ page }) => {
        const now = new Date('2026-12-12T10:30:00+01:00');
        await page.clock.install({ time: now });
        const state = await setupMockSupabase(page, { nowMs: now.getTime() });
        state.rounds = [];

        // Delay the first jobs response to verify distinct loading state
        let releaseJobs!: () => void;
        const jobsReleased = new Promise<void>(resolve => {
            releaseJobs = resolve;
        });
        let delayedOnce = false;
        await page.route('https://netbudget.supabase.co/rest/v1/jobs*', async route => {
            if (!delayedOnce) {
                delayedOnce = true;
                await jobsReleased;
            }
            await route.fallback();
        });

        await page.goto('/schedule');
        await expect(page.getByText(TRANSLATIONS.de.schedule.interviewsLoading)).toBeVisible();
        await expect(page.getByTestId('scheduled-interviews-empty')).toHaveCount(0);

        // Release jobs -> empty state renders cleanly
        releaseJobs();
        await expect(page.getByTestId('scheduled-interviews-empty')).toBeVisible();
        await expect(page.getByTestId('scheduled-interviews-empty')).toContainText(DE.schedule.noInterviewsToday);

        // Simulate rounds failure -> error alert renders (distinct from empty) and retry recovers
        state.failRounds = true;
        await page.reload();
        const errorAlert = page.getByRole('alert');
        await expect(errorAlert).toBeVisible();
        await expect(errorAlert).toContainText(TRANSLATIONS.de.schedule.interviewsLoadError);
        await expect(page.getByTestId('scheduled-interviews-empty')).toHaveCount(0);

        state.failRounds = false;
        await errorAlert.getByRole('button', { name: TRANSLATIONS.de.schedule.retryInterviews }).click();
        await expect(page.getByRole('alert')).toHaveCount(0);
        await expect(page.getByTestId('scheduled-interviews-empty')).toBeVisible();
    });

    test('maintains clean layout without horizontal overflow across viewports with long labels and zero console errors', async ({ page }) => {
        const consoleErrors: string[] = [];
        const pageErrors: string[] = [];
        page.on('console', msg => {
            if (msg.type() === 'error') consoleErrors.push(msg.text());
        });
        page.on('pageerror', err => pageErrors.push(err.message));

        const now = new Date('2026-12-12T10:30:00+01:00');
        await page.clock.install({ time: now });
        const state = await setupMockSupabase(page, { nowMs: now.getTime() });
        const today = '2026-12-12';

        state.jobs = [
            {
                id: 'job-long',
                user_id: state.userId,
                company: 'Supercalifragilisticexpialidocious-International-Enterprise-Solutions-GmbH',
                position: 'Principal Distributed Systems & Frontend Architecture Engineering Lead',
                location: 'Remote',
                status: 'INTERVIEW',
                date_added: '2026-12-01',
                last_updated: today,
                updated_at: `${today}T09:00:00Z`,
                notes: 'Long notes',
                salary: '120k',
                link: null,
            },
        ];
        state.rounds = [
            {
                id: 'round-long-1',
                job_id: 'job-long',
                user_id: state.userId,
                round_name: 'Comprehensive Architecture & Live Coding Deep Dive Panel Session',
                interview_date: today,
                start_time: '10:15:00',
                end_time: '11:45:00',
                status: 'scheduled',
                meeting_link: 'https://meet.google.com/long-label-test',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            },
            ...Array.from({ length: 7 }, (_, i) => ({
                id: `round-bulk-timed-${i}`,
                job_id: 'job-long',
                user_id: state.userId,
                round_name: `Panel Round ${i + 1}`,
                interview_date: today,
                start_time: `${String(9 + i).padStart(2, '0')}:00:00`,
                end_time: `${String(9 + i).padStart(2, '0')}:45:00`,
                status: 'scheduled',
                meeting_link: 'https://meet.google.com/bulk-room',
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            })),
            ...Array.from({ length: 4 }, (_, i) => ({
                id: `round-bulk-untimed-${i}`,
                job_id: 'job-long',
                user_id: state.userId,
                round_name: `Flexible Call ${i + 1}`,
                interview_date: today,
                start_time: null,
                end_time: null,
                status: 'scheduled',
                meeting_link: null,
                created_at: `${today}T07:00:00Z`,
                updated_at: `${today}T07:00:00Z`,
            })),
        ];

        await page.goto('/schedule');
        await expect(page.getByRole('heading', { level: 1, name: DE.schedule.title })).toBeVisible();
        await expect(page.getByTestId('scheduled-interviews-timed').locator('li')).toHaveCount(8);
        await expect(page.getByTestId('scheduled-interviews-untimed').locator('li')).toHaveCount(4);

        const viewports = [
            { width: 1440, height: 900 },
            { width: 1280, height: 720 },
            { width: 768, height: 1024 },
            { width: 390, height: 844 },
            { width: 360, height: 800 },
        ];

        for (const viewport of viewports) {
            await page.setViewportSize(viewport);
            const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
            expect(hasOverflow, `Horizontal overflow detected at ${viewport.width}x${viewport.height}`).toBe(false);
        }

        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
    });
});
