import { Page } from '@playwright/test';
import { formatLocalDate } from '../src/lib/date';

export function rangeHeaders(total: number, offset = 0, size = total) {
    const range = size ? `${offset}-${offset + size - 1}` : '*';
    return {
        'Access-Control-Expose-Headers': 'Content-Range',
        'Content-Range': `${range}/${total}`,
    };
}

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

export interface MockSupabaseOptions {
    userId?: string;
    email?: string;
    nowMs?: number;
}

export async function setupMockSupabase(page: Page, options: MockSupabaseOptions = {}) {
    const activeUser = {
        ...user,
        id: options.userId ?? user.id,
        email: options.email ?? user.email,
    };
    const baseMs = Math.max(Date.now(), options.nowMs ?? 0);
    const expiresAt = Math.floor(baseMs / 1000) + 86400 * 30;
    const accessToken = [
        'eyJhbGciOiJIUzI1NiJ9',
        Buffer.from(JSON.stringify({ exp: expiresAt, sub: activeUser.id })).toString('base64url'),
        'test-signature',
    ].join('.');
    const session = {
        access_token: accessToken,
        refresh_token: 'test-refresh-token',
        expires_at: expiresAt,
        expires_in: 86400 * 30,
        token_type: 'bearer',
        user: activeUser,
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
        userId: activeUser.id,
        cap: 1000,
        offsets: [] as number[],
        failAt: -1,
        failJobs: false,
        failRounds: false,
        jobs: [
            {
                id: initialJobId,
                user_id: activeUser.id,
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
                user_id: activeUser.id,
                from_status: null,
                to_status: 'RESEARCH',
                occurred_on: today,
                created_at: today + 'T10:00:00Z',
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
            if (url.hostname === 'cdn.tailwindcss.com') {
                if (process.env.TEST_TAILWIND_PATH) {
                    await route.fulfill({ path: process.env.TEST_TAILWIND_PATH, contentType: 'application/javascript' });
                } else {
                    await route.fulfill({ contentType: 'application/javascript', body: 'window.tailwind = {};' });
                }
                return;
            }
            await route.fulfill({ status: 204 });
            return;
        }

        const method = request.method();
        const offset = Number(url.searchParams.get('offset'));
        const respond = (rows: unknown[]) => {
            const size = Math.min(state.cap, Number(url.searchParams.get('limit') || 1000));
            const json = rows.slice(offset, offset + size);
            return route.fulfill({ json, headers: rangeHeaders(rows.length, offset, json.length) });
        };

        if (url.pathname === '/auth/v1/user') {
            await route.fulfill({ contentType: 'application/json', body: JSON.stringify(activeUser) });
            return;
        }

        if (url.pathname === '/rest/v1/jobs') {
            if (method === 'GET') {
                state.getCounts.jobs++;
                if (state.failJobs) {
                    await route.fulfill({ status: 500, json: { message: 'Jobs fetch failed' } });
                    return;
                }
                await respond(state.jobs);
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
                    id: `00000000-0000-4000-8000-00000000020${nextIdCounter++}`,
                    job_id: id,
                    user_id: activeUser.id,
                    from_status: null,
                    to_status: created.status,
                    occurred_on: created.date_added,
                    created_at: created.updated_at,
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
                            user_id: activeUser.id,
                            from_status: previousStatus,
                            to_status: payload.status,
                            occurred_on: payload.status_changed_on || today,
                            created_at: updatedAt,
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
            if (method === 'DELETE') {
                const idParam = url.searchParams.get('id');
                const targetId = idParam?.replace(/^eq\./, '');
                state.jobs = state.jobs.filter(job => job.id !== targetId);
                await route.fulfill({ status: 204 });
                return;
            }
        }

        if (url.pathname === '/rest/v1/interview_rounds' && method === 'GET') {
            state.getCounts.interview_rounds++;
            if (state.failRounds) {
                await route.fulfill({ status: 500, json: { message: 'Rounds fetch failed' } });
                return;
            }
            const jobIdParam = url.searchParams.get('job_id');
            const filtered = jobIdParam?.startsWith('eq.')
                ? state.rounds.filter((round) => round.job_id === jobIdParam.slice(3))
                : state.rounds;
            await respond(filtered);
            return;
        }

        if (url.pathname === '/rest/v1/application_events' && method === 'GET') {
            state.getCounts.application_events++;
            state.offsets.push(offset);
            if (offset === state.failAt) {
                await route.fulfill({ status: 500, json: { message: 'Test failure' } });
                return;
            }
            await respond(state.events);
            return;
        }

        await route.fulfill({ contentType: 'application/json', body: JSON.stringify([]) });
    });

    return state;
}
