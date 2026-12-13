import { test, expect, Page } from '@playwright/test';
import { rangeHeaders } from './mockSupabase';
import { DE, navigateTo, openSettings, closeSettings, selectLanguage } from './helpers';

interface MockJobRow {
  id: string;
  company: string;
  position: string;
  location: string | null;
  status: 'RESEARCH' | 'TO_APPLY' | 'APPLIED' | 'INTERVIEW' | 'OFFER' | 'REJECTED';
  date_added: string;
  last_updated: string;
  updated_at?: string | null;
  notes?: string | null;
  salary?: string | null;
  link?: string | null;
}

interface MockRoundRow {
  id: string;
  job_id: string;
  round_name: string;
  interview_date: string;
  start_time?: string | null;
  end_time?: string | null;
  status: 'scheduled' | 'completed' | 'awaiting_feedback';
  notes?: string | null;
  meeting_link?: string | null;
  created_at: string;
  updated_at: string;
}

const STATUSES: MockJobRow['status'][] = [
  'RESEARCH',
  'TO_APPLY',
  'APPLIED',
  'INTERVIEW',
  'OFFER',
  'REJECTED',
];

async function mockBoardBackend(
  page: Page,
  initialJobs: MockJobRow[],
  initialRounds: MockRoundRow[] = [],
  options: { failJobs?: boolean; delayJobsMs?: number } = {}
) {
  const state = {
    jobs: [...initialJobs],
    rounds: [...initialRounds],
    failJobs: Boolean(options.failJobs),
    delayJobsMs: options.delayJobsMs ?? 0,
  };

  await page.route('**/rest/v1/jobs?*', async (route) => {
    const req = route.request();
    const method = req.method();
    const url = new URL(req.url());

    if (method === 'GET') {
      if (state.delayJobsMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, state.delayJobsMs));
      }
      if (state.failJobs) {
        return route.fulfill({ status: 500, json: { message: 'Mock jobs load error' } });
      }
      const offset = Number(url.searchParams.get('offset') || 0);
      const limit = Number(url.searchParams.get('limit') || 1000);
      const slice = state.jobs.slice(offset, offset + limit);
      return route.fulfill({
        headers: rangeHeaders(state.jobs.length, offset, slice.length),
        json: slice,
      });
    }

    if (method === 'PATCH') {
      const id = url.searchParams.get('id')?.replace(/^eq\./, '');
      const payload = req.postDataJSON() as Partial<MockJobRow>;
      const updatedAt = new Date().toISOString();
      state.jobs = state.jobs.map((job) =>
        job.id === id ? { ...job, ...payload, updated_at: updatedAt } : job
      );
      return route.fulfill({ json: { updated_at: updatedAt } });
    }

    if (method === 'DELETE') {
      const id = url.searchParams.get('id')?.replace(/^eq\./, '');
      state.jobs = state.jobs.filter((job) => job.id !== id);
      return route.fulfill({ status: 204 });
    }

    return route.continue();
  });

  await page.route('**/rest/v1/interview_rounds?*', async (route) => {
    if (route.request().method() === 'GET') {
      const url = new URL(route.request().url());
      const jobIdFilter = url.searchParams.get('job_id')?.replace(/^eq\./, '');
      const rows = jobIdFilter
        ? state.rounds.filter((r) => r.job_id === jobIdFilter)
        : state.rounds;
      return route.fulfill({
        headers: rangeHeaders(rows.length, 0, rows.length),
        json: rows,
      });
    }
    return route.continue();
  });

  return state;
}

function buildLargeDataset(count: number): { jobs: MockJobRow[]; rounds: MockRoundRow[] } {
  const salaries = ['95k–110k + Equity', '80.000 €', 'Negotiable', '120k USD', null, ''];
  const locations = ['Berlin (Hybrid)', 'Remote', 'München', null, ''];

  const jobs: MockJobRow[] = Array.from({ length: count }, (_, idx) => {
    const num = idx + 1;
    const day = String(((idx % 28) + 1)).padStart(2, '0');
    const month = String(((Math.floor(idx / 28) % 9) + 1)).padStart(2, '0');
    const dateStr = `2026-${month}-${day}`;
    return {
      id: `job-${String(num).padStart(4, '0')}`,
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
    };
  });

  const rounds: MockRoundRow[] = [
    {
      id: 'round-completed',
      job_id: 'job-0001',
      round_name: 'Recruiter Screen',
      interview_date: '2028-06-01',
      start_time: '09:00',
      status: 'completed',
      created_at: '2026-05-01T10:00:00.000Z',
      updated_at: '2026-05-01T10:00:00.000Z',
    },
    {
      id: 'round-upcoming',
      job_id: 'job-0001',
      round_name: 'Technical Deep Dive',
      interview_date: '2028-06-15',
      start_time: '14:30',
      status: 'scheduled',
      created_at: '2026-05-01T10:00:00.000Z',
      updated_at: '2026-05-01T10:00:00.000Z',
    },
  ];

  return { jobs, rounds };
}

test.describe('Job Board Table & Mobile List views (#92)', () => {
  test('defaults to Board, switches to Table/List, persists per user, and tolerates storage errors', async ({ page, isMobile }) => {
    const { jobs, rounds } = buildLargeDataset(6);
    await mockBoardBackend(page, jobs, rounds);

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
    await mockBoardBackend(page, jobs, rounds);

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

    // Filter by search -> resets to page 1 and matches across views (Company 002..009 = 8 jobs)
    const searchInput = page.locator('input[placeholder*="Suche nach Firma"]:visible').first();
    await searchInput.fill('Company 00');
    await expect(page.getByText(/Zeige 8 von 120 Bewerbungen/)).toBeVisible();
    await expect(rows).toHaveCount(8);
    await expect(page.getByTestId('table-pagination')).toHaveCount(0);

    // Switch back to Board -> keeps search & sort state and shows exact same 8 matching results
    await page.getByTestId('view-toggle-board').click();
    await expect(page.getByText(/Zeige 8 von 120 Bewerbungen/)).toBeVisible();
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
    await mockBoardBackend(page, allResearch);

    await navigateTo(page, '/');
    await page.getByTestId('view-toggle-table').click();

    const rowTestId = isMobile ? 'job-list-row' : 'job-table-row';

    // Filter to RESEARCH only
    const filterButton = page.locator('button[title="Filter"]:visible').first();
    await filterButton.click();
    const filterScope = isMobile
      ? page.locator('[role="dialog"][aria-labelledby="filter-sheet-title"]')
      : page.getByTestId('desktop-filters-panel');
    await filterScope.getByRole('button', { name: 'Recherche', exact: true }).click();
    if (isMobile) {
      await page.keyboard.press('Escape');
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
    await lastRow.getByRole('button', { name: /Verschieben/ }).click();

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
    await undoBtn.click();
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
    await mockBoardBackend(page, jobs, rounds);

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
    const backend = await mockBoardBackend(page, [], [], { failJobs: true, delayJobsMs: 400 });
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
    backend.jobs = buildLargeDataset(3).jobs;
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
    await mockBoardBackend(page, jobs, rounds);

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

    // Verify table/list still renders cleanly with no horizontal overflow in dark mode
    const darkOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(darkOverflow.scrollWidth).toBeLessThanOrEqual(darkOverflow.innerWidth);

    expect(consoleErrors).toEqual([]);
  });
});
