import { TRANSLATIONS } from '../src/constants';
import { test, expect, Page } from '@playwright/test';
import { setupMockSupabase } from './mockSupabase';
import { DE, navigateTo, openSettings, closeSettings, selectLanguage } from './helpers';

type JobStatus = 'RESEARCH' | 'TO_APPLY' | 'APPLIED' | 'INTERVIEW' | 'OFFER' | 'REJECTED';

const STATUSES: JobStatus[] = [
  'RESEARCH',
  'TO_APPLY',
  'APPLIED',
  'INTERVIEW',
  'OFFER',
  'REJECTED',
];

async function mockBoardBackend(
  page: Page,
  { jobs, rounds }: ReturnType<typeof buildLargeDataset>,
  { failJobs = false, delayJobsMs = 0 } = {}
) {
  const state = await setupMockSupabase(page, { seedInitialCompany: false });
  state.jobs = jobs.map(job => ({ ...job, user_id: state.userId }));
  state.rounds = rounds.map(round => ({ ...round, user_id: state.userId }));
  state.events = [];
  state.failJobs = failJobs;
  state.delayJobsMs = delayJobsMs;

  // Board visibility can request a logo. Local Vite only serves the SPA.
  await page.route('**/api/company-logos/resolve', route => route.fulfill({ json: { outcome: 'disabled' } }));
  if (!process.env.TEST_TAILWIND_PATH) {
    await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
  }

  return state;
}

function buildLargeDataset(count: number) {
  const salaries = ['95k–110k + Equity', '80.000 €', 'Negotiable', '120k USD', null, ''];
  const locations = ['Berlin (Hybrid)', 'Remote', 'München', null, ''];

  const jobs = Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    const day = String(((idx % 28) + 1)).padStart(2, '0');
    const month = String(((Math.floor(idx / 28) % 9) + 1)).padStart(2, '0');
    const dateStr = `2026-${month}-${day}`;
    return {
      id: `00000000-0000-4000-8000-${String(num).padStart(12, '0')}`,
      company:
        num === 1
          ? 'Alpha Supercalifragilistic Technologies GmbH & Co. KG'
          : `Company ${String(num).padStart(3, '0')}`,
      position:
        num === 1
          ? 'Staff Frontend Platform Architecture Engineer (Design Systems)'
          : `Engineer Role ${String(num).padStart(3, '0')}`,
      location: num === 2 ? null : locations[idx % locations.length],
      status: STATUSES[idx % STATUSES.length],
      date_added: dateStr,
      last_updated: dateStr,
      updated_at: `${dateStr}T11:30:00.000Z`,
      notes: `Notes for job ${num}`,
      salary: num === 2 ? null : salaries[idx % salaries.length],
      link: null,
    };
  });

  const rounds = jobs.length ? [
    {
      id: 'round-completed',
      job_id: jobs[0].id,
      round_name: 'Recruiter Screen',
      interview_date: '2028-06-01',
      start_time: '09:00',
      status: 'completed',
      created_at: '2026-05-01T10:00:00.000Z',
      updated_at: '2026-05-01T10:00:00.000Z',
    },
    {
      id: 'round-upcoming',
      job_id: jobs[0].id,
      round_name: 'Technical Deep Dive',
      interview_date: '2028-06-15',
      start_time: '14:30',
      status: 'scheduled',
      created_at: '2026-05-01T10:00:00.000Z',
      updated_at: '2026-05-01T10:00:00.000Z',
    },
  ] : [];

  return { jobs, rounds };
}

