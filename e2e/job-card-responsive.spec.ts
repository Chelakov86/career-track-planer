import { rangeHeaders } from './mockSupabase';
import { TRANSLATIONS } from '../src/constants';
import { test, expect } from '@playwright/test';
import { DE, navigateTo, selectLanguage } from './helpers';

test.describe('JobCard Responsive Behavior', () => {
    test.beforeEach(async ({ page }) => {
        await navigateTo(page, '/');
        // Ensure we are logged in and on the board
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
    });

    /** Helper to get the board container (single responsive board) */
    function visibleBoard(page: import('@playwright/test').Page) {
        return page.locator('[data-testid="job-board"]').first();
    }

    async function findClippedDescendants(locator: import('@playwright/test').Locator) {
        return locator.evaluate((element) => Array.from(element.querySelectorAll('*'))
            .filter((child) => {
                const style = window.getComputedStyle(child);
                return child.scrollWidth > child.clientWidth && ['hidden', 'clip'].includes(style.overflowX);
            })
            .map((child) => child.textContent?.trim())
            .filter(Boolean));
    }

    /** Helper to ensure applications are visible — expand accordion sections on mobile */
    async function ensureCardsVisible(page: import('@playwright/test').Page) {
        const viewport = page.viewportSize();
        if (viewport && viewport.width < 640) {
            const board = visibleBoard(page);
            const buttons = board.locator('button.column-accordion-button');
            const count = await buttons.count();
            for (let i = 0; i < count; i++) {
                const btn = buttons.nth(i);
                if (await btn.getAttribute('aria-expanded') === 'false') {
                    await btn.evaluate((el) => (el as HTMLElement).click());
                    await expect(btn).toHaveAttribute('aria-expanded', 'true', { timeout: 3000 });
                }
            }

        }
    }

    /** Create an application with notes and return its locator */
    async function createJobWithNotes(page: import('@playwright/test').Page, company: string) {
        const viewport = page.viewportSize();
        const isMobile = viewport && viewport.width < 640;

        if (isMobile) {
            await page.getByLabel(DE.board.addJob).click();
        } else {
            await page.getByRole('button', { name: DE.board.addJob }).click();
        }

        await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill(company);
        await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('QA Engineer');
        await page.getByRole('textbox', { name: TRANSLATIONS.de.board.labels.salary, exact: true }).fill('100k');
        await page.getByRole('textbox', { name: TRANSLATIONS.de.board.labels.location, exact: true }).fill('Remote');
        await page.getByRole('textbox', { name: TRANSLATIONS.de.board.labels.notes, exact: true }).fill('This is a test note for responsive behavior verification.');
        await page.getByRole('button', { name: DE.board.save }).click();
        await expect(page.getByRole('button', { name: DE.board.save })).toBeHidden();
        await page.getByPlaceholder(/Suche nach Firma/).filter({ visible: true }).fill(company);
        await ensureCardsVisible(page);

        const board = visibleBoard(page);
        return board.locator('.job-card').filter({ hasText: company }).first();
    }

    test('desktop view: card stays slim below 2xl, notes expand on wide screens', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 });

        const jobCard = await createJobWithNotes(page, `Responsive Desktop ${Date.now()}`);
        await expect(jobCard).toBeVisible();

        // Notes are hidden at rest below the 2xl expansion breakpoint
        await expect(jobCard.locator('p.line-clamp-2').first()).toBeHidden();

        // The dossier expands on 2xl screens
        await page.setViewportSize({ width: 1600, height: 1000 });
        await page.waitForTimeout(300);
        const notes = jobCard.locator('p.line-clamp-2').first();
        await expect(notes).toBeVisible();
    });

    test('mobile view: notes live behind the view modal', async ({ page }) => {
        await page.setViewportSize({ width: 375, height: 667 });

        const jobCard = await createJobWithNotes(page, `Responsive Mobile ${Date.now()}`);
        await expect(jobCard).toBeVisible();

        // Notes are not on the at-rest card
        await expect(jobCard.locator('p.line-clamp-2').first()).toBeHidden();

        // The view modal shows the notes
        await jobCard.getByText(DE.board.viewDetails).click();
        await expect(page.getByText(DE.board.viewJob)).toBeVisible({ timeout: 5000 });
        const modal = page.locator('.fixed.inset-0');
        await expect(modal.getByText('This is a test note for responsive behavior verification.')).toBeVisible({ timeout: 5000 });
        await page.getByRole('button', { name: DE.board.close, exact: true }).click();
    });

    test('application footer avoids clipping across desktop, tablet, and mobile widths', async ({ page }) => {
        for (const width of [1280, 768, 375]) {
            await page.setViewportSize({ width, height: width === 768 ? 1024 : 900 });
            await ensureCardsVisible(page);

            const card = visibleBoard(page).locator('.job-card').first();
            const footer = card.getByTestId('job-card-footer');
            await expect(footer).toBeVisible();

            const clippedDescendants = await findClippedDescendants(footer);

            expect(clippedDescendants).toEqual([]);

            const updatedMetadata = card.getByTestId('job-card-updated-at');
            const metadataClippedDescendants = await findClippedDescendants(updatedMetadata);

            expect(metadataClippedDescendants).toEqual([]);

            if (width < 640) {
                const moveButton = footer.getByRole('button', { name: DE.board.moveTo });
                await expect(moveButton.getByText('Verschieben', { exact: true })).toBeVisible();
                await expect(moveButton.locator('svg')).toHaveCount(0);
                await expect(footer.getByRole('button', { name: /^→/ })).toHaveText(/^→ .+/);
            }
        }
    });

    test('shows relative update metadata with an exact accessible value', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        const card = await createJobWithNotes(page, `Relative Timestamp ${Date.now()}`);
        const updatedAt = card.getByTestId('job-card-updated-at');
        const updatedAtValue = updatedAt.locator('time');

        await expect(updatedAt).toBeVisible();
        await expect(updatedAtValue).toContainText('gerade eben');
        await expect(updatedAtValue).toHaveAttribute('title', /Zuletzt aktualisiert:/);
        await expect(updatedAtValue).toHaveAttribute('aria-label', /Zuletzt aktualisiert:/);

        await page.setViewportSize({ width: 375, height: 667 });
        await ensureCardsVisible(page);
        await expect(updatedAt).toBeVisible();
    });

    test('salary and remote tags stay visible at every width', async ({ page }) => {
        const card = await createJobWithNotes(page, `Responsive Tag ${Date.now()}`);
        for (const width of [375, 768, 1600]) {
            await page.setViewportSize({ width, height: 900 });
            for (const label of ['100k', 'Remote']) {
                const tag = card.getByText(label, { exact: true });
                await expect(tag).toBeVisible();
                await expect(tag).toHaveCSS('text-transform', 'uppercase');
                await expect(tag).toHaveCSS('letter-spacing', '0.55px');
            }
        }
    });

    test('Move uses an anchored desktop dialog and a mobile sheet', async ({ page }) => {
        for (const width of [1280, 390]) {
            await page.setViewportSize({ width, height: 844 });
            await ensureCardsVisible(page);
            const trigger = visibleBoard(page).getByRole('button', { name: DE.board.moveTo }).first();
            await trigger.click();
            const panel = page.getByRole('dialog', { name: /Verschieben/ });
            await expect(panel).toBeVisible();
            const box = (await panel.boundingBox())!;
            if (width >= 640) {
                const anchor = (await trigger.boundingBox())!;
                expect(box.x).toBeCloseTo(anchor.x + anchor.width + 8, 0);
                await page.getByRole('heading', { level: 1 }).click();
                await expect(panel).toBeHidden();
                await trigger.click();
            } else {
                expect(box.y + box.height).toBeCloseTo(844, 0);
            }
            await page.keyboard.press('Escape');
            await expect(panel).toBeHidden();
        }
    });
});

