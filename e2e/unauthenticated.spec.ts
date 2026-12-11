import { test, expect } from '@playwright/test';
import { DE, EN } from './helpers';

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('Unauthenticated user', () => {
  test('should see login page on root', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
  });

  test('should redirect /board to login', async ({ page }) => {
    await page.goto('/board');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
  });

  test('should redirect /stats to login', async ({ page }) => {
    await page.goto('/stats');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
  });

  test('should redirect /timeline to login', async ({ page }) => {
    await page.goto('/timeline');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
  });

  test('should redirect /schedule to login', async ({ page }) => {
    await page.goto('/schedule');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
  });

  test('should display login page elements', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });

    // Logo
    const logo = page.getByRole('img', { name: 'CareerTrack', exact: true });
    await expect(logo).toBeVisible();
    await expect.poll(() => logo.evaluate((image: HTMLImageElement) =>
      image.complete && image.naturalWidth > 0
    )).toBe(true);

    // Landmark & main heading
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: DE.login.title })).toBeVisible();

    // Subtitle
    await expect(page.getByText(DE.login.subtitle)).toBeVisible();

    // Email input with accessible label and autocomplete
    const emailInput = page.getByLabel('E-Mail-Adresse');
    await expect(emailInput).toBeVisible();
    await expect(emailInput).toHaveAttribute('autocomplete', 'email');
    await expect(page.getByPlaceholder(DE.login.emailPlaceholder)).toBeVisible();

    // Submit button
    await expect(page.getByRole('button', { name: DE.login.sendMagicLink })).toBeVisible();

    // Secured by notice
    await expect(page.getByText(DE.login.securedBy)).toBeVisible();

    // Footer
    await expect(page.getByText(DE.login.footer)).toBeVisible();

    // Language section
    const langSection = page.getByText(DE.login.languageLabel);
    await langSection.scrollIntoViewIfNeeded();
    await expect(langSection).toBeVisible();
  });

  test('should switch and persist language on login page across reloads', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page).toHaveTitle('CareerTrack Planer');

    // Scroll language buttons into view
    const langSection = page.getByText(DE.login.languageLabel);
    await langSection.scrollIntoViewIfNeeded();

    // Switch to English — use exact match to avoid matching submit button
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await expect(page.getByText(EN.login.title)).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('CareerTrack Planner');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('career_track_language'))).toBe('en');

    // Reload and confirm English persists
    await page.reload();
    await expect(page.getByText(EN.login.title)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('CareerTrack Planner');

    // Switch back to German and confirm persistence
    const enLangSection = page.getByText(EN.login.languageLabel);
    await enLangSection.scrollIntoViewIfNeeded();
    await page.getByRole('button', { name: 'DE', exact: true }).click();
    await expect(page.getByText(DE.login.title)).toBeVisible();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('career_track_language'))).toBe('de');

    await page.reload();
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page).toHaveTitle('CareerTrack Planer');
  });

  test('should maintain dark-mode contrast and input surfaces on login page', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');

    const emailInput = page.getByLabel('E-Mail-Adresse');
    await expect(emailInput).toHaveCSS('background-color', 'rgb(30, 41, 59)');

    const activeLangButton = page.getByRole('button', { name: 'DE', exact: true });
    await expect(activeLangButton).toHaveCSS('color', 'rgb(96, 165, 250)');

    await expect(page.getByText(DE.login.securedBy)).toHaveCSS('color', 'rgb(148, 163, 184)');
    await expect(page.getByText(DE.login.footer)).toHaveCSS('color', 'rgb(148, 163, 184)');
  });
});
