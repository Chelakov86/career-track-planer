import { test, expect, type Page } from '@playwright/test';
import { TRANSLATIONS } from '../src/constants';
import { DE, EN, navigateTo, openSettings, closeSettings } from './helpers';
import { setupMockSupabase } from './mockSupabase';

async function findApplication(page: Page, company: string) {
    // Same-day applications may be beyond the first page of the board.
    await page.getByPlaceholder(/Suche nach Firma/).filter({ visible: true }).fill(company);
    const card = page.getByTestId('job-board').locator('.job-card').filter({ hasText: company });
    await expect(card).toBeVisible({ timeout: 10000 });
    return card;
}

async function saveJob(page: Page, company: string) {
    await page.getByRole('button', { name: DE.board.save }).click();
    // The card appears optimistically; modal dismissal waits for persistence and refetch.
    await expect(page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true })).not.toBeVisible({ timeout: 10000 });
    await findApplication(page, company);
}

async function deleteTestApplication(page: Page, company: string) {
    await navigateTo(page, '/');
    const card = await findApplication(page, company);
    await card.getByRole('button', { name: DE.board.deleteJob }).click();
    await page.getByRole('dialog').getByRole('button', { name: DE.board.confirmDelete }).click();
    await expect(card).toHaveCount(0, { timeout: 10000 });
}

