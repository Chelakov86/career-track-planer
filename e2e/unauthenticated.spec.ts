import { test, expect, Page, Route } from '@playwright/test';
import { DE, EN } from './helpers';

test.use({ storageState: { cookies: [], origins: [] } });

const SHADOW_SM = /rgba\(0, 0, 0, 0\.05\) 0px 1px 2px 0px$/;
const SHADOW_MD =
  /rgba\(0, 0, 0, 0\.1\) 0px 4px 6px -1px, rgba\(0, 0, 0, 0\.1\) 0px 2px 4px -2px$/;

const fulfillOtpSuccess = (route: Route) =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({}),
  });

const fulfillOtpRateLimit = (route: Route, seconds = 45) =>
  route.fulfill({
    status: 429,
    contentType: 'application/json',
    body: JSON.stringify({
      code: 429,
      error_code: 'over_email_send_rate_limit',
      msg: `For security purposes, you can only request this after ${seconds} seconds.`,
    }),
  });

const fulfillOtpServerError = (route: Route) =>
  route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({
      code: 500,
      error_code: 'unexpected_failure',
      msg: 'Error sending confirmation mail',
    }),
  });

async function chooseTheme(page: Page, triggerName: string, optionName: string) {
  await page.getByRole('button', { name: triggerName }).click();
  await page.getByRole('menuitemradio', { name: optionName, exact: true }).click();
}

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

  test('should display login elements, resting elevation, single trust caption and accessible controls in DE and EN', async ({
    page,
    isMobile,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });

    // Landmark & main heading
    const main = page.getByRole('main');
    await expect(main).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: DE.login.title })).toBeVisible();
    await expect(page.getByText(DE.login.subtitle)).toBeVisible();

    // Resting card elevation <= shadow-sm
    const card = main.locator('> div').first();
    await expect(card).toHaveCSS('box-shadow', SHADOW_SM);

    // Logo loaded & resting at shadow-sm (no shadow-lg)
    const logo = page.getByRole('img', { name: 'CareerTrack', exact: true });
    await expect(logo).toBeVisible();
    await expect.poll(() =>
      logo.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)
    ).toBe(true);
    await expect(logo).toHaveCSS('box-shadow', SHADOW_SM);

    // Email input with accessible label and autocomplete
    const emailInput = page.getByLabel(DE.login.emailLabel);
    await expect(emailInput).toBeVisible();
    await expect(emailInput).toHaveAttribute('autocomplete', 'email');
    await expect(page.getByPlaceholder(DE.login.emailPlaceholder)).toBeVisible();

    // Submit button at shadow-sm at rest, shadow-md on hover (desktop)
    const submitBtn = page.getByRole('button', { name: DE.login.sendMagicLink });
    await expect(submitBtn).toBeVisible();
    await expect(submitBtn).toHaveCSS('box-shadow', SHADOW_SM);
    if (!isMobile) {
      await submitBtn.hover();
      await expect(submitBtn).toHaveCSS('box-shadow', SHADOW_MD);
      await page.mouse.move(0, 0);
    }

    // One concise localized trust caption, no duplicate CareerTrack Security footer
    await expect(page.getByText(DE.login.securedBy)).toHaveCount(1);
    await expect(page.getByText(DE.login.securedBy)).toBeVisible();
    await expect(page.getByText(/CareerTrack Security/i)).toHaveCount(0);

    // Theme selector available before sign-in
    await expect(page.getByRole('button', { name: DE.toggleTheme })).toBeVisible();

    // Language buttons have type="button" and aria-pressed
    const enBtn = page.getByRole('button', { name: 'EN', exact: true });
    const deBtn = page.getByRole('button', { name: 'DE', exact: true });
    await expect(enBtn).toHaveAttribute('type', 'button');
    await expect(deBtn).toHaveAttribute('type', 'button');
    await expect(deBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(enBtn).toHaveAttribute('aria-pressed', 'false');

    // Switch to English and check localized labels, trust copy, and aria-pressed
    await enBtn.click();
    await expect(page.getByRole('heading', { level: 1, name: EN.login.title })).toBeVisible();
    await expect(page.getByText(EN.login.subtitle)).toBeVisible();
    await expect(page.getByLabel(EN.login.emailLabel)).toBeVisible();
    await expect(page.getByRole('button', { name: EN.login.sendMagicLink })).toBeVisible();
    await expect(page.getByRole('button', { name: EN.toggleTheme })).toBeVisible();
    await expect(page.getByText(EN.login.securedBy)).toHaveCount(1);
    await expect(page.getByText(/CareerTrack Security/i)).toHaveCount(0);
    await expect(enBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(deBtn).toHaveAttribute('aria-pressed', 'false');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('should switch and persist language on login page across reloads', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page).toHaveTitle('CareerTrack Planer');

    const enBtn = page.getByRole('button', { name: 'EN', exact: true });
    const deBtn = page.getByRole('button', { name: 'DE', exact: true });
    await expect(deBtn).toHaveAttribute('aria-pressed', 'true');

    await enBtn.click();
    await expect(page.getByText(EN.login.title)).toBeVisible();
    await expect(enBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(deBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('CareerTrack Planner');
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('career_track_language')))
      .toBe('en');

    await page.reload();
    await expect(page.getByText(EN.login.title)).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'EN', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle('CareerTrack Planner');

    await page.getByRole('button', { name: 'DE', exact: true }).click();
    await expect(page.getByText(DE.login.title)).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('career_track_language')))
      .toBe('de');

    await page.reload();
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('button', { name: 'DE', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await expect(page).toHaveTitle('CareerTrack Planer');
  });

  test('should support light, dark and system theme selection and persistence before sign-in', async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });

    const html = page.locator('html');
    await expect(html).not.toHaveClass(/dark/);

    // Switch to Dark in German
    await chooseTheme(page, DE.toggleTheme, 'Dunkel');
    await expect(html).toHaveClass(/dark/);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('career_track_theme')))
      .toBe('dark');

    // Reload and verify dark theme persists
    await page.reload();
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
    await expect(html).toHaveClass(/dark/);

    // Switch to English and select Light
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await chooseTheme(page, EN.toggleTheme, 'Light');
    await expect(html).not.toHaveClass(/dark/);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('career_track_theme')))
      .toBe('light');

    // Explicit Light ignores system dark change
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(html).not.toHaveClass(/dark/);

    // Switch back to System and verify it follows system dark and persists
    await chooseTheme(page, EN.toggleTheme, 'System');
    await expect(html).toHaveClass(/dark/);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem('career_track_theme')))
      .toBe('system');

    await page.reload();
    await expect(page.getByText(EN.login.title)).toBeVisible({ timeout: 15000 });
    await expect(html).toHaveClass(/dark/);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(html).not.toHaveClass(/dark/);
  });

  test('should maintain dark-mode contrast and input surfaces on login page', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
      .toBe('dark');

    const emailInput = page.getByLabel(DE.login.emailLabel);
    await expect(emailInput).toHaveCSS('background-color', 'rgb(30, 41, 59)');

    const activeLangButton = page.getByRole('button', { name: 'DE', exact: true });
    await expect(activeLangButton).toHaveCSS('color', 'rgb(96, 165, 250)');

    await expect(page.getByText(DE.login.securedBy)).toHaveCSS('color', 'rgb(148, 163, 184)');
  });

  test('should track pending magic-link requests separately from auth loading and prevent duplicate submissions', async ({
    page,
  }) => {
    let otpCalls = 0;
    let releaseOtp!: () => void;
    const otpPending = new Promise<void>((resolve) => {
      releaseOtp = resolve;
    });

    await page.route('**/auth/v1/otp*', async (route) => {
      otpCalls += 1;
      await otpPending;
      await fulfillOtpSuccess(route);
    });

    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });

    const emailInput = page.getByLabel(DE.login.emailLabel);
    await emailInput.fill('applicant@example.com');

    const submitBtn = page.getByRole('button', { name: DE.login.sendMagicLink });
    await submitBtn.click();

    // Pending state keeps LoginPage mounted (no full-screen auth spinner), disables button and shows sending copy
    const sendingBtn = page.getByRole('button', { name: DE.login.sending });
    await expect(sendingBtn).toBeVisible();
    await expect(sendingBtn).toBeDisabled();
    await expect(sendingBtn).toHaveAttribute('aria-busy', 'true');
    await expect(page.locator('.animate-spin')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: DE.login.title })).toBeVisible();

    // Attempt repeated submission via forced click and form requestSubmit while pending
    await sendingBtn.click({ force: true });
    await page.locator('form').evaluate((form: HTMLFormElement) => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(otpCalls).toBe(1);

    // Release pending OTP request
    releaseOtp();

    // Transitions cleanly to sent state with focus on heading and single trust caption
    const sentHeading = page.getByRole('heading', { level: 2, name: DE.login.checkEmail });
    await expect(sentHeading).toBeVisible();
    await expect(sentHeading).toBeFocused();
    await expect(page.getByText('applicant@example.com')).toBeVisible();
    await expect(page.getByText(DE.login.securedBy)).toHaveCount(1);
    expect(otpCalls).toBe(1);
  });

  test('should offer resend with visible cooldown, accessible feedback and Use a different email recovery', async ({
    page,
  }) => {
    await page.clock.install();

    const requestedEmails: string[] = [];
    await page.route('**/auth/v1/otp*', async (route) => {
      const payload = route.request().postDataJSON() as { email?: string } | null;
      if (payload?.email) requestedEmails.push(payload.email);
      await fulfillOtpSuccess(route);
    });

    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });

    await page.getByLabel(DE.login.emailLabel).fill('typo@example.com');
    await page.getByRole('button', { name: DE.login.sendMagicLink }).click();

    const sentHeading = page.getByRole('heading', { level: 2, name: DE.login.checkEmail });
    await expect(sentHeading).toBeVisible();
    await expect(sentHeading).toBeFocused();

    // Resend button starts disabled with visible 60s cooldown
    const cooldownBtn = page.getByRole('button', { name: /Erneut senden in \d+ Sek\./ });
    await expect(cooldownBtn).toBeVisible();
    await expect(cooldownBtn).toBeDisabled();

    // Advance 30s -> still cooling down
    await page.clock.fastForward(30_000);
    await expect(page.getByRole('button', { name: /Erneut senden in 30 Sek\./ })).toBeDisabled();

    // Advance another 30s -> cooldown finishes and Resend enables
    await page.clock.fastForward(30_000);
    const resendBtn = page.getByRole('button', { name: DE.login.resendLink });
    await expect(resendBtn).toBeVisible();
    await expect(resendBtn).toBeEnabled();

    // Click Resend -> sends 2nd OTP, announces accessible status, restarts cooldown, keeps focus predictable
    await resendBtn.click();
    await expect(page.getByRole('status')).toContainText(DE.login.resendSuccess);
    await expect(page.getByRole('button', { name: /Erneut senden in \d+ Sek\./ })).toBeDisabled();
    await expect(sentHeading).toBeFocused();
    expect(requestedEmails).toEqual(['typo@example.com', 'typo@example.com']);

    // Switching language in sent state translates confirmation, feedback, cooldown and trust caption
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await expect(page.getByRole('heading', { level: 2, name: EN.login.checkEmail })).toBeVisible();
    await expect(page.getByRole('status')).toContainText(EN.login.resendSuccess);
    await expect(page.getByRole('button', { name: /Resend in \d+s/ })).toBeDisabled();
    await expect(page.getByText(EN.login.securedBy)).toHaveCount(1);

    // Click "Use a different email" -> retains email for editing and returns focus to input
    await page.getByRole('button', { name: EN.login.useDifferentEmail }).click();
    const emailInput = page.getByLabel(EN.login.emailLabel);
    await expect(emailInput).toBeVisible();
    await expect(emailInput).toHaveValue('typo@example.com');
    await expect(emailInput).toBeFocused();

    // Same email still respects active cooldown
    await expect(page.getByRole('button', { name: /Send Magic Link \(\d+s\)/ })).toBeDisabled();

    // Editing to a different email immediately enables submit
    await emailInput.fill('correct@example.com');
    const enSubmitBtn = page.getByRole('button', { name: EN.login.sendMagicLink });
    await expect(enSubmitBtn).toBeEnabled();
    await enSubmitBtn.click();

    await expect(page.getByRole('heading', { level: 2, name: EN.login.checkEmail })).toBeFocused();
    await expect(page.getByText('correct@example.com')).toBeVisible();
    expect(requestedEmails).toEqual(['typo@example.com', 'typo@example.com', 'correct@example.com']);
  });

  test('should handle form errors, resend errors with retry, and provider rate limits', async ({
    page,
  }) => {
    await page.clock.install();

    let attempt = 0;
    await page.route('**/auth/v1/otp*', async (route) => {
      attempt += 1;
      if (attempt === 1) {
        // Initial submit: generic server failure
        await fulfillOtpServerError(route);
      } else if (attempt === 2) {
        // Retry submit: provider 429 rate-limit with explicit 20s retry window
        await fulfillOtpRateLimit(route, 20);
      } else if (attempt === 3) {
        // After rate limit expires: initial submit succeeds
        await fulfillOtpSuccess(route);
      } else if (attempt === 4) {
        // First resend: generic server failure (retryable immediately)
        await fulfillOtpServerError(route);
      } else if (attempt === 5) {
        // Retry resend: provider 429 rate-limit with 15s retry window
        await fulfillOtpRateLimit(route, 15);
      } else {
        // Final resend after 15s: succeeds
        await fulfillOtpSuccess(route);
      }
    });

    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });

    const emailInput = page.getByLabel(DE.login.emailLabel);
    await emailInput.fill('user@example.com');

    // 1. Generic error on form submit -> alert shown, submit re-enabled and focused
    await page.getByRole('button', { name: DE.login.sendMagicLink }).click();
    const formAlert = page.getByRole('alert');
    await expect(formAlert).toContainText(DE.login.errorSendingLink);
    const retrySubmit = page.getByRole('button', { name: DE.login.sendMagicLink });
    await expect(retrySubmit).toBeEnabled();
    await expect(retrySubmit).toBeFocused();

    // Switching language translates the error message cleanly
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await expect(formAlert).toContainText(EN.login.errorSendingLink);

    // 2. Provider 429 on form submit -> rate-limit alert shown, submit disabled for 20s, focus returns to email input
    await page.getByRole('button', { name: EN.login.sendMagicLink }).click();
    await expect(formAlert).toContainText('20s');
    await expect(page.getByRole('button', { name: /Send Magic Link \(20s\)/ })).toBeDisabled();
    await expect(page.getByLabel(EN.login.emailLabel)).toBeFocused();

    // Provider rate limit also applies even if email changes while within provider window
    await page.getByLabel(EN.login.emailLabel).fill('other@example.com');
    await expect(page.getByRole('button', { name: /Send Magic Link \(\d+s\)/ })).toBeDisabled();

    // Fast-forward 20s -> provider cooldown expires and rate-limit alert clears
    await page.clock.fastForward(20_000);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByRole('button', { name: EN.login.sendMagicLink })).toBeEnabled();

    // 3. Submit succeeds -> enters sent state
    await page.getByRole('button', { name: EN.login.sendMagicLink }).click();
    const sentHeading = page.getByRole('heading', { level: 2, name: EN.login.checkEmail });
    await expect(sentHeading).toBeVisible();
    await expect(sentHeading).toBeFocused();

    // Fast-forward 60s initial resend cooldown
    await page.clock.fastForward(60_000);

    // 4. Resend generic error -> stays in sent state, alert shown, button becomes "Try again" & focused immediately
    await page.getByRole('button', { name: EN.login.resendLink }).click();
    await expect(page.getByRole('alert')).toContainText(EN.login.errorResendingLink);
    const retryResendBtn = page.getByRole('button', { name: EN.login.retryResend });
    await expect(retryResendBtn).toBeEnabled();
    await expect(retryResendBtn).toBeFocused();

    // 5. Retry resend hits 429 (15s) -> rate-limit alert, disabled for 15s, focus moves predictably to heading
    await retryResendBtn.click();
    await expect(page.getByRole('alert')).toContainText('15s');
    await expect(page.getByRole('button', { name: /Resend in 15s/ })).toBeDisabled();
    await expect(sentHeading).toBeFocused();

    // 6. Fast-forward 15s -> resend re-enables and succeeds
    await page.clock.fastForward(15_000);
    await expect(page.getByRole('alert')).toHaveCount(0);
    const finalResend = page.getByRole('button', { name: EN.login.resendLink });
    await expect(finalResend).toBeEnabled();
    await finalResend.click();
    await expect(page.getByRole('status')).toContainText(EN.login.resendSuccess);
    expect(attempt).toBe(6);
  });

  test('should support keyboard-only navigation across form, sent recovery, theme and language controls', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.route('**/auth/v1/otp*', fulfillOtpSuccess);
    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });

    // Tab to email input, type email, press Enter to submit
    await page.keyboard.press('Tab');
    const emailInput = page.getByLabel(DE.login.emailLabel);
    await expect(emailInput).toBeFocused();
    await page.keyboard.type('keyboard@example.com');
    await page.keyboard.press('Enter');

    // Focus lands on sent heading
    const sentHeading = page.getByRole('heading', { level: 2, name: DE.login.checkEmail });
    await expect(sentHeading).toBeFocused();

    // Tab moves to "Use a different email" (since Resend is disabled during cooldown)
    await page.keyboard.press('Tab');
    const differentEmailBtn = page.getByRole('button', { name: DE.login.useDifferentEmail });
    await expect(differentEmailBtn).toBeFocused();

    // Activate via Enter -> focus returns to email input with email retained
    await page.keyboard.press('Enter');
    await expect(emailInput).toBeFocused();
    await expect(emailInput).toHaveValue('keyboard@example.com');

    // Navigate via keyboard to ThemeSelector, open with Enter, pick Dark, verify focus returns
    const themeTrigger = page.getByRole('button', { name: DE.toggleTheme });
    await themeTrigger.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitemradio', { name: 'System', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expect(themeTrigger).toBeFocused();
    await expect(page.locator('html')).toHaveClass(/dark/);

    // Escape closes theme menu and restores focus
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(themeTrigger).toBeFocused();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('should render without horizontal overflow across responsive viewports and long emails', async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, 'Desktop viewport matrix covers all 5 breakpoints directly');

    await page.route('**/auth/v1/otp*', fulfillOtpSuccess);

    const viewports = [
      { width: 1440, height: 900 },
      { width: 1280, height: 720 },
      { width: 768, height: 1024 },
      { width: 390, height: 844 },
      { width: 360, height: 800 },
    ];
    const longEmail =
      'very.long.career.applicant.address+international-job-search@engineering.department.example.com';

    await page.goto('/');
    await expect(page.getByText(DE.login.title)).toBeVisible({ timeout: 15000 });

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, `form overflow at ${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(0);
    }

    // Submit a long email and verify sent state + open theme menu at 360x800 and 768x1024
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByLabel(DE.login.emailLabel).fill(longEmail);
    await page.getByRole('button', { name: DE.login.sendMagicLink }).click();
    await expect(page.getByRole('heading', { level: 2, name: DE.login.checkEmail })).toBeVisible();

    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      );
      expect(overflow, `sent overflow at ${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(0);
    }

    // Verify ThemeSelector menu stays inside viewport at 360x800
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByRole('button', { name: DE.toggleTheme }).click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    const menuBox = await menu.boundingBox();
    expect(menuBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(360);
    expect(menuBox!.y).toBeGreaterThanOrEqual(0);
  });
});
