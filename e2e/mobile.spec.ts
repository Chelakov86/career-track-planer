import { test, expect, devices } from '@playwright/test';
import { DE, navigateTo } from './helpers';

/**
 * Mobile-specific tests that verify behaviors unique to mobile viewports.
 * These use Pixel 5 device emulation explicitly.
 */
test.use({ ...devices['Pixel 5'] });

test.describe('Mobile View', () => {
    test('should show mobile header with hamburger', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        // Mobile header uses a semantic <header> landmark
        const header = page.getByRole('banner');
        await expect(header).toBeVisible();

        // CareerTrack branding in header
        await expect(header.getByText('CareerTrack')).toBeVisible();
    });

    test('should open sidebar via hamburger menu', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        // Click the last button in header (hamburger menu icon)
        const header = page.locator('.md\\:hidden').first();
        const menuButton = header.locator('button').last();
        await menuButton.click();

        // Sidebar should slide in
        const sidebar = page.locator('aside');
        await expect(sidebar.getByRole('link', { name: DE.nav.board })).toBeVisible();
        await expect(sidebar.getByRole('link', { name: DE.nav.timeline })).toBeVisible();
    });

    test('should navigate via mobile sidebar and close it', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        // Open menu
        const header = page.locator('.md\\:hidden').first();
        await header.locator('button').last().click();

        // Navigate to timeline
        const sidebar = page.locator('aside');
        await sidebar.getByRole('link', { name: DE.nav.timeline }).click();

        // Should arrive at timeline
        await expect(page).toHaveURL(/\/timeline/);
        await expect(page.getByText(DE.timeline.title)).toBeVisible();
    });

    test('should show mobile board with accordion sections', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
        await expect(page.locator('[data-testid="job-board"]')).toBeVisible({ timeout: 10000 });

        // Mobile board shows collapsible status sections with aria-expanded
        const accordionButtons = page.locator('button.column-accordion-button');
        const count = await accordionButtons.count();
        expect(count).toBeGreaterThanOrEqual(1);
    });

    test('should toggle mobile accordion sections', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        // All stages stay reachable on mobile, including empty sections.
        const accordionButtons = page.locator('button.column-accordion-button:visible');
        const count = await accordionButtons.count();

        if (count > 1) {
            const secondSection = accordionButtons.nth(1);
            const wasExpanded = await secondSection.getAttribute('aria-expanded');
            await secondSection.click();
            const isNowExpanded = await secondSection.getAttribute('aria-expanded');
            expect(isNowExpanded).not.toEqual(wasExpanded);
        }
    });

    test('should keep mobile controls available while scrolling', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
        await expect(page.locator('[data-testid="job-board"]')).toBeVisible({ timeout: 10000 });

        await expect(page.locator('nav[aria-label="Status"]')).toHaveCount(0);
        await expect(page.getByTitle(DE.board.moreActionsTitle)).toBeVisible();

        const main = page.locator('main');
        await main.evaluate((element) => element.scrollTo({ top: 700, behavior: 'instant' }));
        await page.waitForTimeout(250);

        await expect(page.getByTitle(DE.board.moreActionsTitle)).toBeVisible();
        await expect(page.getByTitle(DE.board.backToTop)).toBeVisible();
        await expect(page.getByLabel(DE.board.addJob)).toBeVisible();
        expect(await main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

        await page.getByTitle(DE.board.backToTop).click();
        await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBe(0);
    });

    test('should show floating action button (FAB) for adding jobs', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        // FAB has aria-label matching "Job hinzufügen"
        const fab = page.getByLabel(DE.board.addJob);
        await expect(fab).toBeVisible();
    });

    test('should open add modal from FAB', async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        // Click FAB
        await page.getByLabel(DE.board.addJob).click();

        // Modal should open — use role-based locator to avoid ambiguity with filter search
        await expect(page.getByRole('textbox', { name: DE.board.placeholders.company })).toBeVisible({ timeout: 5000 });
    });

    test('keeps settings in the drawer and covers both header and FAB', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await navigateTo(page, '/');
        const header = page.getByRole('banner');
        const open = header.getByRole('button', { name: 'Menü öffnen' });
        const drawer = page.locator('#app-sidebar');
        const fab = page.getByLabel(DE.board.addJob);
        await expect(fab).toBeInViewport();
        await expect(header.getByRole('button')).toHaveCount(1);
        await open.click();
        const close = drawer.getByRole('button', { name: 'Menü schließen' });
        await expect(close).toBeFocused();
        await expect(drawer.getByTitle(DE.toggleTheme)).toBeInViewport();
        await expect(drawer.getByRole('button', { name: 'EN', exact: true })).toBeInViewport();
        await expect.poll(() => drawer.evaluate(el => el.contains(document.elementFromPoint(32, 32)))).toBe(true);
        await close.click();
        await expect(open).toHaveAttribute('aria-expanded', 'false');

        await open.click();
        const point = await fab.evaluate(el => {
            const rect = el.getBoundingClientRect();
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        });
        await page.touchscreen.tap(point.x, point.y);
        await expect(open).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByRole('textbox', { name: DE.board.placeholders.company })).toBeHidden();
    });
});
