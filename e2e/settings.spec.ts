import { test, expect } from '@playwright/test';
import { DE, EN, navigateTo, openSettings, selectLanguage } from './helpers';

test.describe('Settings - Language & Theme', () => {
    test('should switch language in sidebar and update navigation labels', async ({ page }) => {
        await navigateTo(page, '/');
        const sidebar = await openSettings(page);
        await sidebar.getByRole('button', { name: 'EN', exact: true }).click();
        await expect(page.getByText(EN.board.title)).toBeVisible();
        await expect(page.getByText('Research').filter({ visible: true }).first()).toBeVisible();
        for (const name of [EN.nav.board, EN.nav.timeline, EN.nav.schedule, EN.nav.stats]) {
            await expect(sidebar.getByRole('link', { name })).toBeVisible();
        }
        await sidebar.getByRole('button', { name: 'DE', exact: true }).click();
        await expect(page.getByText(DE.board.title)).toBeVisible();
    });

    test('should select and persist theme preference', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
        const trigger = page.locator(`button[title="${DE.toggleTheme}"]:visible`).first();
        await openSettings(page);
        await trigger.click();
        await page.getByRole('menuitemradio', { name: 'Dunkel', exact: true }).click();
        await expect(page.locator('html')).toHaveClass(/dark/);
        await page.reload();
        await expect(page.locator('html')).toHaveClass(/dark/);
        await openSettings(page);
        await trigger.click();
        await page.getByRole('menuitemradio', { name: 'Hell', exact: true }).click();
        await expect(page.locator('html')).not.toHaveClass(/dark/);
    });

    test('should keep the system theme selection in the mobile drawer', async ({ page, isMobile }) => {
        test.skip(!isMobile, 'The header and navigation drawer are mobile-only.');
        await page.emulateMedia({ colorScheme: 'light' });
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        const sidebar = await openSettings(page);
        const drawerTheme = sidebar.getByRole('button', { name: DE.toggleTheme });
        await drawerTheme.click();
        await page.getByRole('menuitemradio', { name: 'System', exact: true }).click();
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(page.locator('html')).toHaveClass(/dark/);
        await drawerTheme.click();
        await expect(page.getByRole('menuitemradio', { name: 'System', exact: true })).toHaveAttribute('aria-checked', 'true');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Menü schließen', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Menü schließen', exact: true }).click();

        await page.reload();
        await expect(page.locator('html')).toHaveClass(/dark/);
        await openSettings(page);
        await drawerTheme.click();
        await expect(page.getByRole('menuitemradio', { name: 'System', exact: true })).toHaveAttribute('aria-checked', 'true');
    });

    test('should persist selected language across page reloads', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
        await expect(page).toHaveTitle('CareerTrack Planer');

        await selectLanguage(page, 'en');
        await expect(page.getByText(EN.board.title)).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page).toHaveTitle('CareerTrack Planner');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('career_track_language'))).toBe('en');

        await page.reload();
        await expect(page.getByText(EN.board.title)).toBeVisible({ timeout: 10000 });
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page).toHaveTitle('CareerTrack Planner');
        expect(await page.evaluate(() => localStorage.getItem('career_track_language'))).toBe('en');

        await selectLanguage(page, 'de');
        await expect(page.getByText(DE.board.title)).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
        await expect(page).toHaveTitle('CareerTrack Planer');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('career_track_language'))).toBe('de');

        await page.reload();
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
        await expect(page).toHaveTitle('CareerTrack Planer');
    });

    test('should default to German for invalid stored language', async ({ page }) => {
        await page.addInitScript(() => {
            if (!sessionStorage.getItem('lang-invalid-seeded')) {
                localStorage.setItem('career_track_language', 'fr');
                sessionStorage.setItem('lang-invalid-seeded', 'true');
            }
        });

        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
        await expect(page).toHaveTitle('CareerTrack Planer');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('career_track_language'))).toBe('de');
    });

    test('should remain usable when language storage reads and writes throw', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));

        await page.addInitScript(() => {
            const storage = window.localStorage;
            const get = Storage.prototype.getItem;
            const set = Storage.prototype.setItem;
            Storage.prototype.getItem = function(name) {
                if (this === storage && name === 'career_track_language') {
                    throw new DOMException('Storage blocked', 'SecurityError');
                }
                return get.call(this, name);
            };
            Storage.prototype.setItem = function(name, value) {
                if (this === storage && name === 'career_track_language') {
                    throw new DOMException('Storage full', 'QuotaExceededError');
                }
                return set.call(this, name, value);
            };
        });

        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        await selectLanguage(page, 'en');
        await expect(page.getByText(EN.board.title)).toBeVisible();
        await selectLanguage(page, 'de');
        await expect(page.getByText(DE.board.title)).toBeVisible();

        expect(errors).toEqual([]);
    });
});
