import { Page } from '@playwright/test';
import { formatLocalDate } from '../src/lib/date';
import { normalizeCompanyName } from '../src/lib/companyMonogram';
import { normalizeCompanyWebsite } from '../src/lib/companyDomain';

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
    seedInitialCompany?: boolean;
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
            export const supabase = createClient('https://netbudget.supabase.co', 'test-anon-key');
            window.__mockSupabase = supabase;`,
    }));

    const initialCompanyId = '00000000-0000-4000-8000-000000000300';
    const seedInitialCompany = options.seedInitialCompany ?? true;
    const state = {
        userId: activeUser.id,
        cap: 1000,
        offsets: [] as number[],
        companyOffsets: [] as number[],
        jobCompanyOffsets: [] as number[],
        failAt: -1,
        failJobs: false,
        delayJobsMs: 0,
        failAddJob: false,
        failRounds: false,
        failCompanies: false,
        failCompaniesAtOffset: -1,
        failJobCompaniesAtOffset: -1,
        failLogoPreference: false,
        logoPreferenceRow: null as { user_id: string; automatic_lookup_enabled: boolean; revision: number } | null,
        companyLogoStates: [] as Array<{
            company_id: string;
            outcome: 'ambiguous' | 'missing';
            candidates: Array<{ name: string; domain: string }>;
        }>,
        logoStorageObjects: {} as Record<string, { body: Buffer; contentType?: string }>,
        logoStorageDelayMs: 0,
        failLogoStoragePaths: new Set<string>(),
        logoStorageGetPaths: [] as string[],
        failAssociateCount: 0,
        failUpdateWebsiteCount: 0,
        postJobsCount: 0,
        patchJobsCount: 0,
        associateCalls: [] as Record<string, unknown>[],
        updateWebsiteCalls: [] as Record<string, unknown>[],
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
        companies: (seedInitialCompany
            ? [
                {
                    id: initialCompanyId,
                    user_id: activeUser.id,
                    display_name: 'Acme Corp',
                    normalized_name: 'acme corp',
                    website_domain: null,
                    domain_provenance: null,
                    logo_mode: 'automatic',
                    logo_provider: null,
                    logo_object_path: null,
                    logo_verified_at: null,
                    review_state: 'none',
                    revision: 1,
                    created_at: `${today}T10:00:00Z`,
                    updated_at: `${today}T10:00:00Z`,
                },
            ]
            : []) as Record<string, any>[],
        jobCompanies: (seedInitialCompany
            ? [
                {
                    job_id: initialJobId,
                    user_id: activeUser.id,
                    company_id: initialCompanyId,
                    normalized_company_name_snapshot: 'acme corp',
                    association_source: 'automatic',
                    needs_review: false,
                    domain_hint: null,
                    revision: 1,
                    created_at: `${today}T10:00:00Z`,
                    updated_at: `${today}T10:00:00Z`,
                },
            ]
            : []) as Record<string, any>[],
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
        companyGetCounts: {
            companies: 0,
            job_companies: 0,
            company_logo_preferences: 0,
        },
    };

    let nextIdCounter = 2;
    let nextCompanyCounter = 1;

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
                if (state.delayJobsMs > 0) {
                    await new Promise(resolve => setTimeout(resolve, state.delayJobsMs));
                }
                if (state.failJobs) {
                    await route.fulfill({ status: 500, json: { message: 'Jobs fetch failed' } });
                    return;
                }
                await respond(state.jobs);
                return;
            }
            if (method === 'POST') {
                state.postJobsCount++;
                if (state.failAddJob) {
                    await route.fulfill({ status: 500, json: { message: 'Job insert failed' } });
                    return;
                }
                const payload = request.postDataJSON();
                const id = `00000000-0000-4000-8000-${String(100 + nextIdCounter++).padStart(12, '0')}`;
                const created = {
                    ...payload,
                    id,
                    updated_at: new Date().toISOString(),
                };
                state.jobs = [created, ...state.jobs];
                // Mirror Postgres AFTER INSERT trigger on jobs
                state.events.push({
                    id: `00000000-0000-4000-8000-${String(200 + nextIdCounter++).padStart(12, '0')}`,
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
                state.patchJobsCount++;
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
                // Cascade delete only the association row; retain the Company.
                state.jobCompanies = state.jobCompanies.filter(assoc => assoc.job_id !== targetId);
                await route.fulfill({ status: 204 });
                return;
            }
        }

        if (url.pathname === '/rest/v1/companies' && method === 'GET') {
            state.companyGetCounts.companies++;
            state.companyOffsets.push(offset);
            if (state.failCompanies || offset === state.failCompaniesAtOffset) {
                await route.fulfill({ status: 500, json: { message: 'Companies fetch failed' } });
                return;
            }
            const userIdParam = url.searchParams.get('user_id');
            const filtered = (userIdParam?.startsWith('eq.')
                ? state.companies.filter((company) => company.user_id === userIdParam.slice(3))
                : [...state.companies]
            ).sort((a, b) => String(a.id).localeCompare(String(b.id)));
            await respond(filtered);
            return;
        }

        if (url.pathname === '/rest/v1/job_companies' && method === 'GET') {
            state.companyGetCounts.job_companies++;
            state.jobCompanyOffsets.push(offset);
            if (state.failCompanies || offset === state.failJobCompaniesAtOffset) {
                await route.fulfill({ status: 500, json: { message: 'Job companies fetch failed' } });
                return;
            }
            const userIdParam = url.searchParams.get('user_id');
            const filtered = (userIdParam?.startsWith('eq.')
                ? state.jobCompanies.filter((assoc) => assoc.user_id === userIdParam.slice(3))
                : [...state.jobCompanies]
            ).sort((a, b) => String(a.job_id).localeCompare(String(b.job_id)));
            await respond(filtered);
            return;
        }

        if (url.pathname === '/rest/v1/company_logo_preferences' && method === 'GET') {
            state.companyGetCounts.company_logo_preferences++;
            if (state.failLogoPreference) {
                await route.fulfill({ status: 500, json: { message: 'Preference fetch failed' } });
                return;
            }
            const accept = request.headers()['accept'] ?? '';
            const row =
                state.logoPreferenceRow && state.logoPreferenceRow.user_id === activeUser.id
                    ? state.logoPreferenceRow
                    : null;
            if (accept.includes('application/vnd.pgrst.object+json')) {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify(row),
                });
                return;
            }
            await route.fulfill({ status: 200, json: row ? [row] : [] });
            return;
        }

        if (url.pathname === '/rest/v1/rpc/set_company_logo_preference' && method === 'POST') {
            const { p_expected_user_id, p_expected_revision, p_enabled } = request.postDataJSON();
            const revision = state.logoPreferenceRow?.revision ?? 0;
            if (p_expected_user_id !== activeUser.id || p_expected_revision !== revision) {
                await route.fulfill({ status: 409, json: { code: '40001' } });
                return;
            }
            state.logoPreferenceRow = { user_id: activeUser.id, automatic_lookup_enabled: p_enabled, revision: revision + 1 };
            await route.fulfill({ json: [state.logoPreferenceRow] });
            return;
        }

        if (url.pathname.startsWith('/storage/v1/object/company-logos/') && method === 'GET') {
            const objectPath = decodeURIComponent(
                url.pathname.slice('/storage/v1/object/company-logos/'.length)
            );
            state.logoStorageGetPaths.push(objectPath);
            if (state.logoStorageDelayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, state.logoStorageDelayMs));
            }
            if (state.failLogoStoragePaths.has(objectPath)) {
                await route.fulfill({ status: 500, json: { message: 'Storage download failed' } });
                return;
            }
            const isOwnedCurrentRef = state.companies.some(
                (company) =>
                    company.user_id === activeUser.id &&
                    company.logo_object_path === objectPath
            );
            const stored = state.logoStorageObjects[objectPath];
            if (!isOwnedCurrentRef || !stored) {
                await route.fulfill({ status: 404, json: { message: 'Object not found' } });
                return;
            }
            await route.fulfill({
                status: 200,
                contentType: stored.contentType ?? 'image/webp',
                body: stored.body,
            });
            return;
        }

        if (url.pathname === '/rest/v1/rpc/associate_job_company' && method === 'POST') {
            const payload = (request.postDataJSON() ?? {}) as Record<string, any>;
            state.associateCalls.push(payload);
            if (state.failAssociateCount > 0) {
                state.failAssociateCount--;
                await route.fulfill({ status: 500, json: { message: 'Temporary association failure' } });
                return;
            }

            const job = state.jobs.find((candidate) => candidate.id === payload.p_job_id && candidate.user_id === activeUser.id);
            if (!job) {
                await route.fulfill({ status: 404, json: { message: 'job_not_found' } });
                return;
            }

            const jobNorm = normalizeCompanyName(job.company);
            const expectedNorm = normalizeCompanyName(String(payload.p_expected_company_name ?? ''));
            if (!jobNorm || !expectedNorm) {
                await route.fulfill({ status: 400, json: { message: 'empty_company_name' } });
                return;
            }
            if (jobNorm !== expectedNorm) {
                await route.fulfill({ status: 409, json: { message: 'expected_name_mismatch' } });
                return;
            }

            let mode = payload.p_mode ?? 'automatic';
            const nowIso = new Date().toISOString();
            const existingAssoc = state.jobCompanies.find((assoc) => assoc.job_id === job.id && assoc.user_id === activeUser.id);
            const existingCompanyLinkCount = existingAssoc
                ? state.jobCompanies.filter((a) => a.user_id === activeUser.id && a.company_id === existingAssoc.company_id).length
                : 0;
            const requestedDomainHint = payload.p_domain_hint ? String(payload.p_domain_hint).trim().toLowerCase() : null;

            if (
                mode === 'separate' &&
                existingAssoc &&
                existingAssoc.association_source === 'separated' &&
                existingAssoc.normalized_company_name_snapshot === jobNorm &&
                (existingAssoc.domain_hint ?? null) === requestedDomainHint &&
                ((payload.p_expected_association_revision != null &&
                    payload.p_expected_association_revision === existingAssoc.revision - 1) ||
                    (payload.p_expected_association_revision == null && existingCompanyLinkCount === 1))
            ) {
                mode = 'automatic';
            } else if (
                payload.p_expected_association_revision != null &&
                (!existingAssoc || existingAssoc.revision !== payload.p_expected_association_revision)
            ) {
                await route.fulfill({ status: 409, json: { message: 'association_revision_conflict' } });
                return;
            }

            let company: Record<string, any> | undefined;
            let createdCompany = false;
            let needsReview = false;
            let associationSource = 'automatic';

            if (mode === 'automatic' && existingAssoc) {
                company = state.companies.find((c) => c.id === existingAssoc.company_id && c.user_id === activeUser.id);
                if (company && (existingAssoc.association_source === 'explicit' || existingAssoc.association_source === 'separated')) {
                    if (existingAssoc.normalized_company_name_snapshot !== jobNorm && !existingAssoc.needs_review) {
                        existingAssoc.needs_review = true;
                        existingAssoc.revision += 1;
                        existingAssoc.updated_at = nowIso;
                    }
                    await route.fulfill({
                        contentType: 'application/json',
                        body: JSON.stringify([{
                            job_id: existingAssoc.job_id,
                            company_id: company.id,
                            company_display_name: company.display_name,
                            company_normalized_name: company.normalized_name,
                            company_website_domain: company.website_domain,
                            company_domain_provenance: company.domain_provenance,
                            company_logo_mode: company.logo_mode,
                            company_review_state: company.review_state,
                            company_revision: company.revision,
                            association_source: existingAssoc.association_source,
                            normalized_company_name_snapshot: existingAssoc.normalized_company_name_snapshot,
                            needs_review: existingAssoc.needs_review,
                            domain_hint: existingAssoc.domain_hint,
                            association_revision: existingAssoc.revision,
                            created_company: false,
                        }]),
                    });
                    return;
                }
                if (company && existingAssoc.normalized_company_name_snapshot === jobNorm) {
                    await route.fulfill({
                        contentType: 'application/json',
                        body: JSON.stringify([{
                            job_id: existingAssoc.job_id,
                            company_id: company.id,
                            company_display_name: company.display_name,
                            company_normalized_name: company.normalized_name,
                            company_website_domain: company.website_domain,
                            company_domain_provenance: company.domain_provenance,
                            company_logo_mode: company.logo_mode,
                            company_review_state: company.review_state,
                            company_revision: company.revision,
                            association_source: existingAssoc.association_source,
                            normalized_company_name_snapshot: existingAssoc.normalized_company_name_snapshot,
                            needs_review: existingAssoc.needs_review,
                            domain_hint: existingAssoc.domain_hint,
                            association_revision: existingAssoc.revision,
                            created_company: false,
                        }]),
                    });
                    return;
                }
                company = undefined;
            }

            if (mode === 'select') {
                company = state.companies.find((c) => c.id === payload.p_selected_company_id && c.user_id === activeUser.id);
                if (!company) {
                    await route.fulfill({ status: 404, json: { message: 'company_not_found' } });
                    return;
                }
                if (
                    payload.p_expected_company_revision != null &&
                    company.revision !== payload.p_expected_company_revision
                ) {
                    await route.fulfill({ status: 409, json: { message: 'company_revision_conflict' } });
                    return;
                }
                if (company.review_state === 'conflict') {
                    company.review_state = 'none';
                    company.revision += 1;
                    company.updated_at = nowIso;
                }
                associationSource = 'explicit';
            } else if (mode === 'separate') {
                company = {
                    id: `00000000-0000-4000-8000-${String(300 + nextCompanyCounter++).padStart(12, '0')}`,
                    user_id: activeUser.id,
                    display_name: job.company.trim().replace(/\s+/g, ' '),
                    normalized_name: jobNorm,
                    website_domain: null,
                    domain_provenance: null,
                    logo_mode: 'automatic',
                    logo_provider: null,
                    logo_object_path: null,
                    logo_verified_at: null,
                    review_state: 'none',
                    revision: 1,
                    created_at: nowIso,
                    updated_at: nowIso,
                };
                state.companies.push(company);
                createdCompany = true;
                associationSource = 'separated';
            } else {
                const domainHint = payload.p_domain_hint ? String(payload.p_domain_hint).trim().toLowerCase() : null;
                const nameMatches = state.companies.filter((c) => c.user_id === activeUser.id && c.normalized_name === jobNorm);
                const domainMatches = domainHint
                    ? state.companies.filter(
                        (c) =>
                            c.user_id === activeUser.id &&
                            c.website_domain === domainHint &&
                            (c.domain_provenance === 'user_confirmed' || c.domain_provenance === 'candidate_confirmed')
                    )
                    : [];
                const compatDomainMatches = domainMatches.filter(
                    (c) => c.normalized_name === jobNorm && c.review_state !== 'conflict'
                );

                let isConflict = false;
                if (domainHint && domainMatches.length > 0) {
                    if (compatDomainMatches.length === 1) {
                        company = compatDomainMatches[0];
                    } else {
                        isConflict = true;
                    }
                } else if (nameMatches.length > 1) {
                    isConflict = true;
                } else if (nameMatches.length === 1) {
                    const candidate = nameMatches[0];
                    const hasConflictingPendingHint = Boolean(
                        domainHint &&
                        state.jobCompanies.some(
                            (other) =>
                                other.user_id === activeUser.id &&
                                other.company_id === candidate.id &&
                                other.job_id !== job.id &&
                                other.domain_hint != null &&
                                other.domain_hint !== domainHint
                        )
                    );
                    if (
                        candidate.review_state === 'conflict' ||
                        hasConflictingPendingHint ||
                        (domainHint &&
                            candidate.website_domain &&
                            (candidate.domain_provenance === 'user_confirmed' ||
                                candidate.domain_provenance === 'candidate_confirmed') &&
                            candidate.website_domain !== domainHint)
                    ) {
                        isConflict = true;
                    } else {
                        company = candidate;
                    }
                }

                if (!company) {
                    company = {
                        id: `00000000-0000-4000-8000-${String(300 + nextCompanyCounter++).padStart(12, '0')}`,
                        user_id: activeUser.id,
                        display_name: job.company.trim().replace(/\s+/g, ' '),
                        normalized_name: jobNorm,
                        website_domain: null,
                        domain_provenance: null,
                        logo_mode: 'automatic',
                        review_state: isConflict ? 'conflict' : 'none',
                        revision: 1,
                        created_at: nowIso,
                        updated_at: nowIso,
                    };
                    state.companies.push(company);
                    createdCompany = true;
                    needsReview = isConflict;
                }
            }

            let assoc: Record<string, any>;
            if (existingAssoc) {
                existingAssoc.company_id = company.id;
                existingAssoc.normalized_company_name_snapshot = jobNorm;
                existingAssoc.association_source = associationSource;
                existingAssoc.needs_review = needsReview;
                existingAssoc.domain_hint = payload.p_domain_hint ?? null;
                existingAssoc.revision += 1;
                existingAssoc.updated_at = nowIso;
                assoc = existingAssoc;
            } else {
                assoc = {
                    job_id: job.id,
                    user_id: activeUser.id,
                    company_id: company.id,
                    normalized_company_name_snapshot: jobNorm,
                    association_source: associationSource,
                    needs_review: needsReview,
                    domain_hint: payload.p_domain_hint ?? null,
                    revision: 1,
                    created_at: nowIso,
                    updated_at: nowIso,
                };
                state.jobCompanies.push(assoc);
            }

            await route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify([{
                    job_id: assoc.job_id,
                    company_id: company.id,
                    company_display_name: company.display_name,
                    company_normalized_name: company.normalized_name,
                    company_website_domain: company.website_domain,
                    company_domain_provenance: company.domain_provenance,
                    company_logo_mode: company.logo_mode,
                    company_review_state: company.review_state,
                    company_revision: company.revision,
                    association_source: assoc.association_source,
                    normalized_company_name_snapshot: assoc.normalized_company_name_snapshot,
                    needs_review: assoc.needs_review,
                    domain_hint: assoc.domain_hint,
                    association_revision: assoc.revision,
                    created_company: createdCompany,
                }]),
            });
            return;
        }

        if (url.pathname === '/rest/v1/rpc/update_company_website' && method === 'POST') {
            const payload = (request.postDataJSON() ?? {}) as Record<string, any>;
            state.updateWebsiteCalls.push(payload);
            if (state.failUpdateWebsiteCount > 0) {
                state.failUpdateWebsiteCount--;
                await route.fulfill({ status: 500, json: { message: 'Temporary company update failure' } });
                return;
            }

            const rawDomain = payload.p_website_domain == null ? '' : String(payload.p_website_domain).trim();
            let normalizedDomain: string | null = null;
            if (rawDomain !== '') {
                const check = normalizeCompanyWebsite(rawDomain);
                if (check.ok === false || !check.domain) {
                    await route.fulfill({ status: 400, json: { message: 'invalid_website_domain' } });
                    return;
                }
                normalizedDomain = check.domain;
            }

            const company = state.companies.find(
                (c) => c.id === payload.p_company_id && c.user_id === activeUser.id
            );
            if (!company) {
                await route.fulfill({ status: 404, json: { message: 'company_not_found' } });
                return;
            }

            if (payload.p_job_id != null || payload.p_expected_association_revision != null) {
                if (payload.p_job_id == null) {
                    await route.fulfill({ status: 409, json: { message: 'association_revision_conflict' } });
                    return;
                }
                const assoc = state.jobCompanies.find(
                    (a) => a.job_id === payload.p_job_id && a.user_id === activeUser.id
                );
                if (
                    !assoc ||
                    assoc.company_id !== company.id ||
                    assoc.needs_review ||
                    (payload.p_expected_association_revision != null &&
                        assoc.revision !== payload.p_expected_association_revision)
                ) {
                    await route.fulfill({ status: 409, json: { message: 'association_revision_conflict' } });
                    return;
                }
            }

            if (payload.p_expected_revision == null || company.revision !== payload.p_expected_revision) {
                await route.fulfill({ status: 409, json: { message: 'company_revision_conflict' } });
                return;
            }

            const nowIso = new Date().toISOString();
            const requestedProvenance =
                payload.p_domain_provenance === 'candidate_confirmed'
                    ? 'candidate_confirmed'
                    : 'user_confirmed';
            const nextProvenance = normalizedDomain ? requestedProvenance : null;
            const domainChanged = company.website_domain !== normalizedDomain;
            const changed =
                domainChanged ||
                company.domain_provenance !== nextProvenance ||
                company.review_state !== 'none';

            for (const assoc of state.jobCompanies) {
                if (assoc.user_id === activeUser.id && assoc.company_id === company.id && assoc.domain_hint != null) {
                    assoc.domain_hint = null;
                    assoc.updated_at = nowIso;
                }
            }

            if (changed) {
                company.website_domain = normalizedDomain;
                company.domain_provenance = nextProvenance;
                company.review_state = 'none';
                if (domainChanged && company.logo_mode === 'automatic') {
                    company.logo_provider = null;
                    company.logo_object_path = null;
                    company.logo_verified_at = null;
                }
                company.revision += 1;
                company.updated_at = nowIso;
            }
            state.companyLogoStates = state.companyLogoStates.filter(
                (entry) => entry.company_id !== company.id
            );

            await route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify([{
                    id: company.id,
                    display_name: company.display_name,
                    normalized_name: company.normalized_name,
                    website_domain: company.website_domain,
                    domain_provenance: company.domain_provenance,
                    logo_mode: company.logo_mode,
                    review_state: company.review_state,
                    revision: company.revision,
                    created_at: company.created_at,
                    updated_at: company.updated_at,
                }]),
            });
            return;
        }

        if (url.pathname === '/rest/v1/rpc/list_unused_companies' && method === 'POST') {
            const linkedIds = new Set(state.jobCompanies.filter(link => link.user_id === activeUser.id)
                .map(link => link.company_id));
            const unused = state.companies
                .filter(company => company.user_id === activeUser.id && !linkedIds.has(company.id))
                .sort((a, b) => a.id.localeCompare(b.id))
                .map(({ id, display_name, revision }) => ({ id, display_name, revision }));
            await respond(unused);
            return;
        }

        if (url.pathname === '/rest/v1/rpc/list_company_logo_states' && method === 'POST') {
            await route.fulfill({
                contentType: 'application/json',
                body: JSON.stringify(state.companyLogoStates),
            });
            return;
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