test('card shows the earliest upcoming scheduled round and localized quick advance', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.route('**/rest/v1/jobs?*', route => route.fulfill({ headers: rangeHeaders(1), json: [{
        id: 'one', company: 'Example', position: 'Developer', status: 'RESEARCH',
        date_added: '2026-01-01', last_updated: '2026-01-01',
    }] }));
    const rounds = [
        ['2099-12-03', 'scheduled'], ['2099-12-01', 'completed'],
        ['2099-12-02', 'scheduled'], ['2001-01-01', 'scheduled'],
    ];
    await page.route('**/rest/v1/interview_rounds?*', route => route.fulfill({
        headers: rangeHeaders(rounds.length),
        json: rounds.map(([interview_date, status], id) => ({
            id, job_id: 'one', interview_date, status, start_time: '10:30:00',
        })),
    }));
    await navigateTo(page, '/');
    const card = page.locator('.job-card');
    await expect(card).toContainText('02.12.2099 10:30');
    await expect(card.getByRole('button', { name: /^→/ })).toHaveText('→ ' + DE.board.columns[1]);
    await selectLanguage(page, 'en');
    await expect(card).toContainText('12/02/2099 10:30');
    await expect(card.getByRole('button', { name: /^→/ })).toHaveText('→ To Apply');
});

