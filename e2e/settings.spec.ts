import { test, expect } from '@playwright/test';
import { DE, EN, navigateTo } from './helpers';

test.describe('Settings - Language & Theme', () => {
    test('should switch language EN → DE in sidebar', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        // Default is DE — switch to EN
        const sidebar = page.locator('aside');
        const enButton = sidebar.getByRole('button', { name: 'EN' });

        // On desktop, sidebar is visible
        if (await enButton.isVisible({ timeout: 2000 }).catch(() => false)) {
            await enButton.click();

            // Board title should switch to English
            await expect(page.getByText(EN.board.title)).toBeVisible();

            // Column headers should be English
            await expect(page.getByText('Research').first()).toBeVisible();

            // Switch back to DE
            await sidebar.getByRole('button', { name: 'DE' }).click();
            await expect(page.getByText(DE.board.title)).toBeVisible();
        }
    });

    test('should switch language via mobile header', async ({ page, isMobile }) => {
        test.skip(!isMobile, 'Mobile-only test');

        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        // Mobile header has a language toggle button showing current language
        const header = page.locator('.md\\:hidden').first();
        const langButton = header.getByText(/^de$/i).or(header.getByText(/^en$/i));

        if (await langButton.isVisible({ timeout: 3000 }).catch(() => false)) {
            await langButton.click();
            // Should toggle to EN
            await expect(page.getByText(EN.board.title)).toBeVisible({ timeout: 5000 });
        }
    });

    test('should select and persist theme preference', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
        const trigger = page.locator(`button[title="${DE.toggleTheme}"]:visible`).first();
        await trigger.click();
        await page.getByRole('menuitemradio', { name: 'Dunkel', exact: true }).click();
        await expect(page.locator('html')).toHaveClass(/dark/);
        await page.reload();
        await expect(page.locator('html')).toHaveClass(/dark/);
        await trigger.click();
        await page.getByRole('menuitemradio', { name: 'Hell', exact: true }).click();
        await expect(page.locator('html')).not.toHaveClass(/dark/);
    });

    test('should synchronize theme selection between the mobile header and drawer', async ({ page, isMobile }) => {
        test.skip(!isMobile, 'The header and navigation drawer are mobile-only.');
        await page.emulateMedia({ colorScheme: 'light' });
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        const header = page.locator('.md\\:hidden').first();
        const headerTheme = header.getByRole('button', { name: DE.toggleTheme });
        const drawerTheme = page.locator('aside').getByRole('button', { name: DE.toggleTheme });

        await headerTheme.click();
        await page.getByRole('menuitemradio', { name: 'Dunkel', exact: true }).click();
        await expect(page.locator('html')).toHaveClass(/dark/);
        await page.getByRole('button', { name: 'Menü öffnen', exact: true }).click();
        await drawerTheme.click();
        await expect(page.getByRole('menuitemradio', { name: 'Dunkel', exact: true })).toHaveAttribute('aria-checked', 'true');

        await page.getByRole('menuitemradio', { name: 'Hell', exact: true }).click();
        await expect(page.locator('html')).not.toHaveClass(/dark/);
        await page.getByRole('button', { name: 'Menü schließen', exact: true }).click();
        await headerTheme.click();
        await expect(page.getByRole('menuitemradio', { name: 'Hell', exact: true })).toHaveAttribute('aria-checked', 'true');

        await page.getByRole('menuitemradio', { name: 'System', exact: true }).click();
        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(page.locator('html')).toHaveClass(/dark/);
        await page.getByRole('button', { name: 'Menü öffnen', exact: true }).click();
        await drawerTheme.click();
        await expect(page.getByRole('menuitemradio', { name: 'System', exact: true })).toHaveAttribute('aria-checked', 'true');
        await page.keyboard.press('Escape');
        await expect(page.getByRole('menu')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Menü schließen', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Menü schließen', exact: true }).click();

        await page.reload();
        await expect(page.locator('html')).toHaveClass(/dark/);
        await headerTheme.click();
        await expect(page.getByRole('menuitemradio', { name: 'System', exact: true })).toHaveAttribute('aria-checked', 'true');
    });

    test('should update navigation labels when language changes', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        const sidebar = page.locator('aside');
        const enButton = sidebar.getByRole('button', { name: 'EN' });

        if (await enButton.isVisible({ timeout: 2000 }).catch(() => false)) {
            await enButton.click();

            // Nav links should update to English
            await expect(page.getByRole('link', { name: EN.nav.board })).toBeVisible();
            await expect(page.getByRole('link', { name: EN.nav.timeline })).toBeVisible();
            await expect(page.getByRole('link', { name: EN.nav.schedule })).toBeVisible();
            await expect(page.getByRole('link', { name: EN.nav.stats })).toBeVisible();

            // Restore to DE
            await sidebar.getByRole('button', { name: 'DE' }).click();
        }
    });

    test('should persist selected language across page reloads', async ({ page, isMobile }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
        await expect(page.locator('html')).toHaveAttribute('lang', 'de');
        await expect(page).toHaveTitle('CareerTrack Planer');

        const toggleLanguage = async (target: 'en' | 'de') => {
            if (isMobile) {
                const header = page.locator('header');
                await header.getByRole('button', { name: /^(Sprache|Language):/ }).click();
            } else {
                await page.locator('aside').getByRole('button', { name: target.toUpperCase(), exact: true }).click();
            }
        };

        await toggleLanguage('en');
        await expect(page.getByText(EN.board.title)).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page).toHaveTitle('CareerTrack Planner');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('career_track_language'))).toBe('en');

        await page.reload();
        await expect(page.getByText(EN.board.title)).toBeVisible({ timeout: 10000 });
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
        await expect(page).toHaveTitle('CareerTrack Planner');
        expect(await page.evaluate(() => localStorage.getItem('career_track_language'))).toBe('en');

        await toggleLanguage('de');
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

    test('should remain usable when language storage reads and writes throw', async ({ page, isMobile }) => {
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

        if (isMobile) {
            const header = page.locator('header');
            await header.getByRole('button', { name: /^(Sprache|Language):/ }).click();
            await expect(page.getByText(EN.board.title)).toBeVisible();
            await header.getByRole('button', { name: /^(Sprache|Language):/ }).click();
            await expect(page.getByText(DE.board.title)).toBeVisible();
        } else {
            const sidebar = page.locator('aside');
            await sidebar.getByRole('button', { name: 'EN', exact: true }).click();
            await expect(page.getByText(EN.board.title)).toBeVisible();
            await sidebar.getByRole('button', { name: 'DE', exact: true }).click();
            await expect(page.getByText(DE.board.title)).toBeVisible();
        }

        expect(errors).toEqual([]);
    });
});
