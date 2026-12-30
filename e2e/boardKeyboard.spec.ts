import { expect, test, type Page } from '@playwright/test';
import { TRANSLATIONS } from '../src/constants';
import { setupMockSupabase } from './mockSupabase';

async function setup(page: Page) {
  const backend = await setupMockSupabase(page);
  if (!process.env.TEST_TAILWIND_PATH) await page.route('https://cdn.tailwindcss.com/**', route => route.continue());
  return backend;
}

for (const language of ['de', 'en'] as const) {
  test('keyboard shortcuts, nested Escape and focus return ' + language, async ({ page, isMobile }) => {
    await setup(page);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(lang => {
      localStorage.setItem('career_track_language', lang);
      localStorage.setItem('career_track_theme', lang === 'de' ? 'light' : 'dark');
      sessionStorage.setItem('careertrack.boardState', JSON.stringify({ selection: { searchQuery: 'private' } }));
    }, language);
    await page.goto('/');
    const board = TRANSLATIONS[language].board;
    const f = board.filters;
    const search = page.getByRole('combobox', { name: f.search });
    const trigger = page.locator('button[title="' + f.status + '"]:visible');
    const dialog = page.getByRole('dialog');
    await expect(search).toHaveValue('');
    await expect.poll(() => page.evaluate(() => sessionStorage.getItem('careertrack.boardState'))).toBeNull();
    await page.keyboard.press('/');
    await expect(search).toBeFocused();
    await page.keyboard.type('f/');
    await expect(search).toHaveValue('f/');
    await expect(dialog).toHaveCount(0);
    await search.fill('');
    await search.press('Tab');
    await page.keyboard.press('f');
    const close = dialog.getByRole('button', { name: board.close, exact: true });
    await expect(close).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(dialog.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    if (isMobile) {
      for (const control of [trigger, close, dialog.getByRole('searchbox')]) {
        const box = await control.boundingBox();
        expect(box?.width).toBeGreaterThanOrEqual(44);
        expect(box?.height).toBeGreaterThanOrEqual(44);
      }
      const strip = page.getByLabel(f.quick, { exact: true });
      expect(await strip.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await dialog.getByRole('button', { name: f.search, exact: true }).press('Enter');
    const embedded = dialog.getByRole('combobox');
    await embedded.fill('Acme');
    await embedded.press('ArrowDown');
    await expect(dialog.getByRole('option', { selected: true })).toContainText(f.freeText);
    await embedded.press('Escape');
    await expect(dialog.getByRole('listbox')).toHaveCount(0);
    await expect(embedded).toBeFocused();
    await embedded.press('Escape');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Shift+F');
    await dialog.getByRole('checkbox', { name: f.keyboardShortcuts }).uncheck();
    await page.keyboard.press('Escape');
    await page.reload();
    await trigger.focus();
    await page.keyboard.press('/');
    await page.keyboard.press('f');
    await expect(trigger).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await trigger.press('Enter');
    await expect(dialog.getByRole('checkbox', { name: f.keyboardShortcuts })).not.toBeChecked();
  });
}

test('blocked session storage still allows keyboard moves and live filtering', async ({ page, isMobile }) => {
  const backend = await setup(page);
  await page.addInitScript(() => Object.defineProperty(window, 'sessionStorage', {
    get() { throw new DOMException('Denied', 'SecurityError'); },
  }));
  await page.goto('/');
  const results = page.locator('[role=status][aria-live=polite]').filter({ hasText: 'Zeige' });
  await expect(results).toContainText('1 von 1');
  const header = page.locator('[data-column-id=RESEARCH] .column-accordion-button');
  if (isMobile && await header.getAttribute('aria-expanded') === 'false') await header.press('Enter');
  const move = page.getByRole('button', { name: TRANSLATIONS.de.board.moveTo });
  await move.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('dialog').locator(':focus')).toHaveText(TRANSLATIONS.de.board.status.TO_APPLY);
  await page.keyboard.press('Enter');
  await expect.poll(() => backend.jobs[0].status).toBe('TO_APPLY');
  await page.keyboard.press('/');
  await page.keyboard.type('missing');
  await expect(results).toContainText('0 von 1');
});

test('board shortcuts leave text editors, browser chords and the drawer alone', async ({ page, isMobile }) => {
  await setup(page);
  await page.goto('/');
  const search = page.getByRole('combobox', { name: 'Suche' });
  await expect(search).toBeVisible();
  await page.evaluate(() => {
    const editor = document.createElement('div');
    editor.contentEditable = 'true';
    document.body.append(editor);
    editor.focus();
  });
  await page.keyboard.type('f/');
  await expect(page.locator('[contenteditable=true]')).toHaveText('f/');
  const trigger = page.locator('[aria-keyshortcuts="F"]');
  await trigger.focus();
  await page.keyboard.press('Control+f');
  await expect(trigger).toBeFocused();
  if (isMobile) {
    await page.locator('header [aria-controls="app-sidebar"]').click();
    await page.keyboard.press('f');
    await page.keyboard.press('/');
    await expect(page.locator('#app-sidebar :focus')).toHaveCount(1);
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('removing a text value keeps focus in the filter editor', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  const f = TRANSLATIONS.de.board.filters;
  await page.getByRole('button', { name: f.location, exact: true }).press('Enter');
  const dialog = page.getByRole('dialog');
  const value = dialog.getByRole('textbox', { name: f.location + ' 1' });
  await value.fill('Bonn');
  await dialog.getByRole('button', { name: f.removeFilter + ': Bonn' }).press('Enter');
  await expect(value).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.locator(':focus')).toHaveCount(1);
});

test('desktop sorting returns focus after confirming a choice', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop sort menu');
  await setup(page);
  await page.goto('/');
  const sort = page.getByTitle(TRANSLATIONS.de.board.filters.sortBy);
  await sort.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(sort).toBeFocused();
  await sort.press('Enter');
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveAttribute('aria-pressed', 'true');
  await sort.focus();
  await sort.press('Shift+Tab');
  await expect(sort).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('/');
  await expect(page.getByRole('combobox', { name: 'Suche' })).toBeFocused();
});