test.describe('CompanyLogo on JobCard and drag preview', () => {
    // 1x1 transparent PNG
    const VALID_PNG_BYTES = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
        'base64'
    );

    test('renders distinctive 36px monograms, building fallback, stability across theme/language/status, and drag preview', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });

        // Block any external provider hosts so we prove zero network dependency
        const blockedRequests: string[] = [];
        await page.route(/^https:\/\/(api\.logo\.dev|img\.logo\.dev|assets\.hunter\.io|api\.hunter\.io)\/.*/i, (route) => {
            blockedRequests.push(route.request().url());
            return route.abort();
        });

        await page.route('**/rest/v1/jobs?*', (route) => route.fulfill({
            headers: rangeHeaders(6),
            json: [
                { id: 'c-amazon', company: 'Amazon', position: 'Backend Engineer', location: 'Berlin', status: 'RESEARCH', date_added: '2026-01-01', last_updated: '2026-01-01' },
                { id: 'c-apple', company: 'Apple', position: 'iOS Engineer', location: 'Munich', status: 'RESEARCH', date_added: '2026-01-01', last_updated: '2026-01-01' },
                { id: 'c-adobe', company: 'Adobe', position: 'Design Technologist', location: 'Hamburg', status: 'APPLIED', date_added: '2026-01-01', last_updated: '2026-01-01' },
                { id: 'c-db', company: 'Deutsche Bahn', position: 'Platform Architect', location: 'Frankfurt', status: 'INTERVIEW', date_added: '2026-01-01', last_updated: '2026-01-01' },
                { id: 'c-one', company: 'X', position: 'Staff Engineer', location: 'Remote', status: 'OFFER', date_added: '2026-01-01', last_updated: '2026-01-01' },
                { id: 'c-empty', company: '', position: 'Legacy Role Without Employer', location: 'Berlin', status: 'REJECTED', date_added: '2026-01-01', last_updated: '2026-01-01' },
            ],
        }));
        await page.route('**/rest/v1/interview_rounds?*', (route) => route.fulfill({
            headers: rangeHeaders(0),
            json: [],
        }));

        await navigateTo(page, '/');

        const board = page.locator('[data-testid="job-board"]').first();
        const amazonCard = board.locator('.job-card').filter({ hasText: 'Backend Engineer' }).first();
        const appleCard = board.locator('.job-card').filter({ hasText: 'iOS Engineer' }).first();
        const adobeCard = board.locator('.job-card').filter({ hasText: 'Design Technologist' }).first();
        const dbCard = board.locator('.job-card').filter({ hasText: 'Platform Architect' }).first();
        const oneCharCard = board.locator('.job-card').filter({ hasText: 'Staff Engineer' }).first();
        const emptyCard = board.locator('.job-card').filter({ hasText: 'Legacy Role Without Employer' }).first();

        const amazonLogo = amazonCard.getByTestId('company-logo');
        const appleLogo = appleCard.getByTestId('company-logo');
        const adobeLogo = adobeCard.getByTestId('company-logo');
        const dbLogo = dbCard.getByTestId('company-logo');
        const oneCharLogo = oneCharCard.getByTestId('company-logo');
        const emptyLogo = emptyCard.getByTestId('company-logo');

        await expect(amazonLogo).toHaveAttribute('data-company-monogram', 'AM');
        await expect(appleLogo).toHaveAttribute('data-company-monogram', 'AP');
        await expect(adobeLogo).toHaveAttribute('data-company-monogram', 'AD');
        await expect(dbLogo).toHaveAttribute('data-company-monogram', 'DB');
        await expect(oneCharLogo).toHaveAttribute('data-company-monogram', 'X');
        await expect(emptyLogo).toHaveAttribute('data-company-logo-state', 'fallback-icon');
        await expect(emptyLogo.locator('svg')).toHaveCount(1);

        // Amazon, Apple, and Adobe must be visually distinguishable
        const signatures = await Promise.all([amazonLogo, appleLogo, adobeLogo].map(async (logo) => {
            const palette = await logo.getAttribute('data-company-palette');
            const motif = await logo.getAttribute('data-company-motif');
            const monogram = await logo.getAttribute('data-company-monogram');
            return `${monogram}:${palette}:${motif}`;
        }));
        expect(new Set(signatures).size).toBe(3);

        // Fixed 36x36 geometry, 8px border radius, 1px border, decorative and non-focusable
        const geometry = await amazonLogo.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            return {
                width: Math.round(rect.width),
                height: Math.round(rect.height),
                borderRadius: style.borderRadius,
                borderTopWidth: style.borderTopWidth,
                ariaHidden: el.getAttribute('aria-hidden'),
                tabIndex: el.getAttribute('tabindex'),
                backgroundColor: style.backgroundColor,
                color: style.color,
            };
        });
        expect(geometry).toMatchObject({
            width: 36,
            height: 36,
            borderRadius: '8px',
            borderTopWidth: '1px',
            ariaHidden: 'true',
            tabIndex: null,
        });

        // Stable across dark theme and language switch
        await page.evaluate(() => document.documentElement.classList.add('dark'));
        const darkColors = await amazonLogo.evaluate((el) => {
            const style = window.getComputedStyle(el);
            return {
                backgroundColor: style.backgroundColor,
                color: style.color,
                palette: el.getAttribute('data-company-palette'),
                motif: el.getAttribute('data-company-motif'),
            };
        });
        expect(darkColors.backgroundColor).toBe(geometry.backgroundColor);
        expect(darkColors.color).toBe(geometry.color);

        await selectLanguage(page, 'en');
        await expect(amazonLogo).toHaveAttribute('data-company-monogram', 'AM');
        await expect(amazonLogo).toHaveAttribute('data-company-palette', darkColors.palette!);
        await expect(amazonLogo).toHaveAttribute('data-company-motif', darkColors.motif!);

        // Touch drag preview uses the same shared CompanyLogo tile
        await page.evaluate(() => document.documentElement.classList.remove('dark'));
        const box = (await amazonCard.boundingBox())!;
        await amazonCard.evaluate((el, point) => {
            const touch = new Touch({
                identifier: 1,
                target: el,
                clientX: point.x,
                clientY: point.y,
                pageX: point.x,
                pageY: point.y,
            });
            el.dispatchEvent(new TouchEvent('touchstart', {
                bubbles: true,
                cancelable: true,
                touches: [touch],
                targetTouches: [touch],
                changedTouches: [touch],
            }));
        }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });

        const dragPreview = page.getByTestId('job-card-drag-preview');
        await expect(dragPreview).toBeVisible({ timeout: 2000 });
        const previewLogo = dragPreview.getByTestId('company-logo');
        await expect(previewLogo).toHaveAttribute('data-company-monogram', 'AM');
        await expect(previewLogo).toHaveAttribute('data-company-palette', darkColors.palette!);
        await expect(previewLogo).toHaveAttribute('data-company-motif', darkColors.motif!);
        const previewSize = await previewLogo.evaluate((el) => {
            const htmlEl = el as HTMLElement;
            const style = window.getComputedStyle(htmlEl);
            return {
                offsetWidth: htmlEl.offsetWidth,
                offsetHeight: htmlEl.offsetHeight,
                cssWidth: style.width,
                cssHeight: style.height,
            };
        });
        expect(previewSize).toEqual({
            offsetWidth: 36,
            offsetHeight: 36,
            cssWidth: '36px',
            cssHeight: '36px',
        });

        await amazonCard.evaluate((el) => {
            el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true }));
        });
        await expect(dragPreview).toBeHidden();
        expect(blockedRequests).toEqual([]);
    });

    test('holds monogram during delayed images, preserves bounds on decode/failure, and suppresses repeat failed fetches', async ({ page }) => {
        let releaseDelayedLogo!: () => void;
        const delayedLogoGate = new Promise<void>((resolve) => {
            releaseDelayedLogo = resolve;
        });

        let releaseRefresh!: () => void;
        const refreshGate = new Promise<void>((resolve) => {
            releaseRefresh = resolve;
        });

        let delayedFetches = 0;
        let failedFetches = 0;
        let refreshFetches = 0;

        await page.route('**/mock-logos/delayed.png', async (route) => {
            delayedFetches++;
            await delayedLogoGate;
            await route.fulfill({
                status: 200,
                contentType: 'image/png',
                headers: { 'Cache-Control': 'no-store' },
                body: VALID_PNG_BYTES,
            });
        });

        await page.route('**/mock-logos/broken.png', async (route) => {
            failedFetches++;
            await route.fulfill({ status: 404, body: 'Not Found' });
        });

        await page.route('**/mock-logos/refresh-broken.png', async (route) => {
            refreshFetches++;
            await refreshGate;
            await route.fulfill({ status: 404, body: 'Not Found' });
        });

        const pageErrors: string[] = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        await page.route('**/src/main.tsx*', (route) => route.fulfill({
            contentType: 'application/javascript',
            body: `
                import React from '/node_modules/.vite/deps/react.js';
                import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';
                import { JobCard } from '/src/components/JobCard.tsx';

                function Harness() {
                    const [tick, setTick] = React.useState(0);
                    const [company, setCompany] = React.useState('Deutsche Bahn');
                    const [delayedUrl, setDelayedUrl] = React.useState('/mock-logos/delayed.png');
                    const noop = () => {};
                    const delayedJob = {
                        id: 'delayed-1',
                        company,
                        position: 'Senior Distributed Systems Engineer with a Very Long Role Title',
                        location: 'Berlin · Remote',
                        status: 'INTERVIEW',
                        dateAdded: '2026-01-01',
                        lastUpdated: '2026-01-01',
                        notes: '',
                        link: 'https://jobs.example.com/123',
                    };
                    const brokenJob = {
                        id: 'broken-1',
                        company: 'Amazon',
                        position: 'Principal Engineer',
                        location: 'Munich',
                        status: 'APPLIED',
                        dateAdded: '2026-01-01',
                        lastUpdated: '2026-01-01',
                        notes: '',
                    };
                    return React.createElement('div', { className: 'p-4 space-y-4', style: { width: '320px' } },
                        React.createElement('button', {
                            type: 'button',
                            'data-testid': 'rerender-harness',
                            onClick: () => setTick((t) => t + 1),
                        }, 'Rerender ' + tick),
                        React.createElement('button', {
                            type: 'button',
                            'data-testid': 'refresh-to-broken',
                            onClick: () => setDelayedUrl('/mock-logos/refresh-broken.png'),
                        }, 'Refresh Broken'),
                        React.createElement('button', {
                            type: 'button',
                            'data-testid': 'change-employer',
                            onClick: () => setCompany('Apple'),
                        }, 'Change Employer'),
                        React.createElement('div', { 'data-testid': 'delayed-card-wrap' },
                            React.createElement(JobCard, {
                                job: delayedJob,
                                logoUrl: delayedUrl,
                                language: 'de',
                                onView: noop,
                                onEdit: noop,
                                onDelete: noop,
                                onMoveTo: noop,
                                onNextStatus: noop,
                                nextStatusLabel: 'Angebot',
                                onDragStart: noop,
                                onDragEnd: noop,
                                onTouchStart: noop,
                            })
                        ),
                        React.createElement('div', { 'data-testid': 'broken-card-wrap' },
                            React.createElement(JobCard, {
                                job: brokenJob,
                                logoUrl: '/mock-logos/broken.png',
                                language: 'de',
                                onView: noop,
                                onEdit: noop,
                                onDelete: noop,
                                onMoveTo: noop,
                                onNextStatus: noop,
                                nextStatusLabel: 'Interview',
                                onDragStart: noop,
                                onDragEnd: noop,
                                onTouchStart: noop,
                            })
                        )
                    );
                }

                ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Harness));
            `,
        }));

        await page.setViewportSize({ width: 375, height: 800 });
        await page.goto('/', { waitUntil: 'domcontentloaded' });

        const delayedWrap = page.getByTestId('delayed-card-wrap');
        const brokenWrap = page.getByTestId('broken-card-wrap');
        const delayedLogo = delayedWrap.getByTestId('company-logo');
        const brokenLogo = brokenWrap.getByTestId('company-logo');

        // Wait for Tailwind CDN styles so bounding boxes are measured against real CSS
        await expect.poll(async () => Math.round((await delayedLogo.boundingBox())!.width)).toBe(36);

        // Delayed image keeps the monogram visible before decoding finishes
        await expect(delayedLogo).toHaveAttribute('data-company-logo-state', 'monogram');
        await expect(delayedLogo).toContainText('DB');

        // Record tile, title, and action button bounds BEFORE image finishes decoding
        const measureCardBounds = async (wrap: import('@playwright/test').Locator) => {
            const tile = (await wrap.getByTestId('company-logo').boundingBox())!;
            const title = (await wrap.locator('a, h3').first().boundingBox())!;
            const editBtn = (await wrap.getByRole('button', { name: DE.board.editJob }).boundingBox())!;
            return {
                tile: { x: Math.round(tile.x), y: Math.round(tile.y), w: Math.round(tile.width), h: Math.round(tile.height) },
                title: { x: Math.round(title.x), y: Math.round(title.y), w: Math.round(title.width), h: Math.round(title.height) },
                editBtn: { x: Math.round(editBtn.x), y: Math.round(editBtn.y), w: Math.round(editBtn.width), h: Math.round(editBtn.height) },
            };
        };

        const beforeDelayedBounds = await measureCardBounds(delayedWrap);
        expect(beforeDelayedBounds.tile).toMatchObject({ w: 36, h: 36 });

        // Broken image stays on monogram, unmounts broken <img> (no broken glyph), and does not retry on rerender
        await expect.poll(() => failedFetches).toBe(1);
        await expect(brokenLogo).toHaveAttribute('data-company-logo-state', 'monogram');
        await expect(brokenLogo).toContainText('AM');
        await expect(brokenLogo.locator('img')).toHaveCount(0);

        await page.getByTestId('rerender-harness').click();
        await page.waitForTimeout(100);
        expect(failedFetches).toBe(1);

        // Now release delayed logo and verify single fetch + decoded image + zero layout shift
        releaseDelayedLogo();
        await expect(delayedLogo).toHaveAttribute('data-company-logo-state', 'image', { timeout: 5000 });
        expect(delayedFetches).toBe(1);

        const imgAttrs = await delayedLogo.locator('img').evaluate((img) => {
            const el = img as HTMLImageElement;
            const style = window.getComputedStyle(el);
            const parentBg = window.getComputedStyle(el.parentElement!).backgroundColor;
            return {
                alt: el.getAttribute('alt'),
                ariaHidden: el.getAttribute('aria-hidden'),
                draggable: el.draggable,
                tabIndex: el.getAttribute('tabindex'),
                objectFit: style.objectFit,
                parentBg,
                naturalWidth: el.naturalWidth,
            };
        });
        expect(imgAttrs).toEqual({
            alt: '',
            ariaHidden: 'true',
            draggable: false,
            tabIndex: null,
            objectFit: 'contain',
            parentBg: 'rgb(255, 255, 255)',
            naturalWidth: 1,
        });

        // Light image backing persists in dark mode too
        await page.evaluate(() => document.documentElement.classList.add('dark'));
        const darkBackingBg = await delayedLogo.locator('img').evaluate((img) =>
            window.getComputedStyle(img.parentElement!).backgroundColor
        );
        expect(darkBackingBg).toBe('rgb(255, 255, 255)');
        await page.evaluate(() => document.documentElement.classList.remove('dark'));

        // Bounds remain fixed after image decode
        const afterDelayedBounds = await measureCardBounds(delayedWrap);
        expect(afterDelayedBounds).toEqual(beforeDelayedBounds);

        // Preserve the decoded image and card bounds through a fresh network failure.
        const decodedImage = delayedLogo.locator('img[src="/mock-logos/delayed.png"]');
        const refreshImage = delayedLogo.locator('img[src="/mock-logos/refresh-broken.png"]');
        await page.getByTestId('refresh-to-broken').click();
        try {
            await expect.poll(() => refreshFetches).toBe(1);
            await expect(refreshImage).toHaveCount(1);
            await expect(decodedImage).toHaveJSProperty('naturalWidth', 1);
            expect(await measureCardBounds(delayedWrap)).toEqual(beforeDelayedBounds);
        } finally {
            releaseRefresh();
        }
        await expect(refreshImage).toHaveCount(0);
        await expect(delayedLogo).toHaveAttribute('data-company-logo-state', 'image');
        await expect(decodedImage).toHaveJSProperty('naturalWidth', 1);
        expect(await measureCardBounds(delayedWrap)).toEqual(beforeDelayedBounds);
        expect(delayedFetches).toBe(1);

        // A different employer uses its own monogram when its image is unavailable.
        await page.getByTestId('change-employer').click();
        await expect(delayedLogo).toHaveAttribute('data-company-logo-state', 'monogram');
        await expect(delayedLogo).toHaveText('AP');
        await expect(delayedLogo.locator('img')).toHaveCount(0);
        expect(pageErrors).toEqual([]);
    });

    test('create, edit, move, and delete remain usable with external logo providers blocked', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });

        await page.route(/^https:\/\/(api\.logo\.dev|img\.logo\.dev|assets\.hunter\.io|api\.hunter\.io)\/.*/i, (route) =>
            route.abort()
        );

        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });

        const uniqueCompany = `Deutsche Bahn ${Date.now()}`;

        // Create
        await page.getByRole('button', { name: DE.board.addJob }).click();
        await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill(uniqueCompany);
        await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Site Reliability Engineer');
        await page.getByRole('button', { name: DE.board.save }).click();
        await expect(page.getByRole('button', { name: DE.board.save })).toBeHidden();

        await page.getByPlaceholder(/Suche nach Firma/).filter({ visible: true }).fill(uniqueCompany);
        const board = page.locator('[data-testid="job-board"]').first();
        const card = board.locator('.job-card').filter({ hasText: uniqueCompany }).first();
        await expect(card).toBeVisible();
        await expect(card.getByTestId('company-logo')).toHaveAttribute('data-company-monogram', 'DB');

        // Edit
        await card.getByRole('button', { name: DE.board.editJob }).click();
        await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Lead SRE');
        await page.getByRole('button', { name: DE.board.save }).click();
        await expect(page.getByRole('button', { name: DE.board.save })).toBeHidden();
        await expect(card).toContainText('Lead SRE');

        // Move
        await card.getByRole('button', { name: DE.board.moveTo }).click();
        const moveDialog = page.getByRole('dialog', { name: /Verschieben/ });
        await moveDialog.getByRole('button', { name: DE.board.columns[2] }).click();
        const appliedColumn = board.locator('[data-column-id="APPLIED"]');
        const movedCard = appliedColumn.locator('.job-card').filter({ hasText: uniqueCompany }).first();
        await expect(movedCard).toBeVisible();
        await expect(movedCard.getByTestId('company-logo')).toHaveAttribute('data-company-monogram', 'DB');

        // Delete
        await movedCard.getByRole('button', { name: DE.board.deleteJob }).click();
        await page.getByRole('button', { name: DE.board.confirmDelete, exact: true }).click();
        await expect(board.locator('.job-card').filter({ hasText: uniqueCompany })).toHaveCount(0);
    });
});
