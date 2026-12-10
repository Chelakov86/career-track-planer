import { test, expect, Page } from '@playwright/test';
import { formatLocalDate } from '../src/lib/date';
import { DE } from './helpers';

test.use({ storageState: { cookies: [], origins: [] } });

const user = {
    id: '00000000-0000-4000-8000-000000000077',
    email: 'network-budget@example.invalid',
    user_metadata: { full_name: 'Network Budget Test' },
    app_metadata: {},
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00Z',
};

const initialJobId = '00000000-0000-4000-8000-000000000101';
const today = formatLocalDate();

async function setupMockSupabase(page: Page) {
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const accessToken = [
        'eyJhbGciOiJIUzI1NiJ9',
        Buffer.from(JSON.stringify({ exp: expiresAt, sub: user.id })).toString('base64url'),
        'test-signature',
    ].join('.');
    const session = {
        access_token: accessToken,
        refresh_token: 'test-refresh-token',
        expires_at: expiresAt,
        expires_in: 3600,
        token_type: 'bearer',
        user,
    };

    await page.addInitScript(({ session }) => {
        localStorage.setItem('sb-netbudget-auth-token', JSON.stringify(session));
    }, { session });

    await page.route('**/src/lib/supabase.ts', route => route.fulfill({
        contentType: 'application/javascript',
        body: `import { createClient } from '/node_modules/.vite/deps/@supabase_supabase-js.js';
            export const supabase = createClient('https://netbudget.supabase.co', 'test-anon-key');`,
    }));

    const state = {
        jobs: [
            {
                id: initialJobId,
                user_id: user.id,
                company: 'Acme Corp',
                position: 'Frontend Engineer',
                location: 'Remote',
                status: 'RESEARCH',
                date_added: today,
                last_updated: today,
                updated_at: `${today}T10:00:00Z`,
                notes: 'Initial notes',
                salary: null,
                link: null,
            },
        ],
        rounds: [] as Record<string, unknown>[],
        events: [
            {
                id: '00000000-0000-4000-8000-000000000201',
                job_id: initialJobId,
                user_id: user.id,
                from_status: null,
                to_status: 'RESEARCH',
                occurred_on: today,
                backfilled: false,
            },
        ],
        getCounts: {
            jobs: 0,
            interview_rounds: 0,
            application_events: 0,
        },
    };

    let nextIdCounter = 2;

    await page.route('https://**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());

        if (url.hostname !== 'netbudget.supabase.co') {
            await route.abort();
            return;
        }

        const method = request.method();

        if (url.pathname === '/auth/v1/user') {
            await route.fulfill({ contentType: 'application/json', body: JSON.stringify(user) });
            return;
        }

        if (url.pathname === '/rest/v1/jobs') {
            if (method === 'GET') {
                state.getCounts.jobs++;
                await route.fulfill({ contentType: 'application/json', body: JSON.stringify(state.jobs) });
                return;
            }
            if (method === 'POST') {
                const payload = request.postDataJSON();
                const id = `00000000-0000-4000-8000-00000000010${nextIdCounter++}`;
                const created = {
                    ...payload,
                    id,
                    updated_at: new Date().toISOString(),
                };
                state.jobs = [created, ...state.jobs];
                // Mirror Postgres AFTER INSERT trigger on jobs
                state.events.push({
                    id: `00000000-0000-4000-8000-00000000020${nextIdCounter}`,
                    job_id: id,
                    user_id: user.id,
                    from_status: null,
                    to_status: created.status,
                    occurred_on: created.date_added,
                    backfilled: false,
                });
                await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(created) });
                return;
            }
            if (method === 'PATCH') {
                const payload = request.postDataJSON();
                const idParam = url.searchParams.get('id');
                const targetId = idParam?.replace(/^eq\./, '');
                const updatedAt = new Date().toISOString();
                state.jobs = state.jobs.map(job => {
                    if (job.id !== targetId) return job;
                    const previousStatus = job.status;
                    const updated = { ...job, ...payload, updated_at: updatedAt };
                    if (payload.status && payload.status !== previousStatus) {
                        state.events.push({
                            id: `00000000-0000-4000-8000-00000000020${nextIdCounter++}`,
                            job_id: job.id,
                            user_id: user.id,
                            from_status: previousStatus,
                            to_status: payload.status,
                            occurred_on: payload.status_changed_on || today,
                            backfilled: false,
                        });
                    }
                    return updated;
                });
                await route.fulfill({
                    contentType: 'application/json',
                    body: JSON.stringify({ updated_at: updatedAt }),
                });
                return;
            }
        }

        if (url.pathname === '/rest/v1/interview_rounds' && method === 'GET') {
            state.getCounts.interview_rounds++;
            await route.fulfill({ contentType: 'application/json', body: JSON.stringify(state.rounds) });
            return;
        }

        if (url.pathname === '/rest/v1/application_events' && method === 'GET') {
            state.getCounts.application_events++;
            await route.fulfill({ contentType: 'application/json', body: JSON.stringify(state.events) });
            return;
        }

        await route.fulfill({ contentType: 'application/json', body: JSON.stringify([]) });
    });

    return state;
}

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

    // Navigate /stats -> / -> /stats with no mutations -> Event Log stays cached.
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
});
