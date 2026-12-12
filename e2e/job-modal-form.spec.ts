import { expect, test, type Page } from '@playwright/test';
import { TRANSLATIONS } from '../src/constants';

test.use({ storageState: { cookies: [], origins: [] } });

async function openModal(page: Page, language: 'de' | 'en', mode: 'create' | 'view' | 'edit') {
    await page.route('**/src/contexts/AuthContext.tsx*', route => route.fulfill({
        contentType: 'application/javascript',
        body: 'export const useAuth = () => ({ user: { id: "test-user" } });',
    }));
    await page.route('**/src/hooks/useInterviewRounds.ts*', route => route.fulfill({
        contentType: 'application/javascript',
        body: 'export const useInterviewRounds = () => ({ rounds: [] });',
    }));
    await page.route('**/src/main.tsx*', route => route.fulfill({
        contentType: 'application/javascript',
        body: `
            import React from '/node_modules/.vite/deps/react.js';
            import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';
            import { JobModal } from '/src/components/JobModal.tsx';
            const root = ReactDOM.createRoot(document.getElementById('root'));
            document.documentElement.classList.toggle('dark', '${language}' === 'en');
            const render = mode => root.render(React.createElement(JobModal, {
                initialData: '${mode}' === 'create' ? {} :
                    { id: 'existing', company: 'Example', position: 'Developer', status: '${mode === 'edit' ? 'INTERVIEW' : 'APPLIED'}' },
                language: '${language}', mode, onEdit: () => render('edit'),
                onSave: data => window.saveJob ? window.saveJob(data) : root.render(JSON.stringify(data)), onCancel: () => root.render('closed'),
            }));
            render('${mode}' === 'view' ? 'view' : 'edit');
        `,
    }));
    await page.goto('/');
    await expect(page.getByRole('dialog')).toBeVisible();
}

for (const language of ['de', 'en'] as const) {
    const { board, modal } = TRANSLATIONS[language];
    test(`create focuses Company, validates and submits trimmed values with Enter (${language})`, async ({ page }) => {
        await openModal(page, language, 'create');
        const company = page.getByRole('textbox', { name: board.placeholders.company, exact: true });
        const position = page.getByRole('textbox', { name: board.placeholders.position, exact: true });
        await expect(company).toBeFocused();
        await expect(company).toHaveAttribute('placeholder', board.placeholders.companyExample);
        await expect(position).toHaveAttribute('placeholder', board.placeholders.positionExample);
        await expect(page.getByLabel(board.labels.salary)).toHaveCSS('width', await company.evaluate(el => getComputedStyle(el).width));
        await company.fill('   ');
        await position.fill(' Engineer ');
        await expect(page.getByRole('button', { name: board.save })).toBeDisabled();
        await position.press('Enter');
        await company.fill(' Example ');
        await position.press('Enter');
        await expect(page.getByRole('dialog')).toBeHidden();
        expect(JSON.parse(await page.locator('#root').innerText())).toMatchObject({ company: 'Example', position: 'Engineer' });
    });

    test(`edit protects changes on every exit and supports discarding (${language})`, async ({ page }) => {
        await openModal(page, language, 'edit');
        await expect(page.getByRole('button', { name: modal.interviews })).toHaveAttribute('aria-expanded', 'true');
        const notes = page.getByLabel(board.labels.notes, { exact: true });
        await notes.fill('draft');
        const prompt = page.getByRole('dialog', { name: modal.discardTitle });
        for (const close of [
            () => page.keyboard.press('Escape'),
            () => page.mouse.click(4, 4),
            () => page.getByRole('button', { name: board.closeDialog }).click(),
            () => page.getByRole('button', { name: board.cancel }).click(),
        ]) {
            await close();
            await expect(prompt.getByRole('button', { name: modal.keepEditing })).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(prompt).toBeHidden();
            await expect(notes).toHaveValue('draft');
            await expect(page.getByRole('dialog').locator(':focus')).toHaveCount(1);
        }
        await page.keyboard.press('Escape');
        await prompt.getByText(modal.discard, { exact: true }).click();
        await expect(page.locator('#root')).toHaveText('closed');
    });

    test(`reverting changes restores immediate close (${language})`, async ({ page }) => {
        await openModal(page, language, 'create');
        const notes = page.getByLabel(board.labels.notes);
        await notes.fill('draft');
        await notes.press('Escape');
        await page.getByText(modal.keepEditing).click();
        await notes.clear();
        await page.mouse.click(4, 4);
        await expect(page.locator('#root')).toHaveText('closed');
    });

    test(`view shows dashes and Edit opens the form without submitting (${language})`, async ({ page }) => {
        await openModal(page, language, 'view');
        await expect(page.getByText('—', { exact: true })).toHaveCount(4);
        await page.getByRole('button', { name: board.edit, exact: true }).click();
        await expect(page.getByRole('textbox', { name: board.placeholders.company, exact: true })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('#root')).toHaveText('closed');
    });
}

test('pending save prevents duplicate submissions, changes and dismissal until the request settles', async ({ page }) => {
    await openModal(page, 'en', 'edit');
    await page.evaluate(() => {
        Object.assign(window, {
            saveJob: () => new Promise<void>(resolve => {
                document.body.appendChild(document.createElement('span')).className = 'save-call';
                window.addEventListener('finish-save', () => resolve(), { once: true });
            }),
        });
    });
    const company = page.getByRole('textbox', { name: 'Company', exact: true });
    await company.fill('Updated');
    await company.press('Enter');
    await page.keyboard.press('Enter');
    await expect(page.locator('.save-call')).toHaveCount(1);
    await expect(company).not.toBeEditable();
    await page.keyboard.press('Escape');
    await page.mouse.click(4, 4);
    await expect(page.getByRole('dialog', { name: TRANSLATIONS.en.board.editJob })).toBeVisible();
    await expect(page.locator('dialog')).toBeHidden();
    await page.evaluate(() => window.dispatchEvent(new Event('finish-save')));
    await expect(company).toBeEditable();
    await expect(company).toHaveValue('Updated');
});
