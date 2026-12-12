import { rangeHeaders } from './mockSupabase';
import { TRANSLATIONS } from '../src/constants';
import { test, expect } from '@playwright/test';
import { DE, navigateTo } from './helpers';

test.describe('Job Board', () => {
    test.beforeEach(async ({ page }) => {
        await navigateTo(page, '/');
        await expect(page.getByText(DE.board.title)).toBeVisible({ timeout: 10000 });
    });

    test('should display board title and subtitle', async ({ page }) => {
        await expect(page.getByText(DE.board.title)).toBeVisible();
        await expect(page.getByText(DE.board.subtitle)).toBeVisible();
    });

    test('should display kanban columns with status headers', async ({ page, isMobile }) => {
        if (isMobile) {
            const accordionButtons = page.locator('button.column-accordion-button');
            await expect(accordionButtons.first()).toBeVisible({ timeout: 10000 });
            expect(await accordionButtons.count()).toBeGreaterThanOrEqual(1);
        } else {
            for (const column of DE.board.columns.slice(0, 4)) {
                await expect(page.getByRole('heading', { level: 2, name: column }).first()).toBeVisible();
            }
        }
    });

    test('should display action buttons', async ({ page, isMobile }) => {
        await expect(page.locator('button[title="Filter"]:visible').first()).toBeVisible();
        if (isMobile) {
            await expect(page.getByTitle(DE.board.moreActionsTitle)).toBeVisible();
            await page.getByTitle(DE.board.moreActionsTitle).click();
            await expect(page.getByRole('button', { name: DE.board.sort }).last()).toBeVisible();
            await expect(page.getByRole('button', { name: DE.board.exportCSV }).last()).toBeVisible();
            await page.keyboard.press('Escape');
        } else {
            await expect(page.getByTitle(DE.board.sort).first()).toBeVisible();
            await expect(page.getByTitle(DE.board.exportCSV).first()).toBeVisible();
        }
    });

    test('should display results count', async ({ page }) => {
        await expect(page.getByText(/Zeige \d+ von \d+ Bewerbungen/).first()).toBeVisible();
        await expect(page.getByText(/Bewerbungen/i).first()).toBeVisible();
    });

    test('should toggle filter panel', async ({ page, isMobile }) => {
        // Search lives on the toolbar and is visible without opening the panel
        const searchInput = page.locator('input[placeholder*="Suche nach Firma"]:visible').first();
        await expect(searchInput).toBeVisible({ timeout: 5000 });

        const filterButton = page.locator('button[title="Filter"]:visible').first();
        const desktopPanel = page.getByTestId('desktop-filters-panel');
        const mobileSheet = page.locator('[role="dialog"][aria-labelledby="filter-sheet-title"]');

        await expect(filterButton).toHaveAttribute('aria-expanded', 'false');

        if (isMobile) {
            // On mobile the filter sheet only exists in the DOM once opened
            await expect(mobileSheet).toHaveCount(0);
            await expect(desktopPanel).toHaveCount(0);
            await filterButton.click();
            await expect(filterButton).toHaveAttribute('aria-expanded', 'true');
            await expect(mobileSheet).toHaveCount(1);
            await expect(desktopPanel).toHaveCount(0);
            await expect(mobileSheet.locator('button.rounded-full').filter({ hasText: 'Recherche' })).toHaveCount(1);
            await page.keyboard.press('Escape');
            await expect(mobileSheet).toHaveCount(0);
            await expect(filterButton).toHaveAttribute('aria-expanded', 'false');
        } else {
            // On desktop the collapsed panel is unmounted (not hidden in-flow)
            await expect(desktopPanel).toHaveCount(0);
            await expect(mobileSheet).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Alle Filter zurücksetzen' })).toHaveCount(0);

            await filterButton.click();
            await expect(filterButton).toHaveAttribute('aria-expanded', 'true');
            await expect(desktopPanel).toBeVisible();
            await expect(mobileSheet).toHaveCount(0);
            await expect(page.getByRole('button', { name: 'Alle Filter zurücksetzen' })).toHaveCount(1);
            expect(await desktopPanel.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(100);

            // Desktop filter grid must match its responsive column track count (no implicit 4th track from col-span-4)
            const viewportWidth = page.viewportSize()?.width ?? 1280;
            const expectedColumns = viewportWidth >= 1024 ? 3 : viewportWidth >= 768 ? 2 : 1;
            const gridColumns = await desktopPanel.locator('> div.grid').evaluate((el) => {
                return window.getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length;
            });
            expect(gridColumns).toBe(expectedColumns);

            await filterButton.click();
            await expect(desktopPanel).toHaveCount(0);
            await expect(filterButton).toHaveAttribute('aria-expanded', 'false');
        }
    });

    test('collapsed desktop filter panel leaks no focusable controls or vertical gap', async ({ page, isMobile }) => {
        test.skip(isMobile, 'Desktop collapsed filter panel regression check');

        // Confirm no filter panel inputs/buttons exist in the DOM when collapsed
        await expect(page.getByTestId('desktop-filters-panel')).toHaveCount(0);
        await expect(page.locator('input[type="date"]')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Letzte 7 Tage' })).toHaveCount(0);

        // Verify Tab order from the Filter button skips directly past where the panel sits
        const filterButton = page.locator('button[title="Filter"]:visible').first();
        await filterButton.focus();
        for (let step = 0; step < 8; step++) {
            await page.keyboard.press('Tab');
            const focusedInfo = await page.evaluate(() => {
                const el = document.activeElement as HTMLElement | null;
                return {
                    tag: el?.tagName ?? '',
                    type: el?.getAttribute('type') ?? '',
                    text: (el?.textContent ?? '').trim(),
                    inDesktopPanel: Boolean(el?.closest('[data-testid="desktop-filters-panel"]')),
                    inMobileSheet: Boolean(el?.closest('[aria-labelledby="filter-sheet-title"]')),
                };
            });
            expect(focusedInfo.inDesktopPanel).toBe(false);
            expect(focusedInfo.inMobileSheet).toBe(false);
            expect(focusedInfo.type).not.toBe('date');
            expect(focusedInfo.text).not.toBe('Alle Filter zurücksetzen');
        }

        // Verify no phantom vertical gap between the results count row and the board (gap-6 = 24px)
        const board = page.locator('[data-testid="job-board"]').first();
        await expect(board).toBeVisible({ timeout: 10000 });
        const verticalGap = await page.evaluate(() => {
            const resultsEl = Array.from(document.querySelectorAll('span'))
                .find((el) => /Zeige \d+ von \d+ Bewerbungen/.test(el.textContent || ''))
                ?.closest('div');
            const boardEl = document.querySelector('[data-testid="job-board"]');
            if (!resultsEl || !boardEl) return null;
            return Math.round(boardEl.getBoundingClientRect().top - resultsEl.getBoundingClientRect().bottom);
        });
        expect(verticalGap).not.toBeNull();
        expect(verticalGap!).toBeLessThanOrEqual(28);
    });

    test('should filter jobs by search text', async ({ page, isMobile }) => {
        const filterButton = page.locator('button[title="Filter"]:visible').first();
        await filterButton.click();

        const searchInput = page.locator('input[placeholder*="Suche nach Firma"]:visible').first();
        await expect(searchInput).toBeVisible({ timeout: 5000 });
        await searchInput.fill('zzz_nonexistent_company');
        await page.waitForTimeout(500);

        if (isMobile) {
            await page.keyboard.press('Escape');
            await page.waitForTimeout(300);
        }

        await expect(page.getByText(/Zeige/).first()).toContainText('0');
    });

    test('should reset filters', async ({ page, isMobile }) => {
        const filterButton = page.locator('button[title="Filter"]:visible').first();
        await filterButton.click();

        const searchInput = page.locator('input[placeholder*="Suche nach Firma"]:visible').first();
        await expect(searchInput).toBeVisible({ timeout: 5000 });
        await searchInput.fill('test');
        await page.waitForTimeout(500);

        // "Alle Filter zurücksetzen" also appears twice, use visible-scoped
        const resetBtn = page.locator('button:visible').filter({ hasText: 'Alle Filter zurücksetzen' }).first();
        await resetBtn.click();
        await expect(searchInput).toHaveValue('');
    });

    test('should open sort dropdown and show options', async ({ page, isMobile }) => {
        if (isMobile) {
            await page.getByTitle(DE.board.moreActionsTitle).click();
            await page.getByRole('button', { name: DE.board.sort }).last().click();
        } else {
            await page.getByTitle(DE.board.sort).first().click();
        }

        await expect(page.getByText('Hinzugefügt (neueste)')).toBeVisible();
        await expect(page.getByText('Firma (A–Z)')).toBeVisible();
    });

    test('should close sort dropdown when selecting an option', async ({ page, isMobile }) => {
        if (isMobile) {
            await page.getByTitle(DE.board.moreActionsTitle).click();
            await page.getByRole('button', { name: DE.board.sort }).last().click();
        } else {
            await page.getByTitle(DE.board.sort).first().click();
        }
        await page.getByText('Firma (A–Z)').click();
        await expect(page.getByText('Hinzugefügt (neueste)')).not.toBeVisible();
    });

    test('should order same-day application edits by precise update time', async ({ page, isMobile }) => {
        test.skip(isMobile, 'Precise ordering is exercised on the desktop board');

        const board = page.locator('[data-testid="job-board"]').first();
        const prefix = `Sort ${Date.now()}`;
        const firstCompany = `${prefix} Earlier`;
        const secondCompany = `${prefix} Later`;

        const createApplication = async (company: string) => {
            await page.getByRole('button', { name: DE.board.addJob }).click();
            await page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true }).fill(company);
            await page.getByRole('textbox', { name: DE.board.placeholders.position, exact: true }).fill('Sorting Tester');
            await page.getByRole('button', { name: DE.board.save }).click();
            await expect(page.getByRole('textbox', { name: DE.board.placeholders.company, exact: true })).not.toBeVisible({ timeout: 5000 });
            await page.waitForTimeout(500);
        };

        await createApplication(firstCompany);
        await createApplication(secondCompany);
        await page.getByPlaceholder(/Suche nach Firma/).filter({ visible: true }).fill(prefix);
        await expect(board.locator('.job-card')).toHaveCount(2);

        const firstCard = board.locator('.job-card').filter({ hasText: firstCompany }).first();
        await firstCard.getByRole('button', { name: DE.board.editJob }).click();
        await page.getByRole('textbox', { name: TRANSLATIONS.de.board.labels.notes, exact: true }).fill('Edited after the second application.');
        await page.getByRole('button', { name: DE.board.save }).click();
        await expect(page.getByRole('dialog')).toBeHidden();

        await page.getByTitle(DE.board.sort).first().click();
        await page.getByText('Aktualisiert (neueste)', { exact: true }).click();

        const order = await board.locator('section[data-column-id="RESEARCH"] .job-card').evaluateAll((cards) =>
            cards.map((card) => card.textContent || '')
        );
        const firstIndex = order.findIndex((text) => text.includes(firstCompany));
        const secondIndex = order.findIndex((text) => text.includes(secondCompany));

        expect(firstIndex).toBeGreaterThanOrEqual(0);
        expect(secondIndex).toBeGreaterThanOrEqual(0);
        expect(firstIndex).toBeLessThan(secondIndex);
    });

    test('should toggle status filter chips', async ({ page }) => {
        const filterButton = page.locator('button[title="Filter"]:visible').first();
        await filterButton.click();

        const researchChip = page.locator('button:visible').filter({ hasText: /^Recherche$/ }).first();
        if (await researchChip.isVisible()) {
            await researchChip.click();
            await page.waitForTimeout(300);
        }
    });

    test('date presets should produce the expected from/to range', async ({ page }) => {
        const filterButton = page.locator('button[title="Filter"]:visible').first();
        await filterButton.click();

        const fromInput = page.locator('input[aria-label="Hinzugefügt Von"]:visible').first();
        const toInput = page.locator('input[aria-label="Hinzugefügt Bis"]:visible').first();
        await expect(fromInput).toBeVisible({ timeout: 5000 });

        await page.getByRole('button', { name: 'Letzte 7 Tage' }).first().click();

        const formatLocal = (date: Date) => {
            const year = date.getFullYear();
            const month = String(date.getMonth() + 1).padStart(2, '0');
            const day = String(date.getDate()).padStart(2, '0');
            return `${year}-${month}-${day}`;
        };
        const today = new Date();
        const to = formatLocal(today);
        const from = formatLocal(new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000));

        await expect(fromInput).toHaveValue(from);
        await expect(toInput).toHaveValue(to);
    });

    test('move-to sheet should offer all six statuses', async ({ page, isMobile }) => {
        test.skip(isMobile, 'Move-to sheet is exercised on desktop paths');

        const firstCard = page.locator('[data-testid="job-board"] .job-card').first();
        await expect(firstCard).toBeVisible({ timeout: 10000 });
        await firstCard.getByRole('button', { name: 'Verschieben nach...' }).first().click();

        const sheet = page.getByRole('dialog', { name: 'Verschieben nach...' });
        await expect(sheet).toBeVisible();
        for (const column of DE.board.columns) {
            await expect(sheet.getByRole('button', { name: column })).toHaveCount(1);
        }
        await page.keyboard.press('Escape');
        await expect(sheet).not.toBeVisible();
    });

    test('edge fades stay pinned to the board edges after horizontal scrolling', async ({ page, isMobile }) => {
        test.skip(isMobile, 'Edge fades only exist on the desktop board');

        const board = page.locator('[data-testid="job-board"]');
        await expect(board).toBeVisible({ timeout: 10000 });

        // At rest, the right fade hints at more content at the board's right edge
        const leftFade = page.getByTestId('job-board-fade-left');
        const rightFade = page.getByTestId('job-board-fade-right');
        await expect(rightFade).toHaveCSS('opacity', '1');
        await expect(leftFade).toHaveCSS('opacity', '0');

        // Scroll the board to the far end
        await board.evaluate((el) => {
            el.scrollLeft = el.scrollWidth - el.clientWidth;
            el.dispatchEvent(new Event('scroll'));
        });

        await expect(leftFade).toHaveCSS('opacity', '1');
        await expect(rightFade).toHaveCSS('opacity', '0');

        // The fades must remain aligned with the board viewport edges instead of
        // drifting with the scroll content (regression: they painted over cards).
        const alignment = await page.evaluate(() => {
            const boardEl = document.querySelector('[data-testid="job-board"]');
            const leftEl = document.querySelector('[data-testid="job-board-fade-left"]');
            const rightEl = document.querySelector('[data-testid="job-board-fade-right"]');
            if (!boardEl || !leftEl || !rightEl) return null;
            const boardRect = boardEl.getBoundingClientRect();
            const leftRect = leftEl.getBoundingClientRect();
            const rightRect = rightEl.getBoundingClientRect();
            return {
                boardLeft: boardRect.left,
                boardRight: boardRect.right,
                leftFadeLeft: leftRect.left,
                rightFadeRight: rightRect.right,
            };
        });
        expect(alignment).not.toBeNull();
        expect(Math.abs(alignment!.leftFadeLeft - alignment!.boardLeft)).toBeLessThanOrEqual(1);
        expect(Math.abs(alignment!.rightFadeRight - alignment!.boardRight)).toBeLessThanOrEqual(1);
    });
});