test.describe('Job Board Table & Mobile List views (#92)', () => {
  test('combined board filters preserve tie order across views and paginate only matches', async ({ page, isMobile }) => {
    const data = buildLargeDataset(29);
    const expected = data.jobs.slice(3).map(job => job.position);
    for (const [index, job] of data.jobs.entries()) {
      job.status = index === 0 ? 'OFFER' : 'APPLIED';
      job.notes = index === 1 ? '' : 'Follow up';
      job.date_added = index === 2 ? '2026-01-31' : '2026-02-01';
    }
    // Reverse the input so equal dates must be resolved by ascending ID.
    data.jobs.reverse();
    const { userId } = await mockBoardBackend(page, data);
    await page.addInitScript(id => {
      sessionStorage.setItem('careertrack.boardState.' + id, JSON.stringify({
        selection: {
          searchQuery: '  FOLLOW up ',
          statuses: ['APPLIED'],
          dateAddedFrom: '2026-02-01',
          dateAddedTo: '2026-02-01',
          lastUpdatedFrom: '', lastUpdatedTo: '',
        },
        mobileOpenStatuses: ['APPLIED'],
      }));
    }, userId);
    await navigateTo(page, '/');
    const cards = page.getByRole('heading', { level: 3, name: /^Engineer Role/ });
    const firstBatch = expected.slice(0, isMobile ? 8 : 25);
    await expect(cards).toHaveText(firstBatch);
    const chips = page.getByTestId('filter-chips');
    await chips.getByRole('button', { name: '+1 weitere' }).click();
    await expect(chips.getByRole('button', { name: /Suche · FOLLOW up/ })).toBeVisible();
    await chips.getByRole('button', { name: 'Weniger anzeigen' }).click();
    await page.getByTestId('view-toggle-table').click();
    const rows = page.getByTestId(isMobile ? 'job-list-row' : 'job-table-row');
    await expect(rows).toHaveCount(25);
    await expect(rows).toContainText(expected.slice(0, 25));
    await page.getByRole('button', { name: 'Weiter', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(expected[25]);
    await page.getByTestId('view-toggle-board').click();
    await expect(cards).toHaveText(firstBatch);
  });

  test('defaults to Board, switches to Table/List, persists per user, and tolerates storage errors', async ({ page, isMobile }) => {
    const { jobs, rounds } = buildLargeDataset(6);
    await mockBoardBackend(page, { jobs, rounds });

    // Clear any saved view preference once before initial navigation
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('__e2e_view_cleared')) {
        sessionStorage.setItem('__e2e_view_cleared', '1');
        Object.keys(localStorage)
          .filter((k) => k.startsWith('careertrack.boardView.'))
          .forEach((k) => localStorage.removeItem(k));
      }
    });

    await navigateTo(page, '/');
    const toggle = page.getByTestId('board-view-toggle');
    await expect(toggle).toBeVisible();

    const boardBtn = toggle.getByRole('button', { name: 'Board', exact: true });
    const altBtn = toggle.getByRole('button', {
      name: isMobile ? 'Liste' : 'Tabelle',
      exact: true,
    });

    await expect(boardBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(altBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('job-board')).toBeVisible();

    // Switch to Table / List
    await altBtn.click();
    await expect(altBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(boardBtn).toHaveAttribute('aria-pressed', 'false');

    if (isMobile) {
      await expect(page.getByTestId('job-mobile-list')).toBeVisible();
    } else {
      await expect(page.getByTestId('job-table')).toBeVisible();
    }

    // Verify per-user storage key was written
    const savedKeys = await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith('careertrack.boardView.'))
    );
    expect(savedKeys).toHaveLength(1);
    const savedValue = await page.evaluate((key) => localStorage.getItem(key), savedKeys[0]);
    expect(savedValue).toBe('table');

    // Reload preserves view preference (do NOT re-run the clearing addInitScript)
    await page.reload();
    await expect(page.getByTestId('view-toggle-table')).toHaveAttribute('aria-pressed', 'true');
    if (isMobile) {
      await expect(page.getByTestId('job-mobile-list')).toBeVisible();
    } else {
      await expect(page.getByTestId('job-table')).toBeVisible();
    }

    // Switching back to Board persists
    await boardBtn.click();
    await expect(boardBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('job-board')).toBeVisible();

    // Verify safe fallback when localStorage throws
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.evaluate(() => {
      const fail = () => {
        throw new DOMException('Storage disabled', 'SecurityError');
      };
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        value: {
          getItem: fail,
          setItem: fail,
          removeItem: fail,
          clear: fail,
          key: () => null,
          length: 0,
        },
      });
    });

    await altBtn.click();
    await expect(altBtn).toHaveAttribute('aria-pressed', 'true');
    expect(pageErrors).toEqual([]);
  });

  test('renders 120 applications with semantic columns/list rows, shared filters & sort, and 25-row global pagination', async ({ page, isMobile }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const { jobs, rounds } = buildLargeDataset(120);
    await mockBoardBackend(page, { jobs, rounds });

    await navigateTo(page, '/');
    await expect(page.getByText(/Zeige 120 von 120 Bewerbungen/)).toBeVisible();

    // Switch to Table / List
    await page.getByTestId('view-toggle-table').click();

    const rowTestId = isMobile ? 'job-list-row' : 'job-table-row';
    const rows = page.getByTestId(rowTestId);
    await expect(rows).toHaveCount(25);

    // Pagination indicator for 120 items at 25/page -> 5 pages
    await expect(page.getByTestId('table-pagination-range')).toContainText('1–25');
    await expect(page.getByTestId('table-pagination-range')).toContainText('120');
    await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 1 von 5');

    // No inline editing, no drag-and-drop, no bulk checkboxes
    const container = isMobile ? page.getByTestId('job-mobile-list') : page.getByTestId('job-table');
    await expect(container.locator('input[type="checkbox"]')).toHaveCount(0);
    await expect(container.locator('input, select, textarea')).toHaveCount(0);
    await expect(container.locator('[draggable="true"]')).toHaveCount(0);

    if (!isMobile) {
      // Semantic table headers cover all 7 required columns + actions
      const headers = page.locator('[data-testid="job-table"] thead th[scope="col"]');
      await expect(headers).toHaveCount(8);
      await expect(headers.nth(0)).toContainText('Firma');
      await expect(headers.nth(1)).toContainText('Position');
      await expect(headers.nth(2)).toContainText('Status');
      await expect(headers.nth(3)).toContainText('Gehalt');
      await expect(headers.nth(4)).toContainText('Ort');
      await expect(headers.nth(5)).toContainText('Nächstes Gespräch');
      await expect(headers.nth(6)).toContainText('Aktualisiert');

      // Salary header must NOT be sortable (free-text salaries are never numerically compared)
      await expect(headers.nth(3).locator('button')).toHaveCount(0);
    }

    // Navigate to page 2 and page 5
    await page.getByRole('button', { name: 'Weiter', exact: true }).click();
    await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 2 von 5');
    await expect(page.getByTestId('table-pagination-range')).toContainText('26–50');
    await expect(rows).toHaveCount(25);

    // Sort by Company A–Z -> resets to page 1 and puts Alpha first
    if (isMobile) {
      await page.getByTitle(DE.board.moreActionsTitle).click();
      await page.getByRole('button', { name: DE.board.sort }).last().click();
      await page.getByRole('button', { name: 'Firma (A–Z)' }).click();
    } else {
      await page.locator('[data-testid="job-table"] thead th').nth(0).getByRole('button').click();
    }

    await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 1 von 5');
    await expect(rows.first()).toContainText('Alpha Supercalifragilistic');
    // Scheduled upcoming interview appears (localized DE format), completed round does not
    await expect(rows.first()).toContainText('15.06.2028 14:30');
    // Row 2 (Company 002) has missing location, salary, and next interview -> consistent '—'
    const row2 = rows.filter({ hasText: 'Company 002' }).first();
    await expect(row2).toContainText('—');

    // Filter by search -> resets to page 1 and matches across views (Company 002..009 and 100 both contain the term 00)
    const searchInput = page.locator('input[placeholder*="Suche nach Firma"]:visible').first();
    await searchInput.fill('Company 00');
    await expect(page.getByText(/Zeige 9 von 120 Bewerbungen/)).toBeVisible();
    await expect(rows).toHaveCount(9);
    await expect(rows.filter({ hasText: 'Company 100' })).toHaveCount(1);
    await expect(page.getByTestId('table-pagination')).toHaveCount(0);

    await page.locator('button[title="Filter"]:visible').click();
    const filters = page.getByRole('dialog');
    await filters.getByRole('button', { name: TRANSLATIONS.de.board.filters.reset }).click();
    if (isMobile) await filters.getByRole('button', { name: '120 Bewerbungen anzeigen' }).click();
    else await page.keyboard.press('Escape');
    await expect(rows.first()).toContainText('Alpha Supercalifragilistic');
    await searchInput.fill('Company 00');

    // Switch back to Board -> keeps search & sort state and shows exact same 9 matching results
    await page.getByTestId('view-toggle-board').click();
    await expect(page.getByText(/Zeige 9 von 120 Bewerbungen/)).toBeVisible();
    await expect(searchInput).toHaveValue('Company 00');
    await expect(page.getByTestId('job-board')).toBeVisible();

    // Clear search and verify existing Board pagination works (25/8 per status)
    await searchInput.clear();
    await expect(page.getByText(/Zeige 120 von 120 Bewerbungen/)).toBeVisible();

    expect(consoleErrors).toEqual([]);
  });

  test('reuses Move with Undo and clamps pagination after item leaves the last page', async ({ page, isMobile }) => {
    const { jobs } = buildLargeDataset(26);
    // Put all 26 jobs in RESEARCH so filtering to RESEARCH has 26 items (2 pages: 25 + 1)
    const allResearch = jobs.map((job) => ({ ...job, status: 'RESEARCH' as const }));
    const backend = await mockBoardBackend(page, { jobs: allResearch, rounds: [] });
    await page.emulateMedia({ reducedMotion: 'reduce' });

    await navigateTo(page, '/');
    await page.getByTestId('view-toggle-table').click();

    const rowTestId = isMobile ? 'job-list-row' : 'job-table-row';

    // Filter to RESEARCH only
    const filterButton = page.locator('button[title="Filter"]:visible').first();
    await filterButton.click();
    const filterScope = isMobile
      ? page.locator('[role="dialog"][aria-labelledby="filter-sheet-title"]')
      : page.getByTestId('desktop-filters-panel');
    await filterScope.getByRole('button', { name: 'Status', exact: true }).click();
    await filterScope.getByRole('button', { name: 'Recherche', exact: true }).click();
    if (isMobile) {
      await filterScope.getByRole('button', { name: '26 Bewerbungen anzeigen' }).click();
    } else {
      await filterButton.click();
    }

    // Go to page 2 (only 1 item on page 2)
    await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 1 von 2');
    await page.getByRole('button', { name: 'Weiter', exact: true }).click();
    await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 2 von 2');
    await expect(page.getByTestId(rowTestId)).toHaveCount(1);

    // Use Move on the sole row on page 2 to move it from RESEARCH -> APPLIED
    const lastRow = page.getByTestId(rowTestId).first();
    const move = lastRow.getByRole('button', { name: /Verschieben/ });
    await page.route('**/rest/v1/jobs?*', route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 400, json: { message: 'Rejected' } }) : route.fallback(), { times: 1 });
    await move.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Beworben', exact: true }).click();
    await expect(page.getByText(TRANSLATIONS.de.board.errorStatusUpdate)).toBeVisible();
    await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 2 von 2');
    await expect(move).toBeFocused();
    await page.keyboard.press('Enter');

    const moveDialog = page.getByRole('dialog', { name: /Verschieben nach/ });
    await expect(moveDialog).toBeVisible();
    await moveDialog.getByRole('button', { name: 'Beworben', exact: true }).click();
    await expect(moveDialog).toBeHidden();

    // Since RESEARCH filter is active, only 25 jobs remain -> page clamps to page 1 automatically!
    await expect(page.getByText(/Zeige 25 von 26 Bewerbungen/)).toBeVisible();
    await expect(page.getByTestId(rowTestId)).toHaveCount(25);
    await expect(page.getByTestId('table-pagination')).toHaveCount(0);

    // Undo toast restores it to RESEARCH -> 26 items again
    const undoBtn = page.getByRole('button', { name: 'Rückgängig', exact: true });
    await expect(undoBtn).toBeVisible();
    await expect(page.getByText(/→ Beworben/)).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Zeige 25 von 26' })).toBeFocused();
    await undoBtn.click();
    await expect.poll(() => backend.events.map(event => [event.from_status, event.to_status])).toEqual([
      ['RESEARCH', 'APPLIED'], ['APPLIED', 'RESEARCH'],
    ]);
    await expect(page.getByText(/Zeige 26 von 26 Bewerbungen/)).toBeVisible();
    await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 1 von 2');

    // Also verify clamping after an actual deletion reduces total from 26 to 25
    await page.getByRole('button', { name: 'Weiter', exact: true }).click();
    await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 2 von 2');

    // Switch to Board, delete one job, switch back to Table -> clamped to page 1 (25 rows)
    await page.getByTestId('view-toggle-board').click();
    const firstCard = page.locator('[data-testid="job-board"] .job-card').first();
    await expect(firstCard).toBeVisible();
    await firstCard.getByRole('button', { name: DE.board.deleteJob }).click();
    await page.getByRole('dialog').getByRole('button', { name: DE.board.confirmDelete }).click();
    await expect(page.getByText(/Zeige 25 von 25 Bewerbungen/)).toBeVisible();

    await page.getByTestId('view-toggle-table').click();
    await expect(page.getByTestId(rowTestId)).toHaveCount(25);
    await expect(page.getByTestId('table-pagination')).toHaveCount(0);
  });

  test('supports keyboard-only Details modal and Move dialog with focus restoration', async ({ page, isMobile }) => {
    const { jobs, rounds } = buildLargeDataset(5);
    await mockBoardBackend(page, { jobs, rounds });

    await navigateTo(page, '/');
    await page.getByTestId('view-toggle-table').click();

    const rowTestId = isMobile ? 'job-list-row' : 'job-table-row';
    const firstRow = page.getByTestId(rowTestId).first();
    await expect(firstRow).toBeVisible();

    // Details button via keyboard -> opens existing View Modal -> Escape restores focus
    const detailsBtn = firstRow.getByRole('button', { name: /Details/ });
    await detailsBtn.focus();
    await expect(detailsBtn).toBeFocused();
    await page.keyboard.press('Enter');

    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText(DE.board.viewJob);

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expect(detailsBtn).toBeFocused();

    // Move button via keyboard -> opens Move dialog -> Escape restores focus
    const moveBtn = firstRow.getByRole('button', { name: /Verschieben/ });
    await moveBtn.focus();
    await expect(moveBtn).toBeFocused();
    await page.keyboard.press('Enter');

    const moveDialog = page.getByRole('dialog', { name: /Verschieben nach/ });
    await expect(moveDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(moveDialog).toBeHidden();
    await expect(moveBtn).toBeFocused();
  });

  test('distinguishes loading, failure with retry, empty dataset, and filtered-empty states', async ({ page }) => {
    // 1. Loading state followed by failure state with Retry -> recovers into Empty dataset state
    const backend = await mockBoardBackend(page, buildLargeDataset(0), { failJobs: true, delayJobsMs: 400 });
    await page.goto('/');
    await expect(page.getByTestId('job-board-loading')).toBeVisible({ timeout: 5000 });

    await expect(page.getByTestId('job-board-error')).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('alert')).toContainText('Bewerbungen konnten nicht geladen werden');

    // Retry succeeds with 0 jobs -> empty dataset state in Table/List view
    backend.failJobs = false;
    backend.delayJobsMs = 0;
    await page.getByRole('button', { name: 'Erneut versuchen' }).click();
    await expect(page.getByTestId('job-board-error')).toHaveCount(0);

    await page.getByTestId('view-toggle-table').click();
    await expect(page.getByTestId('job-table-empty')).toBeVisible();
    await expect(page.getByText('Noch keine Bewerbungen')).toBeVisible();

    // 2. Filtered empty state (distinct from true empty dataset)
    backend.jobs = buildLargeDataset(3).jobs.map(job => ({ ...job, user_id: backend.userId }));
    await page.reload();
    await expect(page.getByTestId('job-table-empty')).toHaveCount(0);

    const searchInput = page.locator('input[placeholder*="Suche nach Firma"]:visible').first();
    await searchInput.fill('zzz-no-match-xyz');
    await expect(page.getByText('Keine Bewerbungen gefunden')).toBeVisible();
    await expect(page.getByTestId('job-table-empty')).toHaveCount(0);
  });

  test('renders cleanly in EN/DE, light/dark themes, and all target viewports without horizontal overflow', async ({ page, isMobile }) => {
    const consoleErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    const { jobs, rounds } = buildLargeDataset(30);
    await mockBoardBackend(page, { jobs, rounds });

    await navigateTo(page, '/');
    await page.getByTestId('view-toggle-table').click();

    // Check viewports appropriate to desktop vs mobile project
    const viewports = isMobile
      ? [
          { width: 390, height: 844 },
          { width: 360, height: 800 },
        ]
      : [
          { width: 1440, height: 900 },
          { width: 1280, height: 720 },
          { width: 768, height: 1024 },
        ];

    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflow.scrollWidth, `No horizontal page overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(
        overflow.innerWidth
      );
    }

    // Switch to English and check localized labels & US date formatting
    await selectLanguage(page, 'en');
    await expect(
      page.getByTestId('board-view-toggle').getByRole('button', {
        name: isMobile ? 'List' : 'Table',
        exact: true,
      })
    ).toBeVisible();

    if (!isMobile) {
      await expect(page.locator('[data-testid="job-table"] thead')).toContainText('Company');
      await expect(page.locator('[data-testid="job-table"] thead')).toContainText('Next Interview');
      await expect(page.getByTestId('table-pagination-page')).toContainText('Page 1 of 2');
    }

    // Verify dark mode toggles cleanly without errors
    const sidebar = await openSettings(page);
    await sidebar.getByRole('button', { name: 'Change theme' }).click();
    await sidebar.getByRole('menuitemradio', { name: 'Dark' }).click();
    await closeSettings(page);
    await expect(page.locator('html')).toHaveClass(/\bdark\b/);

    await expect(page.getByRole('button', { name: 'Active 20' })).toBeVisible();
    await page.getByRole('button', { name: 'Status', exact: true }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Is not' })).toBeVisible();
    await page.keyboard.press('Escape');

    const search = page.getByRole('combobox', { name: 'Search' });
    await search.fill('Muenchen');
    const location = page.getByRole('option', { name: /Location/ });
    if (isMobile) await location.tap();
    else await location.click();
    await expect(search).toHaveValue('');
    await expect(page.getByTestId('filter-chips')).toContainText('Location · Contains · Muenchen');

    // Verify table/list still renders cleanly with no horizontal overflow in dark mode
    const darkOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(darkOverflow.scrollWidth).toBeLessThanOrEqual(darkOverflow.innerWidth);

    expect(consoleErrors).toEqual([]);
  });
});

test('quick filters count all pages and status chips support exclusions and removal', async ({ page, isMobile }) => {
  await mockBoardBackend(page, buildLargeDataset(60));
  await navigateTo(page, '/');
  const all = page.getByRole('button', { name: 'Alle 60', exact: true });
  const active = page.getByRole('button', { name: 'Aktiv 40' });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('view-toggle-table').click();
  await page.getByRole('button', { name: 'Weiter', exact: true }).click();
  await active.click();
  await expect(page.getByTestId('table-pagination-page')).toContainText('Seite 1 von 2');
  await expect(page.getByText('Zeige 40 von 60 Bewerbungen')).toBeVisible();
  await all.click();
  await page.getByRole('button', { name: 'Status', exact: true }).click();
  const panel = page.getByRole('dialog');
  const apply = async (count: number) => {
    if (isMobile) await panel.getByRole('button', { name: count + ' Bewerbungen anzeigen' }).click();
    else {
      await expect(page.getByText('Zeige ' + count + ' von 60 Bewerbungen')).toBeVisible();
      await page.keyboard.press('Escape');
    }
  };
  await panel.getByRole('button', { name: 'Beworben', exact: true }).click();
  await apply(10);
  if (!isMobile) await expect(page.getByRole('button', { name: 'Status', exact: true })).toBeFocused();
  const chips = page.getByTestId('filter-chips');
  await chips.getByRole('button', { name: /Status · Beworben/ }).click();
  await panel.getByRole('button', { name: 'Beworben', exact: true }).click();
  await apply(60);
  await expect(chips).toHaveCount(0);
  await page.getByRole('button', { name: 'Status', exact: true }).click();
  await panel.getByRole('button', { name: 'Ist nicht' }).click();
  await panel.getByRole('button', { name: 'Abgelehnt', exact: true }).click();
  await apply(50);
  await expect(chips).toContainText('Ist nicht · Abgelehnt');
  await chips.getByRole('button', { name: 'Filter entfernen: Status' }).click();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await page.locator('button[title="Filter"]:visible').click();
  await panel.getByRole('searchbox').fill('angebot');
  await panel.getByRole('button', { name: 'Angebote' }).click();
  if (isMobile) await apply(10);
  await expect(page.getByText('Zeige 10 von 60 Bewerbungen')).toBeVisible();
});

test('mobile dismissal always discards the status preview and restores focus', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Mobile sheet only');
  await mockBoardBackend(page, buildLargeDataset(6));
  await navigateTo(page, '/');
  const trigger = page.getByRole('button', { name: 'Status', exact: true });
  const panel = page.getByRole('dialog');
  for (const action of ['Abbrechen', 'Escape', 'backdrop', TRANSLATIONS.de.board.close]) {
    await trigger.focus();
    await page.keyboard.press('Enter');
    await panel.getByRole('button', { name: 'Recherche' }).click();
    await expect(panel.getByRole('button', { name: '1 Bewerbung anzeigen' })).toBeVisible();
    await expect(page.getByText('Zeige 6 von 6 Bewerbungen')).toBeVisible();
    if (action === 'Escape') await page.keyboard.press('Escape');
    else if (action === 'backdrop') await page.mouse.click(10, 10);
    else await panel.getByRole('button', { name: action, exact: true }).click();
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(page.getByTestId('filter-chips')).toHaveCount(0);
  }
});

test('status filters remain available when only interview rounds fail', async ({ page, isMobile }) => {
  const backend = await mockBoardBackend(page, buildLargeDataset(6));
  backend.failRounds = true;
  await navigateTo(page, '/');
  const alert = page.getByRole('alert').filter({ hasText: TRANSLATIONS.de.board.roundsUnavailable });
  await expect(alert).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aktiv 4' })).toBeVisible();
  await page.locator('button[title="Filter"]:visible').click();
  const panel = page.getByRole('dialog');
  if (isMobile) {
    await expect(panel.getByRole('button', { name: TRANSLATIONS.de.board.close })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(panel.getByRole('button', { name: '6 Bewerbungen anzeigen' })).toBeFocused();
  }
  await panel.getByRole('button', { name: 'Status', exact: true }).click();
  await panel.getByRole('button', { name: 'Beworben', exact: true }).click();
  if (isMobile) await panel.getByRole('button', { name: '1 Bewerbung anzeigen' }).click();
  else await page.keyboard.press('Escape');
  await expect(page.getByText('Zeige 1 von 6 Bewerbungen')).toBeVisible();
  backend.failRounds = false;
  await alert.getByRole('button', { name: TRANSLATIONS.de.board.retry }).click();
  await expect.poll(() => backend.getCounts.interview_rounds).toBeGreaterThan(1);
  await expect(alert).toBeHidden();
  await expect(page.getByText('Zeige 1 von 6 Bewerbungen')).toBeVisible();
});

test('rapid local search converts a scoped suggestion into one editable field rule (#151)', async ({ page, isMobile }) => {
  const data = buildLargeDataset(4);
  Object.assign(data.jobs[0], { company: 'Siemens', position: 'Sales Manager', status: 'APPLIED' });
  Object.assign(data.jobs[1], { notes: 'Berlin', status: 'APPLIED' });
  Object.assign(data.jobs[2], { location: 'Hamburg' });
  Object.assign(data.jobs[3], { location: 'Berlin' });
  await mockBoardBackend(page, data);
  await navigateTo(page, '/');
  await page.getByTestId('view-toggle-table').click();
  await page.getByRole('button', { name: 'Status', exact: true }).click();
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Beworben', exact: true }).click();
  if (isMobile) await panel.getByRole('button', { name: '3 Bewerbungen anzeigen' }).click();
  else await page.keyboard.press('Escape');
  const search = page.getByRole('combobox', { name: 'Suche' });
  const calls: string[] = [];
  page.on('request', request => { if (request.url().includes('/rest/v1/')) calls.push(request.url()); });
  await search.pressSequentially('Siemens Manager');
  const rows = page.getByTestId(isMobile ? 'job-list-row' : 'job-table-row');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Siemens');
  await search.fill('Muenchen');
  await search.fill('Berlin');
  await expect(page.getByRole('option', { name: 'Alle Felder 2' })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Standort 1' })).toBeVisible();
  await search.press('Escape');
  await expect(search).toHaveValue('Berlin');
  await search.press('ArrowUp');
  await search.press('ArrowUp');
  await expect(page.getByRole('option', { selected: true })).toContainText('Standort');
  await search.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Siemens');
  expect(calls).toEqual([]);
  const chip = page.getByRole('button', { name: /Standort · Enthält · Berlin/ });
  await chip.click();
  await panel.getByRole('combobox', { name: 'Vergleich' }).selectOption('include');
  await panel.getByRole('button', { name: 'Hamburg', exact: true }).click();
  if (isMobile) await panel.getByRole('button', { name: '1 Bewerbung anzeigen' }).click();
  else await page.keyboard.press('Escape');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Company 003');
  await page.getByRole('button', { name: 'Standort', exact: true }).click();
  await expect(panel.getByRole('button', { name: 'Hamburg', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('replacing a location keeps the other selected values and input focus (#151)', async ({ page, isMobile }) => {
  const data = buildLargeDataset(3);
  data.jobs.forEach((job, i) => { job.location = ['Berlin', 'Hamburg', 'Bonn'][i]; });
  await mockBoardBackend(page, data);
  await navigateTo(page, '/');
  await page.getByRole('button', { name: 'Standort', exact: true }).click();
  const panel = page.getByRole('dialog');
  for (const name of ['Berlin', 'Hamburg']) {
    await panel.getByRole('button', { name, exact: true }).click();
  }
  const first = panel.getByRole('textbox', { name: 'Standort 1' });
  await first.selectText();
  await page.keyboard.press('Backspace');
  await expect(first).toBeFocused();
  await expect(first).toHaveValue('');
  await page.keyboard.type('Bonn');
  await expect(first).toHaveValue('Bonn');
  await expect(panel.getByRole('textbox', { name: 'Standort 2' })).toHaveValue('Hamburg');
  if (isMobile) await panel.getByRole('button', { name: '2 Bewerbungen anzeigen' }).click();
  else await page.keyboard.press('Escape');
  await expect(page.getByTestId('filter-chips')).toContainText('Bonn, Hamburg');
  await expect(page.getByText('Zeige 2 von 3 Bewerbungen')).toBeVisible();

  const search = page.getByRole('combobox', { name: 'Suche' });
  await search.fill('Company');
  await expect(page.getByRole('option')).toHaveCount(4);
  await search.press('Escape');
  await search.press('ArrowUp');
  await expect(page.getByRole('option', { selected: true })).toContainText('Notizen');
  await search.press('ArrowDown');
  await expect(page.getByRole('option', { selected: true })).toContainText('Alle Felder');
});

test('embedded search opens the suggested field and removes its rule (#151)', async ({ page, isMobile }) => {
  await mockBoardBackend(page, buildLargeDataset(3));
  await navigateTo(page, '/');
  await page.locator('button[title="Filter"]:visible').click();
  const panel = page.getByRole('dialog');
  await panel.getByRole('button', { name: 'Suche', exact: true }).click();
  await panel.getByRole('combobox').fill('Berlin');
  const suggestion = panel.getByRole('option', { name: 'Standort 1' });
  if (isMobile) await suggestion.tap();
  else await suggestion.click();
  await expect(panel).toHaveAccessibleName('Standort');
  await expect(panel.getByRole('textbox', { name: 'Standort 1' })).toHaveValue('Berlin');
  await panel.getByRole('button', { name: 'Filter entfernen', exact: true }).click();
  if (isMobile) await panel.getByRole('button', { name: '3 Bewerbungen anzeigen' }).click();
  else await page.keyboard.press('Escape');
  await expect(page.getByTestId('filter-chips')).toHaveCount(0);
  await expect(page.getByText('Zeige 3 von 3 Bewerbungen')).toBeVisible();
});

test('replacing the only excluded location preserves Include empty until removal (#173)', async ({ page, isMobile }) => {
  const data = buildLargeDataset(3);
  data.jobs.forEach((job, i) => { job.location = ['Berlin', 'Bonn', null][i]; });
  await mockBoardBackend(page, data);
  await navigateTo(page, '/');
  await page.getByRole('button', { name: 'Standort', exact: true }).click();
  const panel = page.getByRole('dialog');
  const comparison = panel.getByRole('combobox', { name: 'Vergleich' });
  await comparison.selectOption('exclude');
  const field = panel.getByRole('textbox', { name: 'Standort 1' });
  await field.fill('Berlin');
  const includeEmpty = panel.getByRole('checkbox', { name: 'Leere Werte einschließen' });
  await includeEmpty.check();
  const twoMatches = isMobile
    ? panel.getByRole('button', { name: '2 Bewerbungen anzeigen' })
    : page.getByText('Zeige 2 von 3 Bewerbungen');
  await expect(twoMatches).toBeVisible();

  await field.selectText();
  await page.keyboard.press('Backspace');
  await expect(field).toHaveValue('');
  await page.keyboard.type('Bonn');
  await expect(includeEmpty).toBeChecked();
  await expect(twoMatches).toBeVisible();
  if (isMobile) await panel.getByRole('button', { name: '2 Bewerbungen anzeigen' }).click();
  else await page.keyboard.press('Escape');
  await expect(page.getByText('Zeige 2 von 3 Bewerbungen')).toBeVisible();

  await page.getByTestId('filter-chips').getByRole('button', { name: /Standort · Ist nicht · Bonn/ }).click();
  await expect(includeEmpty).toBeChecked();
  await panel.getByRole('button', { name: 'Filter entfernen', exact: true }).click();
  await comparison.selectOption('notContains');
  await field.fill('Berlin');
  await expect(includeEmpty).not.toBeChecked();
});

test('CSV scope counts applications and exports ordered matches across pages with all rounds', async ({ page, isMobile }) => {
  const data = buildLargeDataset(27);
  data.jobs.forEach((job, i) => { job.status = i === 26 ? 'REJECTED' : 'APPLIED'; });
  await mockBoardBackend(page, data);
  const board = TRANSLATIONS.de.board;
  await navigateTo(page, '/');
  await page.getByRole('button', { name: 'Aktiv 26' }).click();
  await page.getByTestId('view-toggle-table').click();
  await page.getByRole('button', { name: 'Weiter', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: board.exportCSV });
  for (const all of [false, true]) {
    if (isMobile) await page.getByTitle(board.filters.moreActionsTitle).click();
    await page.getByRole('button', { name: board.exportCSV, exact: true }).click();
    await expect(dialog.getByRole('radio', { name: /26/ })).toBeChecked();
    const entire = dialog.getByRole('radio', { name: /27/ });
    await expect(entire).toBeVisible();
    if (all) await entire.check();
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: board.exportCSV }).click();
    const csv = await (await download).createReadStream();
    const chunks = [];
    for await (const chunk of csv) chunks.push(chunk);
    const rows = Buffer.concat(chunks).toString('utf8').split('\n').slice(1);
    expect(rows).toHaveLength(all ? 28 : 27);
    expect(rows[0]).toContain(all ? 'Company 027' : 'Company 026');
    expect(rows.at(-2)).toContain('Recruiter Screen');
    expect(rows.at(-1)).toContain('Technical Deep Dive');
    await expect(isMobile ? page.getByTitle(board.filters.moreActionsTitle) : page.getByTitle(board.exportCSV)).toBeFocused();
  }
});

test('CSV retry blocks missing rounds for both scopes and missing history only for matches', async ({ page, isMobile }) => {
  const backend = await mockBoardBackend(page, buildLargeDataset(2));
  backend.failRounds = true;
  backend.failAt = 0;
  await page.addInitScript(id => {
    localStorage.setItem('career_track_language', 'en');
    localStorage.setItem('career_track_theme', 'dark');
    sessionStorage.setItem('careertrack.boardState.' + id, JSON.stringify({
      selection: { searchQuery: '', dates: { appliedOn: 'today' } },
    }));
  }, backend.userId);
  const board = TRANSLATIONS.en.board;
  await navigateTo(page, '/');
  await expect(page.getByText(board.filters.historyError, { exact: false })).toBeVisible();
  const opener = isMobile ? page.getByTitle(board.filters.moreActionsTitle) : page.getByTitle(board.exportCSV);
  if (isMobile) await opener.click();
  await page.getByRole('button', { name: board.exportCSV, exact: true }).click();
  const dialog = page.getByRole('dialog', { name: board.exportCSV });
  const submit = dialog.getByRole('button', { name: board.exportCSV });
  const retry = dialog.getByRole('button', { name: board.retry });
  await expect(dialog.getByRole('alert')).toContainText(board.csvRoundsError);
  await expect(submit).toBeDisabled();
  await dialog.getByRole('radio', { name: /All applications/ }).check();
  await expect(submit).toBeDisabled();
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => backend.getCounts.interview_rounds).toBeGreaterThan(1);
  await expect(retry).toBeFocused();
  backend.failRounds = false;
  await page.keyboard.press('Enter');
  await expect(submit).toBeEnabled();
  await dialog.getByRole('radio', { name: /Matching applications/ }).check();
  await expect(dialog.getByRole('alert')).toContainText(board.filters.historyError);
  await expect(submit).toBeDisabled();
  backend.failAt = -1;
  await retry.click();
  await expect(submit).toBeEnabled();
  await expect(submit).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
});

test('filtered board exposes every move destination during drag and from the keyboard', async ({ page, isMobile }) => {
  const data = buildLargeDataset(1);
  data.jobs[0].status = 'APPLIED';
  await mockBoardBackend(page, data);
  await navigateTo(page, '/');
  const board = TRANSLATIONS.de.board;
  await page.getByRole('button', { name: 'Aktiv 1' }).click();
  const columns = page.getByTestId('job-board').locator('[data-column-id]');
  await expect(columns).toHaveCount(1);
  await page.getByRole('button', { name: board.filters.showEmptyColumns }).click();
  await expect(columns).toHaveCount(6);
  await page.getByRole('button', { name: board.filters.hideEmptyColumns }).click();
  await expect(columns).toHaveCount(1);
  const card = page.locator('#column-APPLIED .job-card');
  if (isMobile) {
    await card.dispatchEvent('touchstart', { touches: [{ identifier: 1, clientX: 100, clientY: 400 }] });
    await expect(columns).toHaveCount(6);
    await card.dispatchEvent('touchcancel');
  } else {
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    await card.dispatchEvent('dragstart', { dataTransfer: transfer });
    await expect(columns).toHaveCount(6);
    await card.dispatchEvent('dragend', { dataTransfer: transfer });
    await transfer.dispose();
  }
  await expect(columns).toHaveCount(1);
  await card.getByRole('button', { name: board.moveTo, exact: true }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  for (const status of STATUSES) {
    const target = dialog.getByRole('button', { name: board.status[status], exact: true });
    if (status === 'APPLIED') await expect(target).toBeDisabled();
    else await expect(target).toBeEnabled();
  }
  await dialog.getByRole('button', { name: board.status.REJECTED, exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: board.filters.noResults })).toBeVisible();
  await page.getByRole('button', { name: board.undo, exact: true }).click();
  await expect(card).toBeVisible();

  // Drop on a previously hidden column.
  const destination = page.locator('[data-column-id="REJECTED"]');
  if (isMobile) {
    await card.dispatchEvent('touchstart', { touches: [{ identifier: 1, clientX: 100, clientY: 400 }] });
    await destination.scrollIntoViewIfNeeded();
    const box = await destination.boundingBox();
    await card.dispatchEvent('touchmove', {
      touches: [{ identifier: 1, clientX: box.x + 30, clientY: box.y + 25 }],
    });
    await card.dispatchEvent('touchend');
  } else {
    // Move past the browser drag threshold before resolving the hidden target.
    await card.hover();
    const source = await card.boundingBox();
    await page.mouse.down();
    await page.mouse.move(source.x + 200, source.y + 30);
    await expect(columns).toHaveCount(6);
    const target = await page.locator('[data-column-id="RESEARCH"]').boundingBox();
    await page.mouse.move(target.x + 120, target.y + 80, { steps: 6 });
    await page.mouse.move(target.x + 120, target.y + 100);
    await page.mouse.up();
  }
  await expect(page.getByRole('heading', { name: board.filters.noResults })).toBeVisible();
});

test('Undo refreshes days since applying from the reverse Application Event', async ({ page }) => {
  const backend = await setupMockSupabase(page);
  if (!process.env.TEST_TAILWIND_PATH) await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
  backend.jobs[0].status = 'APPLIED';
  backend.events[0].to_status = 'APPLIED';
  backend.events[0].occurred_on = '2020-01-01';
  await page.addInitScript(id => sessionStorage.setItem('careertrack.boardState.' + id, JSON.stringify({
    selection: { searchQuery: '', appliedDays: { min: 1 } },
  })), backend.userId);
  await page.goto('/');
  await expect(page.getByText('Zeige 1 von 1 Bewerbungen')).toBeVisible();
  await page.getByTestId('view-toggle-table').click();
  await page.getByRole('button', { name: /Verschieben nach/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Recherche', exact: true }).click();
  await expect.poll(() => backend.getCounts.application_events).toBe(2);
  await expect(page.getByText('Zeige 1 von 1 Bewerbungen')).toBeVisible();
  await page.getByRole('button', { name: 'Rückgängig', exact: true }).click();
  await expect(page.getByText('Zeige 0 von 1 Bewerbungen')).toBeVisible();
});

for (const editStatus of [false, true]) {
  const scenario = editStatus ? 'an explicit status edit' : 'a notes-only edit';
  test('saving ' + scenario + ' after a pending move', async ({ page }) => {
    const backend = await mockBoardBackend(page, { jobs: buildLargeDataset(1).jobs, rounds: [] });
    const board = TRANSLATIONS.de.board;
    await page.goto('/');
    const card = page.locator('.job-card');
    let releaseMove: () => void;
    const pending = new Promise<void>(resolve => { releaseMove = resolve; });
    await page.route('**/rest/v1/jobs?*', async route => {
      if (route.request().method() === 'PATCH') await pending;
      await route.fallback();
    });
    await card.getByRole('button', { name: board.moveTo }).click();
    await page.getByRole('dialog').getByRole('button', { name: board.status.APPLIED, exact: true }).click();
    try {
      await card.getByRole('button', { name: board.editJob }).click();
      await page.locator('#job-notes').fill('Updated while moving');
    } finally {
      releaseMove();
    }
    await expect(page.getByText(/→ Beworben/)).toBeVisible();
    if (editStatus) await page.locator('#job-status').selectOption('OFFER');
    const save = page.waitForRequest(request => request.method() === 'PATCH' && request.url().includes('/rest/v1/jobs?'));
    await page.getByRole('button', { name: board.save, exact: true }).click();
    const payload = (await save).postDataJSON();
    await expect.poll(() => backend.jobs[0].notes).toBe('Updated while moving');
    expect(backend.jobs[0].status).toBe(editStatus ? 'OFFER' : 'APPLIED');
    if (editStatus) expect(payload.status).toBe('OFFER');
    else expect(payload).not.toHaveProperty('status');
    expect(backend.events.map(event => event.to_status)).toEqual(editStatus ? ['APPLIED', 'OFFER'] : ['APPLIED']);
  });
}

test('focused Undo survives the timeout and closing restores results focus', async ({ page }) => {
  await mockBoardBackend(page, buildLargeDataset(1));
  await page.clock.install();
  await page.goto('/');
  const board = TRANSLATIONS.de.board;
  await page.getByTestId('view-toggle-table').click();
  await page.getByRole('button', { name: /Verschieben nach/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: board.status.APPLIED, exact: true }).click();
  const undo = page.getByRole('button', { name: board.undo, exact: true });
  await undo.focus();
  await page.clock.fastForward(7000);
  await expect(undo).toBeFocused();
  await page.keyboard.press('Tab');
  const close = page.getByRole('status').getByRole('button', { name: board.close, exact: true });
  await page.clock.fastForward(7000);
  await expect(close).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(undo).toBeHidden();
  await expect(page.getByRole('status').filter({ hasText: 'Zeige 1 von 1' })).toBeFocused();

  await page.getByRole('button', { name: /Verschieben nach/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: board.status.OFFER, exact: true }).click();
  await undo.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(undo).not.toBeFocused();
  await page.clock.fastForward(7000);
  await expect(undo).toBeHidden();
});