test.describe('Dashboard', () => {
    test.beforeEach(async ({ page }) => {
        await navigateTo(page, '/stats');
    });

    test('should display dashboard title and subtitle', async ({ page }) => {
        await expect(page.getByRole('heading', { level: 1, name: DE.dashboard.title })).toBeVisible({ timeout: 10000 });
        await expect(page.locator('h1')).toHaveCount(1);
        await expect(page.getByText(DE.dashboard.subtitle)).toBeVisible();
    });

    test('should display funnel chart section', async ({ page }) => {
        await expect(page.getByText(DE.dashboard.funnel)).toBeVisible({ timeout: 10000 });
    });

    test('should display the selected-period activity sections', async ({ page }) => {
        await expect(page.getByText(DE.dashboard.analyticsTitle)).toBeVisible({ timeout: 10000 });
        await expect(page.getByTestId('analytics-period')).toHaveValue('last_8_weeks');
        await expect(page.getByTestId('analytics-grain-week')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('analytics-total-added')).toBeVisible();
        await expect(page.getByTestId('analytics-total-applied')).toBeVisible();
        await expect(page.getByTestId('analytics-total-rejected')).toBeVisible();
        await expect(page.getByTestId('analytics-total-interviews')).toBeVisible();
        await expect(page.getByText(DE.dashboard.rejectionDepth)).toBeVisible();
    });

    test('should update the selected period and grain controls', async ({ page }) => {
        const period = page.getByTestId('analytics-period');
        const presets = ['this_week', 'last_4_weeks', 'last_8_weeks', 'last_3_months', 'this_year', 'all_time'];

        for (const preset of presets) {
            await period.selectOption(preset);
            await expect(period).toHaveValue(preset);
        }

        await page.getByTestId('analytics-grain-day').click();
        await expect(page.getByTestId('analytics-grain-day')).toHaveAttribute('aria-pressed', 'true');
        await page.getByTestId('analytics-grain-month').click();
        await expect(page.getByTestId('analytics-grain-month')).toHaveAttribute('aria-pressed', 'true');

        await period.selectOption('custom');
        await expect(page.getByLabel(DE.dashboard.from)).toBeVisible();
        await expect(page.getByLabel(DE.dashboard.to)).toBeVisible();
        await expect(page.getByText(DE.dashboard.funnel)).toBeVisible();
        await expect(page.getByText(DE.dashboard.recentActivity)).toBeVisible();
    });

    test('should keep analytics surfaces readable in dark mode', async ({ page }) => {
        const html = page.locator('html');
        const themeButton = page.locator(`button[title="${DE.toggleTheme}"]:visible`).first();
        const isDark = (await html.getAttribute('class'))?.includes('dark') ?? false;
        if (!isDark) {
            await openSettings(page);
            await themeButton.click();
            await page.getByRole('menuitemradio', { name: 'Dunkel', exact: true }).click();
            await closeSettings(page);
        }

        await expect(html).toHaveClass(/dark/);
        await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe('dark');
        await expect(page.getByTestId('analytics-controls')).toBeVisible();
        await expect(page.getByTestId('rejection-depth')).toBeVisible();

        const funnelChart = page.getByTestId('funnel-chart');
        await expect(funnelChart).toBeVisible();
        await expect(funnelChart.locator('.recharts-cartesian-grid line').first()).toHaveAttribute('stroke', '#334155');
        const funnelTick = funnelChart.locator('.recharts-cartesian-axis-tick text').first();
        if (await funnelTick.count()) {
            await expect(funnelTick).toHaveAttribute('fill', '#94a3b8');
        }
        const funnelBar = funnelChart.locator('.recharts-bar-rectangle').first();
        if (await funnelBar.count()) {
            await funnelBar.hover();
            const tooltip = funnelChart.locator('.recharts-default-tooltip');
            await expect(tooltip).toBeVisible();
            await expect(tooltip).toHaveCSS('background-color', 'rgb(30, 41, 59)');
            await expect(tooltip).toContainText('Bewerbungen');
            await expect(tooltip).not.toContainText(DE.dashboard.funnel);
        }

        if (!isDark) {
            await openSettings(page);
            await themeButton.click();
            await page.getByRole('menuitemradio', { name: 'Hell', exact: true }).click();
        }
    });

    test('should update chart colors when the system theme changes', async ({ page }) => {
        await page.emulateMedia({ colorScheme: 'light' });
        await openSettings(page);
        await page.locator(`button[title="${DE.toggleTheme}"]:visible`).first().click();
        await page.getByRole('menuitemradio', { name: 'System', exact: true }).click();
        await closeSettings(page);

        const chart = page.getByTestId('activity-chart');
        const grid = chart.locator('.recharts-cartesian-grid line').first();
        const tick = chart.locator('.recharts-cartesian-axis-tick text').first();
        await expect(chart).toBeVisible({ timeout: 10000 });
        await expect(page.locator('html')).not.toHaveClass(/dark/);
        await expect(grid).toHaveAttribute('stroke', '#e5e7eb');
        await expect(tick).toHaveAttribute('fill', '#6b7280');

        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(page.locator('html')).toHaveClass(/dark/);
        await expect(grid).toHaveAttribute('stroke', '#334155');
        await expect(tick).toHaveAttribute('fill', '#94a3b8');

        await page.emulateMedia({ colorScheme: 'light' });
        await expect(page.locator('html')).not.toHaveClass(/dark/);
        await expect(grid).toHaveAttribute('stroke', '#e5e7eb');
        await expect(tick).toHaveAttribute('fill', '#6b7280');
    });

    test('should localize the replacement analytics section in English', async ({ page, isMobile }) => {
        test.skip(isMobile, 'The desktop sidebar exposes the stable EN language control.');

        await page.getByRole('button', { name: 'EN', exact: true }).click();
        await expect(page.getByText(EN.dashboard.title)).toBeVisible();
        await expect(page.getByText(EN.dashboard.analyticsTitle)).toBeVisible();
        await page.getByTestId('analytics-total-added').click();
        await expect(page.getByText(EN.dashboard.jobsInPeriod)).toBeVisible();
        await expect(page.getByTestId('analytics-period')).toHaveValue('last_8_weeks');
    });

    test('should update the added series after creating a Job Application', async ({ page, isMobile }) => {
        test.skip(isMobile, 'The mutation flow is covered on the desktop dashboard path.');

        const chart = page.getByTestId('activity-chart');
        await expect(chart).toBeVisible({ timeout: 10000 });
        const initialCount = Number(await chart.getAttribute('data-added-count'));
        const company = `Analytics Smoke ${Date.now()}`;

        await navigateTo(page, '/');
        await page.getByRole('button', { name: DE.board.addJob }).click();
        await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill(company);
        await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Analytics Smoke Test');
        await saveJob(page, company);

        await navigateTo(page, '/stats');
        const updatedChart = page.getByTestId('activity-chart');
        await expect.poll(
            async () => Number(await updatedChart.getAttribute('data-added-count')),
            { timeout: 10000 }
        ).toBeGreaterThanOrEqual(initialCount + 1);

        await deleteTestApplication(page, company);
    });

    test('should list a newly created Job Application when filtered and omit activity badges', async ({ page, isMobile }) => {
        test.skip(isMobile, 'The mutation flow is covered on the desktop dashboard path.');

        const company = `Analytics Job ${Date.now()}`;
        await navigateTo(page, '/');
        await page.getByRole('button', { name: DE.board.addJob }).click();
        await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill(company);
        await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Analytics Row Test');
        await saveJob(page, company);

        await navigateTo(page, '/stats');
        await page.getByTestId('analytics-total-added').click();
        await expect(page.getByText(DE.dashboard.jobsInPeriod)).toBeVisible({ timeout: 10000 });
        await expect(page.getByTestId('analytics-job-list')).toBeVisible({ timeout: 10000 });

        const row = page.getByTestId('analytics-job-row').filter({ hasText: company });
        await expect(row).toBeVisible({ timeout: 10000 });
        await expect(row.getByTestId('analytics-badge-added')).toHaveCount(0);

        await deleteTestApplication(page, company);
    });

    test('should filter the analytics job list via period-total cards', async ({ page, isMobile }) => {
        test.skip(isMobile, 'The mutation flow is covered on the desktop dashboard path.');

        const company = `Analytics Filter ${Date.now()}`;
        await navigateTo(page, '/');
        await page.getByRole('button', { name: DE.board.addJob }).click();
        await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill(company);
        await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Analytics Filter Test');
        await saveJob(page, company);

        await navigateTo(page, '/stats');
        await expect(page.getByTestId('analytics-jobs')).toHaveCount(0);

        const addedCard = page.getByTestId('analytics-total-added');
        const rejectedCard = page.getByTestId('analytics-total-rejected');

        await addedCard.click();
        await expect(addedCard).toHaveAttribute('aria-pressed', 'true');
        const row = page.getByTestId('analytics-job-row').filter({ hasText: company });
        await expect(row).toBeVisible({ timeout: 10000 });

        // Switch to rejected filter: job without rejection disappears
        await rejectedCard.click();
        await expect(rejectedCard).toHaveAttribute('aria-pressed', 'true');
        await expect(addedCard).toHaveAttribute('aria-pressed', 'false');
        await expect(row).toHaveCount(0);

        // Click active card again to clear filter: list hides
        await rejectedCard.click();
        await expect(rejectedCard).toHaveAttribute('aria-pressed', 'false');
        await expect(page.getByTestId('analytics-jobs')).toHaveCount(0);

        await deleteTestApplication(page, company);
    });

    test('should keep the filter active across period changes and not change card values', async ({ page }) => {
        await navigateTo(page, '/stats');
        // Pin a custom range with no data so card values are stable and free of
        // cross-project interference (concurrent tests share the test user's board).
        await page.getByTestId('analytics-period').selectOption('custom');
        await page.getByLabel(DE.dashboard.from).fill('2020-01-01');
        await page.getByLabel(DE.dashboard.to).fill('2020-01-02');
        await expect(page.getByTestId('activity-chart')).toBeVisible({ timeout: 10000 });

        const addedCard = page.getByTestId('analytics-total-added');
        const rejectedCard = page.getByTestId('analytics-total-rejected');

        // Card values are unchanged by filtering: 0 stays 0 after a filter is applied.
        await expect(addedCard.locator('p.text-xl')).toHaveText('0');
        await rejectedCard.click();
        await expect(rejectedCard).toHaveAttribute('aria-pressed', 'true');
        await expect(addedCard).toHaveAttribute('aria-pressed', 'false');
        await expect(addedCard.locator('p.text-xl')).toHaveText('0');

        // The filter persists across a Selected Period preset change.
        await page.getByTestId('analytics-period').selectOption('this_week');
        await expect(rejectedCard).toHaveAttribute('aria-pressed', 'true');

        // With the filter still active, an invalid custom range yields no matches -> empty state.
        await page.getByTestId('analytics-period').selectOption('custom');
        await page.getByLabel(DE.dashboard.from).fill('2026-01-10');
        await page.getByLabel(DE.dashboard.to).fill('2026-01-01');
        await expect(page.getByTestId('analytics-job-list-empty')).toBeVisible({ timeout: 10000 });
        await expect(rejectedCard).toHaveAttribute('aria-pressed', 'true');
    });

    test('should open a read-only job details modal from the analytics job list', async ({ page, isMobile }) => {
        test.skip(isMobile, 'The mutation flow is covered on the desktop dashboard path.');

        const company = `Analytics Modal ${Date.now()}`;
        await navigateTo(page, '/');
        await page.getByRole('button', { name: DE.board.addJob }).click();
        await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill(company);
        await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Analytics Modal Test');
        await saveJob(page, company);

        await navigateTo(page, '/stats');
        await page.getByTestId('analytics-total-added').click();
        const row = page.getByTestId('analytics-job-row').filter({ hasText: company });
        await expect(row).toBeVisible({ timeout: 10000 });

        const modal = page.locator('.fixed.inset-0');

        // Row click opens the job details modal in view mode.
        await row.click();
        await expect(modal.getByText(DE.board.viewJob)).toBeVisible({ timeout: 10000 });
        // No edit action is offered from analytics.
        await expect(modal.getByRole('button', { name: DE.board.edit })).toHaveCount(0);

        // Escape dismisses.
        await page.keyboard.press('Escape');
        await expect(modal.getByText(DE.board.viewJob)).toHaveCount(0);

        // Reopen and dismiss via the Close button.
        await row.click();
        await expect(modal.getByText(DE.board.viewJob)).toBeVisible({ timeout: 10000 });
        await modal.getByRole('button', { name: DE.board.close, exact: true }).click();
        await expect(modal.getByText(DE.board.viewJob)).toHaveCount(0);

        await deleteTestApplication(page, company);
    });

    test('should show the job-list empty state for an invalid custom range', async ({ page }) => {
        await navigateTo(page, '/stats');
        await page.getByTestId('analytics-total-added').click();
        await page.getByTestId('analytics-period').selectOption('custom');
        // Invalid range (to before from) resolves to an empty period deterministically.
        await page.getByLabel(DE.dashboard.from).fill('2026-01-10');
        await page.getByLabel(DE.dashboard.to).fill('2026-01-01');
        const empty = page.getByTestId('analytics-job-list-empty');
        await expect(empty).toBeVisible({ timeout: 10000 });
        await expect(empty).toContainText(DE.dashboard.noApplicationDataInPeriod);
    });

    test('should allow toggling rejection depth cards and opening job details modal from rejection job list', async ({ page, isMobile }) => {
        test.skip(isMobile, 'The mutation flow is covered on the desktop dashboard path.');

        const company = `Rejection Depth Modal ${Date.now()}`;
        await navigateTo(page, '/');
        await page.getByRole('button', { name: DE.board.addJob }).click();
        await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill(company);
        await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Rejection Depth Test');
        await page.getByRole('combobox').selectOption('REJECTED');
        await saveJob(page, company);

        await navigateTo(page, '/stats');
        await expect(page.getByTestId('rejection-depth')).toBeVisible({ timeout: 10000 });

        const zeroCard = page.getByTestId('rejection-depth-total-zero');
        const oneCard = page.getByTestId('rejection-depth-total-one');

        await expect(zeroCard).toHaveAttribute('aria-pressed', 'false');
        await expect(oneCard).toHaveAttribute('aria-pressed', 'false');
        await expect(page.getByTestId('rejection-depth-jobs')).toHaveCount(0);

        // Click zero rounds card to toggle on
        await zeroCard.click();
        await expect(zeroCard).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('rejection-depth-jobs')).toBeVisible({ timeout: 10000 });

        // Verify job row appears in rejection list and opens read-only JobModal when clicked
        const row = page.getByTestId('rejection-depth-job-row').filter({ hasText: company });
        await expect(row).toBeVisible({ timeout: 10000 });

        const modal = page.locator('.fixed.inset-0');
        await row.click();
        await expect(modal.getByText(DE.board.viewJob)).toBeVisible({ timeout: 10000 });
        await expect(modal.getByRole('button', { name: DE.board.edit })).toHaveCount(0);
        await modal.getByRole('button', { name: DE.board.close, exact: true }).click();
        await expect(modal.getByText(DE.board.viewJob)).toHaveCount(0);

        // Switch to one round card
        await oneCard.click();
        await expect(oneCard).toHaveAttribute('aria-pressed', 'true');
        await expect(zeroCard).toHaveAttribute('aria-pressed', 'false');

        // Click active card again to deselect
        await oneCard.click();
        await expect(oneCard).toHaveAttribute('aria-pressed', 'false');
        await expect(page.getByTestId('rejection-depth-jobs')).toHaveCount(0);

        // Clean up created job
        await deleteTestApplication(page, company);
    });

    test('should display recent activity section', async ({ page }) => {
        const heading = page.getByRole('heading', { level: 2, name: DE.dashboard.recentActivity });
        await expect(heading).toBeVisible({ timeout: 10000 });
        const card = heading.locator('..');
        await expect(card).not.toContainText(/\b\d{4}-\d{2}-\d{2}\b/);
    });
});

