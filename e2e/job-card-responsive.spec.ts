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