test('desktop board fills the shell and pages each status after filtering', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Desktop board');
    await page.setViewportSize({ width: 1440, height: 900 });
    const jobs = Array.from({ length: 420 }, (_, index) => ({
        id: String(index).padStart(4, '0'),
        company: `Company ${index}`, position: 'Developer',
        status: index < 350 ? 'RESEARCH' : 'APPLIED',
        date_added: '2026-01-01', last_updated: '2026-01-01',
    }));
    await page.route('**/rest/v1/jobs?*', route => {
        if (route.request().method() === 'PATCH') {
            return route.fulfill({ json: { updated_at: new Date().toISOString() } });
        }
        return route.fulfill({ headers: rangeHeaders(jobs.length), json: jobs });
    });
    await navigateTo(page, '/');
    const research = page.locator('#column-RESEARCH');
    const cards = research.locator('.job-card');
    await expect(cards).toHaveCount(25);
    await expect(page.locator('#column-APPLIED .job-card')).toHaveCount(25);
    const search = page.getByPlaceholder(/Suche nach Firma/).filter({ visible: true });
    const add = page.getByRole('button', { name: DE.board.addJob, exact: true });
    expect(Math.abs((await search.boundingBox())!.y - (await add.boundingBox())!.y)).toBeLessThan(10);
    const board = await page.getByTestId('job-board').boundingBox();
    expect(board!.y + board!.height).toBeCloseTo(900 - 32, 0);
    await research.getByRole('button', { name: /Nächste 25/ }).click();
    await expect(cards).toHaveCount(50);
    await expect(page.locator('#column-APPLIED .job-card')).toHaveCount(25);
    await search.fill('Company 349');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Company 349');
    await search.clear();
    await expect(cards).toHaveCount(25);

    const first = cards.first();
    const company = await first.locator('p').first().innerText();
    await first.dragTo(page.locator('[data-column-id="TO_APPLY"]'));
    await expect(page.locator('#column-TO_APPLY .job-card')).toContainText(company);
    await expect(cards).toHaveCount(25);
});

test('Move closes when scrolling hides its trigger on either axis', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Desktop popover');
    await page.setViewportSize({ width: 1280, height: 800 });
    const jobs = Array.from({ length: 30 }, (_, i) => ({
        id: String(i), company: `Example ${i}`, position: 'Developer', status: 'RESEARCH',
        date_added: '2026-01-01', last_updated: '2026-01-01',
    }));
    await page.route('**/rest/v1/jobs?*', route => route.fulfill({ headers: rangeHeaders(jobs.length), json: jobs }));
    await navigateTo(page, '/');
    const column = page.locator('#column-RESEARCH');
    const trigger = column.getByRole('button', { name: DE.board.moveTo }).first();
    const panel = page.getByRole('dialog', { name: /Verschieben/ });
    for (const scroller of [column, page.getByTestId('job-board')]) {
        await trigger.click();
        await expect(panel).toBeVisible();
        await scroller.evaluate(el => el.scrollTo(el.scrollWidth, el.scrollHeight));
        await expect(trigger).not.toBeInViewport();
        await expect(panel).toBeHidden();
        await scroller.evaluate(el => el.scrollTo(0, 0));
    }
});
