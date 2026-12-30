import { test, expect } from '@playwright/test';
import { setupMockSupabase } from './mockSupabase';

for (const view of ['board', 'table']) test('production interaction budgets on ' + view, async ({ page, browser, isMobile }) => {
  test.skip(!process.env.BOARD_BENCH_URL, 'Requires the isolated production preview described in docs/board-performance.md');
  test.setTimeout(120_000);
  page.setDefaultTimeout(8000);
  expect(process.env.TEST_TAILWIND_PATH).toBeTruthy();
  const backend = await setupMockSupabase(page);
  backend.cap = 500;
  const statuses = ['RESEARCH', 'TO_APPLY', 'APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'];
  const seed = backend.jobs[0];
  const event = backend.events[0];
  backend.jobs = Array.from({ length: 1000 }, (_, i) => ({
    ...seed, id: String(i).padStart(4, '0'), company: 'Company ' + i,
    location: i % 4 ? 'München' : '', status: statuses[i % 6], notes: i % 3 ? 'Follow up' : '',
  }));
  backend.companies = backend.jobs.map(job => ({
    ...backend.companies[0], id: job.id, display_name: job.company, normalized_name: job.company.toLowerCase(),
  }));
  backend.jobCompanies = backend.jobs.map(job => ({
    ...backend.jobCompanies[0], job_id: job.id, company_id: job.id, normalized_company_name_snapshot: job.company.toLowerCase(),
  }));
  backend.events = Array.from({ length: 10000 }, (_, i) => {
    const job = backend.jobs[i % 1000];
    const step = Math.floor(i / 1000);
    // Only the final page pair supplies the current status for every application.
    const statusAt = (n: number) => n === 9 ? job.status : statuses[(i % 1000 + 1 + n % 5) % 6];
    return { ...event, job_id: job.id, id: String(i).padStart(5, '0'),
      from_status: step === 0 ? null : statusAt(step - 1), to_status: statusAt(step) };
  });
  backend.rounds = backend.jobs.slice(0, 600).map(job => ({
    id: job.id, job_id: job.id, interview_date: job.date_added, status: 'scheduled', round_name: 'First',
  }));
  await page.addInitScript(({ userId, view }) => {
    localStorage.setItem('career_track_language', 'de');
    localStorage.setItem('careertrack.boardView.' + userId, view);
  }, { userId: backend.userId, view });
  const requests: string[] = [];
  page.on('request', request => {
    if (['fetch', 'xhr'].includes(request.resourceType())) requests.push(request.url());
  });
  await page.goto(process.env.BOARD_BENCH_URL!);
  const results = page.locator('[role=status][aria-atomic=true]').filter({ hasText: 'Zeige' });
  await results.filter({ hasText: '1000 von 1000' }).waitFor();
  const cold = await page.evaluate(() => performance.now());
  await expect(page.getByTestId('view-toggle-' + view)).toHaveAttribute('aria-pressed', 'true');
  expect(backend.getCounts).toEqual({ jobs: 2, interview_rounds: 2, application_events: 0 });
  await page.keyboard.press('f');
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Tage im Status', { exact: true }).click();
  const start = await page.evaluate(() => performance.now());
  await dialog.getByRole('spinbutton').fill('0');
  if (isMobile) await dialog.getByRole('button', { name: /1000/ }).click();
  else await page.keyboard.press('Escape');
  await results.filter({ hasText: '1000 von 1000' }).waitFor();
  expect(backend.offsets).toEqual(Array.from({ length: 20 }, (_, i) => i * 500));
  const history = await page.evaluate(() => performance.now()) - start;
  requests.length = 0;
  const times = await page.evaluate(async view => {
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    const menu = document.querySelector<HTMLButtonElement>('[aria-keyshortcuts="F"]')!;
    const search = document.querySelector<HTMLInputElement>('[aria-keyshortcuts="/"]')!;
    const [all, active] = document.querySelectorAll<HTMLButtonElement>('[role=group] > button[aria-pressed]');
    const status = document.querySelector('[role=status][aria-atomic=true][tabindex="-1"]')!;
    const count = (n: number) => status.textContent?.includes('Zeige ' + n + ' von 1000');
    const changeView = (mode: string) => {
      const toggle = document.querySelector<HTMLButtonElement>(`[data-testid="view-toggle-${mode}"]`)!;
      const row = mode === 'board' ? '[data-job-id]' : '[data-testid="job-table-row"], [data-testid="job-list-row"]';
      return measure(() => toggle.click(), () => document.querySelector(row)?.getClientRects().length);
    };
    const samples = { changeView: [] as number[], menu: [] as number[], rule: [] as number[], search: [] as number[] };
    async function measure(action: () => void, ready: () => unknown) {
      const start = performance.now();
      action();
      do {
        await frame();
        if (performance.now() - start > 3000) throw Error('Unexpected result: ' + status.textContent);
      } while (!ready());
      return performance.now() - start;
    }
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (let i = -4; i < 30; i++) {
      const menuMs = await measure(() => menu.click(), () => document.activeElement?.closest('[aria-labelledby="filter-sheet-title"]'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      await frame();
      const ruleMs = await measure(() => active.click(), () => count(667));
      await measure(() => all.click(), () => count(1000));
      search.focus();
      const input = (value: string) => {
        setValue.call(search, value);
        search.dispatchEvent(new Event('input', { bubbles: true }));
      };
      const searchMs = await measure(() => input('Company 996'), () => {
        const match = document.querySelector('[data-job-id="0996"], [data-testid="job-table-row"], [data-testid="job-list-row"]');
        return count(1) && match?.getClientRects().length && match.textContent?.includes('Company 996');
      });
      await measure(() => input(''), () => count(1000));
      search.blur();
      const switchMs = await changeView(view === 'board' ? 'table' : 'board');
      await changeView(view);
      if (i >= 0) {
        samples.changeView.push(switchMs);
        samples.menu.push(menuMs);
        samples.rule.push(ruleMs);
        samples.search.push(searchMs);
      }
    }
    return samples;
  }, view);
  const p95 = (values: number[]) => values.sort((a, b) => a - b)[28];
  console.log({ view, browser: browser.version(), viewport: page.viewportSize(), cold, history,
    changeView: p95(times.changeView), menu: p95(times.menu), rule: p95(times.rule), search: p95(times.search), requests: requests.length });
  expect(requests).toHaveLength(0);
  expect(p95(times.changeView)).toBeLessThan(200);
  expect(p95(times.menu)).toBeLessThan(100);
  expect(p95(times.rule)).toBeLessThan(100);
  expect(p95(times.search)).toBeLessThan(300);
});