test.describe('Dashboard console hygiene', () => {
    test('should mount /stats without console errors', async ({ page }) => {
        const consoleErrors: string[] = [];
        page.on('console', (msg) => {
            if (msg.type() === 'error') {
                consoleErrors.push(msg.text());
            }
        });

        await navigateTo(page, '/stats');
        await expect(page.getByRole('heading', { level: 1, name: DE.dashboard.title })).toBeVisible({ timeout: 10000 });
        await expect(page.getByTestId('activity-chart')).toBeVisible({ timeout: 10000 });

        expect(consoleErrors).toEqual([]);
    });
});

test.describe('Dashboard redesigned analytics (deterministic)', () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    const USER_ID = '00000000-0000-4000-8000-000000000077';
    const makeDbJob = (
        id: string,
        status: string,
        company: string,
        position: string,
        dateAdded = '2026-12-01',
        lastUpdated = dateAdded
    ) => ({
        id,
        user_id: USER_ID,
        company,
        position,
        location: 'Remote',
        status,
        date_added: dateAdded,
        last_updated: lastUpdated,
        updated_at: `${lastUpdated}T10:00:00Z`,
        notes: '',
        salary: null,
        link: null,
    });

    const makeDbEvent = (
        id: string,
        jobId: string,
        fromStatus: string | null,
        toStatus: string,
        occurredOn: string,
        backfilled = false,
        createdAt = `${occurredOn}T10:00:00Z`
    ) => ({
        id,
        job_id: jobId,
        user_id: USER_ID,
        from_status: fromStatus,
        to_status: toStatus,
        occurred_on: occurredOn,
        created_at: createdAt,
        backfilled,
    });

    test('distinguishes current snapshot KPIs from period cohort rates, supports drill-downs and restores focus', async ({ page }) => {
        const state = await setupMockSupabase(page);
        await page.clock.setFixedTime(new Date(2026, 11, 12, 12, 0));

        state.jobs = [
            makeDbJob('job-new-1', 'APPLIED', 'Nordic Cloud GmbH', 'Frontend Engineer', '2026-12-08'),
            makeDbJob('job-new-2', 'INTERVIEW', 'Alpine AI AG', 'Staff UI Engineer', '2026-12-09', '2026-12-10'),
            makeDbJob('job-old-offer', 'OFFER', 'Legacy Systems GmbH', 'Principal Engineer', '2026-08-01', '2026-08-15'),
            makeDbJob('job-to-apply', 'TO_APPLY', 'Draft Labs', 'Product Engineer', '2026-12-05'),
            makeDbJob('job-research', 'RESEARCH', 'Idea Corp', 'Architect', '2026-12-02'),
            makeDbJob('job-rejected', 'REJECTED', 'Closed Inc', 'Developer', '2026-12-01', '2026-12-04'),
        ];
        state.events = [
            makeDbEvent('ev-1', 'job-new-1', 'TO_APPLY', 'APPLIED', '2026-12-08'),
            makeDbEvent('ev-2', 'job-new-2', null, 'APPLIED', '2026-12-09'),
            makeDbEvent('ev-3', 'job-new-2', 'APPLIED', 'INTERVIEW', '2026-12-10'),
            // Legacy backfilled job in OFFER without an OFFER event -> must not infer offer, must flag legacy history
            makeDbEvent('ev-4', 'job-old-offer', 'RESEARCH', 'APPLIED', '2026-08-01', true),
            makeDbEvent('ev-5', 'job-rejected', 'APPLIED', 'REJECTED', '2026-12-04'),
        ];
        state.rounds = [
            {
                id: 'round-legacy-1',
                job_id: 'job-old-offer',
                round_name: 'Final Panel',
                interview_date: '2026-08-10',
                start_time: '14:00:00',
                status: 'completed',
            },
        ];

        await page.goto('/stats');
        await expect(page.getByRole('heading', { level: 1, name: DE.dashboard.title })).toBeVisible({ timeout: 10000 });

        // Snapshot KPIs: Active Pipeline = TO_APPLY + APPLIED + INTERVIEW + OFFER = 4; Active Interviews = 1
        await expect(page.getByTestId('kpi-active-pipeline-value')).toHaveText('4');
        await expect(page.getByTestId('kpi-active-interviews-value')).toHaveText('1');

        // Default period (last_8_weeks: 2026-10-19..2026-12-12): 2 submissions (job-new-1, job-new-2), 1 interview, 0 offers
        await expect(page.getByTestId('kpi-interview-rate-value')).toHaveText('50 %');
        await expect(page.getByTestId('kpi-interview-rate-ratio')).toContainText('1 von 2');
        await expect(page.getByTestId('kpi-offer-rate-value')).toHaveText('0 %');
        await expect(page.getByTestId('kpi-offer-rate-ratio')).toContainText('0 von 2');
        await expect(page.getByTestId('kpi-legacy-history-note')).toHaveCount(0);

        // Changing Grain changes activity grouping only — snapshot and cohort KPIs do not change
        await page.getByTestId('analytics-grain-day').click();
        await expect(page.getByTestId('kpi-active-pipeline-value')).toHaveText('4');
        await expect(page.getByTestId('kpi-interview-rate-value')).toHaveText('50 %');

        // Switching to All Time includes the legacy backfilled job -> 2/3 interview (via completed round), 0/3 offer (never inferred)
        await page.getByTestId('analytics-period').selectOption('all_time');
        await expect(page.getByTestId('kpi-active-pipeline-value')).toHaveText('4');
        await expect(page.getByTestId('kpi-active-interviews-value')).toHaveText('1');
        await expect(page.getByTestId('kpi-interview-rate-value')).toHaveText('66,7 %');
        await expect(page.getByTestId('kpi-interview-rate-ratio')).toContainText('2 von 3');
        await expect(page.getByTestId('kpi-offer-rate-value')).toHaveText('0 %');
        await expect(page.getByTestId('kpi-offer-rate-ratio')).toContainText('0 von 3');
        await expect(page.getByTestId('kpi-interview-rate-legacy-badge')).toBeVisible();
        await expect(page.getByTestId('kpi-offer-rate-legacy-badge')).toBeVisible();
        await expect(page.getByTestId('kpi-legacy-history-note')).toBeVisible();

        // Empty period yields — (no submissions), while snapshot KPIs remain unchanged
        await page.getByTestId('analytics-period').selectOption('custom');
        await page.getByLabel(DE.dashboard.from).fill('2025-01-01');
        await page.getByLabel(DE.dashboard.to).fill('2025-01-07');
        await expect(page.getByTestId('kpi-active-pipeline-value')).toHaveText('4');
        await expect(page.getByTestId('kpi-active-interviews-value')).toHaveText('1');
        await expect(page.getByTestId('kpi-interview-rate-value')).toHaveText('—');
        await expect(page.getByTestId('kpi-offer-rate-value')).toHaveText('—');

        // Switch back to last_8_weeks and test drill-downs on all 4 KPIs + read-only modal + focus restoration
        await page.getByTestId('analytics-period').selectOption('last_8_weeks');
        await page.getByTestId('kpi-active-pipeline').click();
        await expect(page.getByTestId('kpi-drilldown')).toBeVisible();
        await expect(page.getByTestId('kpi-drilldown-description')).toContainText('4');
        await expect(page.getByTestId('kpi-drilldown-row')).toHaveCount(4);

        await page.getByTestId('kpi-interview-rate').click();
        await expect(page.getByTestId('kpi-drilldown-row')).toHaveCount(1);
        await expect(page.getByTestId('kpi-drilldown-row').first()).toContainText('Alpine AI AG');

        // Toggle cohort tab to inspect all submitted applications
        await page.getByTestId('kpi-drilldown-tab-cohort').click();
        await expect(page.getByTestId('kpi-drilldown-row')).toHaveCount(2);

        // Open read-only JobModal from drill-down row via keyboard and verify focus restoration
        const firstRow = page.getByTestId('kpi-drilldown-row').first();
        await firstRow.focus();
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('button', { name: DE.board.edit })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(firstRow).toBeFocused();
    });

    test('renders all six statuses with skewed counts (433 vs 1 vs 0) and keeps equal-height desktop cards when activity drill-down opens', async ({ page, isMobile }) => {
        const state = await setupMockSupabase(page);
        if (!process.env.TEST_TAILWIND_PATH) {
            await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
        }
        await page.clock.setFixedTime(new Date(2026, 11, 12, 12, 0));

        const rejectedJobs = Array.from({ length: 433 }, (_, i) =>
            makeDbJob(`rej-${i}`, 'REJECTED', `Company ${i}`, 'Engineer', '2026-11-01', '2026-11-05')
        );
        state.jobs = [
            ...rejectedJobs,
            makeDbJob('int-1', 'INTERVIEW', 'Solo Interview GmbH', 'Lead Engineer', '2026-12-05', '2026-12-10'),
        ];
        state.events = [
            makeDbEvent('ev-int-add', 'int-1', null, 'APPLIED', '2026-12-05'),
            makeDbEvent('ev-int-move', 'int-1', 'APPLIED', 'INTERVIEW', '2026-12-10'),
        ];

        await page.goto('/stats');
        const funnel = page.getByTestId('funnel-chart');
        await expect(funnel).toBeVisible({ timeout: 10000 });

        // All 6 German labels and inline counts (433, 1, 0) are visible without hovering
        for (const label of DE.board.columns) {
            await expect(funnel).toContainText(label);
        }
        await expect(funnel).toContainText('433');
        await expect(funnel).toContainText('1');
        await expect(funnel).toContainText('0');
        // No adjacent-status percentage conversion badges in Pipeline Distribution
        await expect(funnel).not.toContainText('%');

        // Expanding the activity drill-down renders outside the chart grid.
        await page.getByTestId('analytics-total-applied').click();
        await expect(page.getByTestId('analytics-jobs')).toBeVisible();
        const isInsidePrimaryRow = await page.getByTestId('analytics-primary-row').getByTestId('analytics-jobs').count();
        expect(isInsidePrimaryRow).toBe(0);

        if (!isMobile) {
            const desktopLayout = await page.evaluate(() => matchMedia('(min-width: 1024px)').matches);
            const kpis = await page.getByTestId('kpi-strip').locator('> button').evaluateAll(
                elements => elements.map(el => {
                    const { top, height } = el.getBoundingClientRect();
                    return { top: Math.round(top), height: Math.round(height) };
                })
            );
            expect(kpis).toHaveLength(4);
            const kpiRows = [...new Set(kpis.map(kpi => kpi.top))];
            expect(kpiRows).toHaveLength(desktopLayout ? 1 : 2);
            for (const top of kpiRows) {
                const heights = kpis.filter(kpi => kpi.top === top).map(kpi => kpi.height);
                expect(heights).toHaveLength(desktopLayout ? 4 : 2);
                expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(2);
            }

            const charts = await page.getByTestId('analytics-primary-row').locator('> section').evaluateAll(
                elements => elements.map(el => {
                    const { top, bottom, height } = el.getBoundingClientRect();
                    return { top: Math.round(top), bottom: Math.round(bottom), height: Math.round(height) };
                })
            );
            expect(charts).toHaveLength(2);
            if (desktopLayout) {
                expect(charts[0].top).toBe(charts[1].top);
                expect(Math.abs(charts[0].height - charts[1].height)).toBeLessThanOrEqual(2);
            } else {
                expect(charts[1].top).toBeGreaterThanOrEqual(charts[0].bottom);
            }
        }
    });

    test('shows five latest non-future Recent Transitions with rounds, approximate dates, modal details and Timeline link', async ({ page }) => {
        const state = await setupMockSupabase(page);
        await page.clock.setFixedTime(new Date(2026, 11, 12, 12, 0));

        state.jobs = [
            makeDbJob('job-1', 'INTERVIEW', 'Alpha Tech', 'Frontend Engineer', '2026-11-01', '2026-12-11'),
            makeDbJob('job-2', 'APPLIED', 'Beta Cloud', 'Backend Engineer', '2026-11-02', '2026-12-10'),
        ];
        state.events = [
            makeDbEvent('ev-future', 'job-1', 'INTERVIEW', 'OFFER', '2026-12-20', false),
            makeDbEvent('ev-1', 'job-1', 'APPLIED', 'INTERVIEW', '2026-12-11', false),
            makeDbEvent('ev-2', 'job-2', 'RESEARCH', 'APPLIED', '2026-12-10', true),
            makeDbEvent('ev-3', 'job-1', null, 'RESEARCH', '2026-12-08', false),
            makeDbEvent('ev-4', 'job-2', null, 'RESEARCH', '2026-12-07', false),
            makeDbEvent('ev-5-older', 'job-1', 'RESEARCH', 'TO_APPLY', '2026-12-01', false),
        ];
        state.rounds = [
            {
                id: 'round-future-scheduled',
                job_id: 'job-1',
                round_name: 'Future Panel',
                interview_date: '2026-12-25',
                start_time: '15:00:00',
                status: 'scheduled',
            },
            {
                id: 'round-past-completed',
                job_id: 'job-1',
                round_name: 'Tech Screen',
                interview_date: '2026-12-09',
                start_time: '11:00:00',
                status: 'completed',
            },
        ];

        await page.goto('/stats');
        const section = page.getByTestId('recent-transitions');
        await expect(section).toBeVisible({ timeout: 10000 });
        await expect(section).toContainText(DE.dashboard.scopeAllHistory);

        const rows = section.getByTestId('recent-transition-row');
        await expect(rows).toHaveCount(5);

        // Excludes future entries and raw ISO dates
        await expect(section).not.toContainText('Future Panel');
        await expect(section).not.toContainText(/\b\d{4}-\d{2}-\d{2}\b/);

        // Distinguishes round entry from transition entries and marks backfilled approximate date
        await expect(section.locator('[data-entry-kind="round"]')).toHaveCount(1);
        await expect(section.locator('[data-entry-kind="round"]')).toContainText('Tech Screen');
        await expect(section.locator('[data-entry-kind="transition"]')).toHaveCount(4);
        await expect(section.getByTestId('recent-transition-approximate')).toHaveCount(1);
        await expect(section.getByTestId('recent-transition-approximate')).toHaveText(TRANSLATIONS.de.timeline.approximate);

        // Opens read-only JobModal in place and restores focus
        await rows.first().click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('Alpha Tech');
        await expect(dialog.getByRole('button', { name: DE.board.edit })).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(rows.first()).toBeFocused();

        // Links to Timeline
        await section.getByTestId('recent-transitions-timeline-link').click();
        await expect(page).toHaveURL(/\/timeline$/);
        await expect(page.getByRole('heading', { level: 1, name: DE.timeline.title })).toBeVisible();
    });

    test('distinguishes loading, failure and empty results cleanly', async ({ page }) => {
        const state = await setupMockSupabase(page);
        state.jobs = [];
        state.events = [];

        let releaseEvents: () => void = () => {};
        const waitForEvents = new Promise<void>(resolve => { releaseEvents = resolve; });
        await page.route('**/rest/v1/application_events?*', async route => {
            await waitForEvents;
            await route.fallback();
        });

        await page.goto('/stats', { waitUntil: 'domcontentloaded' });
        await expect(page.getByRole('status').first()).toBeVisible({ timeout: 10000 });
        releaseEvents();

        await expect(page.getByTestId('kpi-active-pipeline-value')).toHaveText('0');
        await expect(page.getByTestId('kpi-interview-rate-value')).toHaveText('—');
        await expect(page.getByTestId('kpi-offer-rate-value')).toHaveText('—');
        await expect(page.getByTestId('funnel-empty')).toBeVisible();
        await expect(page.getByTestId('recent-transitions-empty')).toBeVisible();

        // Failure state shows alerts and never pretends data is empty
        await page.unroute('**/rest/v1/application_events?*');
        state.failAt = 0;
        await page.reload();
        await expect(page.getByRole('alert').first()).toBeVisible({ timeout: 10000 });
        await expect(page.getByTestId('recent-transitions-empty')).toHaveCount(0);
    });

    test('supports DE/EN, light/dark themes, long labels and responsive viewports without horizontal overflow or console errors', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        page.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
        });

        const state = await setupMockSupabase(page);
        if (!process.env.TEST_TAILWIND_PATH) {
            await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
        }
        await page.clock.setFixedTime(new Date(2026, 11, 12, 12, 0));

        state.jobs = [
            makeDbJob('job-long', 'INTERVIEW', 'International Enterprise Solutions GmbH & Co. KG', 'Principal Distributed Systems & Frontend Platform Engineer', '2026-12-01', '2026-12-10'),
        ];
        state.events = [
            makeDbEvent('ev-long-1', 'job-long', null, 'APPLIED', '2026-12-01', true),
            makeDbEvent('ev-long-2', 'job-long', 'APPLIED', 'INTERVIEW', '2026-12-10', false),
        ];

        await page.goto('/stats');
        await expect(page.getByTestId('activity-chart')).toBeVisible({ timeout: 10000 });

        for (const [width, height] of [[1440, 900], [1280, 720], [768, 1024], [390, 844], [360, 800]]) {
            await page.setViewportSize({ width, height });
            const lang = [1440, 768, 360].includes(width) ? 'de' : 'en';
            const theme = lang === 'de' ? 'light' : 'dark';

            await page.evaluate(({ lang, theme }) => {
                localStorage.setItem('career_track_language', lang);
                localStorage.setItem('career_track_theme', theme);
            }, { lang, theme });
            await page.goto('/stats');

            const expectedTitle = lang === 'de' ? DE.dashboard.title : EN.dashboard.title;
            await expect(page.getByRole('heading', { level: 1, name: expectedTitle })).toBeVisible({ timeout: 10000 });
            await expect(page.getByTestId('activity-chart')).toBeVisible({ timeout: 10000 });
            await expect(page.locator('html')).toHaveAttribute('lang', lang);
            expect(await page.locator('html').evaluate(el => el.classList.contains('dark'))).toBe(theme === 'dark');

            // Verify dark/light chart colors update properly
            const expectedGrid = theme === 'dark' ? '#334155' : '#e5e7eb';
            const expectedTick = theme === 'dark' ? '#94a3b8' : '#6b7280';
            await expect(page.getByTestId('funnel-chart').locator('.recharts-cartesian-grid line').first()).toHaveAttribute('stroke', expectedGrid);
            await expect(page.getByTestId('funnel-chart').locator('.recharts-cartesian-axis-tick text').first()).toHaveAttribute('fill', expectedTick);
            await expect(page.getByTestId('activity-chart').locator('.recharts-cartesian-grid line').first()).toHaveAttribute('stroke', expectedGrid);

            // Verify no page-level horizontal overflow
            expect(await page.locator('main').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        }

        expect(errors).toEqual([]);
    });
});
