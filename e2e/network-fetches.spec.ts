import { test, expect } from '@playwright/test';
import { setupMockSupabase } from './mockSupabase';
import { DE } from './helpers';

test.use({ storageState: { cookies: [], origins: [] } });

test('initial load of / fetches jobs and interview_rounds once and skips Event Log', async ({ page }) => {
    const state = await setupMockSupabase(page);

    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });
    // Wait past the former 300ms retry timer to ensure no deferred storm occurs.
    await page.waitForTimeout(500);

    expect(state.getCounts.jobs).toBe(1);
    expect(state.getCounts.interview_rounds).toBe(1);
    expect(state.getCounts.application_events).toBe(0);
});

test('direct load of /stats fetches each table once without retry storm', async ({ page }) => {
    const state = await setupMockSupabase(page);

    await page.goto('/stats');
    await expect(page.getByRole('heading', { level: 1, name: DE.dashboard.title })).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('activity-chart')).toHaveAttribute('data-added-count', '1', { timeout: 10000 });
    await page.waitForTimeout(500);

    expect(state.getCounts.jobs).toBe(1);
    expect(state.getCounts.interview_rounds).toBe(1);
    expect(state.getCounts.application_events).toBe(1);
});

test('Event Log lazy-loads on /stats, caches across visits, and refreshes only on status-mutating changes', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Uses desktop sidebar navigation links for client-side route transitions.');

    const state = await setupMockSupabase(page);
    await page.goto('/');
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });

    const sidebar = page.locator('aside');

    // Navigate to /stats -> fetches Event Log once without refetching jobs/rounds.
    await sidebar.getByRole('link', { name: DE.nav.stats }).click();
    await expect(page.getByRole('heading', { level: 1, name: DE.dashboard.title })).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('activity-chart')).toHaveAttribute('data-added-count', '1', { timeout: 10000 });
    expect(state.getCounts).toEqual({
        jobs: 1,
        interview_rounds: 1,
        application_events: 1,
    });

    await sidebar.getByRole('link', { name: DE.nav.timeline }).click();
    await expect(page.getByTestId('activity-row')).toHaveCount(1);
    expect(state.getCounts.application_events).toBe(1);

    // Navigate /timeline -> / -> /stats with no mutations -> Event Log stays cached.
    await sidebar.getByRole('link', { name: DE.nav.board }).click();
    await expect(page.getByText('Acme Corp').first()).toBeVisible({ timeout: 10000 });
    await sidebar.getByRole('link', { name: DE.nav.stats }).click();
    await expect(page.getByTestId('activity-chart')).toHaveAttribute('data-added-count', '1', { timeout: 10000 });
    await page.waitForTimeout(400);
    expect(state.getCounts.application_events).toBe(1);

    // Create a Job Application on / -> Event Log is not fetched on /, then refreshes once on /stats.
    await sidebar.getByRole('link', { name: DE.nav.board }).click();
    await page.getByRole('button', { name: DE.board.addJob }).first().click();
    await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill('Beta GmbH');
    await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Platform Engineer');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByText('Beta GmbH').first()).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(400);
    expect(state.getCounts.application_events).toBe(1);

    await sidebar.getByRole('link', { name: DE.nav.stats }).click();
    await expect(page.getByTestId('activity-chart')).toHaveAttribute('data-added-count', '2', { timeout: 10000 });
    expect(state.getCounts.application_events).toBe(2);

    // Edit non-status field (notes) on / -> navigating back to /stats does not refetch Event Log.
    await sidebar.getByRole('link', { name: DE.nav.board }).click();
    const card = page.locator('[data-testid="job-board"] .job-card').filter({ hasText: 'Beta GmbH' }).first();
    await card.getByRole('button', { name: DE.board.viewDetails }).click();
    await page.getByRole('button', { name: DE.board.edit, exact: true }).click();
    await page.getByPlaceholder(DE.board.placeholders.notes).fill('Updated notes only');
    await page.getByRole('button', { name: DE.board.save }).click();
    await expect(page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true })).not.toBeVisible({ timeout: 10000 });

    await sidebar.getByRole('link', { name: DE.nav.stats }).click();
    await expect(page.getByTestId('activity-chart')).toHaveAttribute('data-added-count', '2', { timeout: 10000 });
    await page.waitForTimeout(400);
    expect(state.getCounts.application_events).toBe(2);

    await sidebar.getByRole('link', { name: DE.nav.board }).click();
    await card.getByRole('button', { name: /^→/ }).click();
    await expect.poll(() => state.events.length).toBe(3);
    await sidebar.getByRole('link', { name: DE.nav.timeline }).click();
    await expect(page.getByTestId('activity-row')).toHaveCount(3);
    await sidebar.getByRole('link', { name: DE.nav.stats }).click();
    await expect(page.getByTestId('activity-chart')).toHaveAttribute('data-added-count', '2');
    expect(state.getCounts.application_events).toBe(3);
});

test('direct Timeline reuses the Event Log on Analytics and back', async ({ page, isMobile }) => {
    const state = await setupMockSupabase(page);
    await page.goto('/timeline');
    await expect(page.getByTestId('activity-row')).toHaveCount(1);
    for (const name of [DE.nav.stats, DE.nav.timeline]) {
        if (isMobile) await page.locator('header button[aria-controls="app-sidebar"]').click();
        await page.locator('aside').getByRole('link', { name }).click();
        if (name === DE.nav.stats) {
            await expect(page.getByTestId('activity-chart')).toHaveAttribute('data-added-count', '1');
        } else {
            await expect(page.getByTestId('activity-row')).toHaveCount(1);
        }
    }
    expect(state.getCounts).toEqual({ jobs: 1, interview_rounds: 1, application_events: 1 });
});
