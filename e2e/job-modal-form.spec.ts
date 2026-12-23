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
        const companyRow = company.locator('..');
        await expect(companyRow.getByTestId('company-logo')).toHaveCSS('width', '36px');
        await expect(page.getByLabel(board.labels.salary)).toHaveCSS('width', await companyRow.evaluate(el => getComputedStyle(el).width));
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

async function openModalWithCompanies(
    page: Page,
    language: 'de' | 'en',
    options: {
        mode?: 'create' | 'edit';
        dark?: boolean;
    } = {}
) {
    const mode = options.mode ?? 'create';
    const dark = options.dark ?? (language === 'en');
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
            document.documentElement.classList.toggle('dark', ${dark});
            const companies = [
                {
                    id: 'comp-zalando',
                    displayName: 'Zalando SE',
                    normalizedName: 'zalando se',
                    websiteDomain: 'zalando.de',
                    domainProvenance: 'user_confirmed',
                    logoMode: 'automatic',
                    reviewState: 'none',
                    revision: 2,
                    createdAt: '2026-06-01T00:00:00Z',
                    updatedAt: '2026-06-01T00:00:00Z',
                },
                {
                    id: 'comp-retained',
                    displayName: 'Very Long International Enterprise Holdings & Partners GmbH',
                    normalizedName: 'very long international enterprise holdings & partners gmbh',
                    websiteDomain: 'verylongenterprise.example.de',
                    domainProvenance: 'user_confirmed',
                    logoMode: 'automatic',
                    reviewState: 'none',
                    revision: 1,
                    createdAt: '2026-06-01T00:00:00Z',
                    updatedAt: '2026-06-01T00:00:00Z',
                },
            ];
            const usageCounts = { 'comp-zalando': 3 };
            const isEdit = '${mode}' === 'edit';
            const resolvedCompany = isEdit ? {
                company: companies[0],
                association: {
                    jobId: 'job-1',
                    companyId: 'comp-zalando',
                    normalizedCompanyNameSnapshot: 'zalando se',
                    associationSource: 'automatic',
                    needsReview: false,
                    domainHint: null,
                    revision: 1,
                    createdAt: '2026-06-01T00:00:00Z',
                    updatedAt: '2026-06-01T00:00:00Z',
                },
                isStale: false,
                discoveryEligible: true,
            } : null;
            root.render(React.createElement(JobModal, {
                initialData: isEdit
                    ? { id: 'job-1', company: 'Zalando SE', position: 'Frontend Engineer', status: 'APPLIED', link: 'https://www.linkedin.com/jobs/view/12345' }
                    : {},
                language: '${language}',
                mode: 'edit',
                companies,
                companyUsageCounts: usageCounts,
                resolvedCompany,
                onSave: (data, identity) => root.render(JSON.stringify({ data, identity })),
                onCancel: () => root.render('closed'),
            }));
        `,
    }));
    await page.goto('/');
    await expect(page.getByRole('dialog')).toBeVisible();
}

for (const language of ['de', 'en'] as const) {
    const { board, modal } = TRANSLATIONS[language];
    const ci = modal.companyIdentity;

    test(`saved employer autocomplete supports keyboard, Escape-before-modal, Tab free text, and clearing stale selection (${language})`, async ({ page }) => {
        await openModalWithCompanies(page, language, { mode: 'create' });

        const company = page.getByRole('textbox', { name: board.placeholders.company, exact: true });
        const position = page.getByRole('textbox', { name: board.placeholders.position, exact: true });

        // ArrowDown opens suggestions with 24px icons, domains, and retained employer badge.
        await company.press('ArrowDown');
        const listbox = page.getByTestId('company-suggestions-listbox');
        await expect(listbox).toBeVisible();
        await expect(page.getByTestId('company-suggestion-comp-zalando')).toContainText('Zalando SE');
        await expect(page.getByTestId('company-suggestion-comp-zalando')).toContainText('zalando.de');
        await expect(page.getByTestId('company-suggestion-comp-retained')).toContainText(ci.retainedBadge);

        // Escape dismisses suggestions FIRST without closing the modal.
        await company.press('Escape');
        await expect(listbox).toBeHidden();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expect(company).toBeFocused();

        // ArrowDown + Enter selects highlighted suggestion without submitting the form.
        await company.press('ArrowDown');
        await company.press('Enter');
        await expect(listbox).toBeHidden();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expect(company).toHaveValue('Zalando SE');

        // Editing the company name clears the stale selection and allows Tab free text.
        await company.fill('Brand New Startup');
        await company.press('Tab');
        await expect(listbox).toBeHidden();
        await expect(company).toHaveValue('Brand New Startup');

        await position.fill('Product Engineer');
        await page.getByRole('button', { name: board.save }).click();
        await expect(page.getByRole('dialog')).toBeHidden();

        const submitted = JSON.parse(await page.locator('#root').innerText());
        expect(submitted.data).toMatchObject({ company: 'Brand New Startup', position: 'Product Engineer' });
        expect(submitted.identity).toMatchObject({
            mode: 'automatic',
            selectedCompanyId: null,
            websiteDomain: null,
            websiteChanged: false,
        });
    });

    test(`collapsed company identity section validates websites, stages dirty guard, and keeps job-board listing links (${language})`, async ({ page }) => {
        await openModalWithCompanies(page, language, { mode: 'edit' });

        const toggle = page.getByTestId('company-identity-toggle');
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(toggle).toContainText('zalando.de');
        await expect(toggle).toContainText(ci.affectedShared.replace('{count}', '3'));
        const company = page.getByRole('textbox', { name: board.placeholders.company, exact: true });
        await expect(company.locator('..').getByTestId('company-logo')).toBeVisible();

        // Expand section and check invalid shared hiring host rejection while listing link stays LinkedIn.
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');

        const websiteInput = page.getByTestId('company-website-input');
        await expect(websiteInput).toHaveValue('zalando.de');

        await websiteInput.fill('https://boards.greenhouse.io/zalando/jobs/42');
        await page.getByRole('button', { name: board.save }).click();
        await expect(page.getByTestId('company-website-error')).toHaveText(ci.websiteErrors.shared_hiring_host);
        await expect(page.getByRole('dialog')).toBeVisible();

        // Staged website edit triggers the dirty-form discard guard; reverting restores clean close.
        await websiteInput.fill('https://WWW.Zalando.com/careers?src=top#main');
        await expect(page.getByTestId('company-scope-notice')).toContainText('3');
        await page.keyboard.press('Escape');
        const discardPrompt = page.getByRole('dialog', { name: modal.discardTitle });
        await expect(discardPrompt).toBeVisible();
        await discardPrompt.getByRole('button', { name: modal.keepEditing }).click();

        // Submitting sends normalized ASCII domain with jobFieldsDirty: false (identity-only save)
        // while preserving the LinkedIn listing link in JobApplication.link.
        await page.getByRole('button', { name: board.save }).click();
        await expect(page.getByRole('dialog')).toBeHidden();
        const submitted = JSON.parse(await page.locator('#root').innerText());
        expect(submitted.data.link).toBe('https://www.linkedin.com/jobs/view/12345');
        expect(submitted.identity).toMatchObject({
            jobFieldsDirty: false,
            companyIdentityDirty: true,
            mode: 'automatic',
            websiteDomain: 'zalando.com',
            websiteChanged: true,
            expectedCompanyRevision: 2,
        });
    });
}

test('touch/pointer suggestion selection and long company names stay within modal bounds in light and dark mode', async ({ page, isMobile }) => {
    await openModalWithCompanies(page, 'de', { mode: 'create', dark: false });
    const company = page.getByRole('textbox', { name: TRANSLATIONS.de.board.placeholders.company, exact: true });
    const position = page.getByRole('textbox', { name: TRANSLATIONS.de.board.placeholders.position, exact: true });

    await company.click();
    const longOption = page.getByTestId('company-suggestion-comp-retained');
    await expect(longOption).toBeVisible();

    const overflowCheck = await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(overflowCheck).toBe(true);

    if (isMobile) {
        await longOption.tap();
    } else {
        await longOption.click();
    }

    await expect(company).toHaveValue('Very Long International Enterprise Holdings & Partners GmbH');
    await expect(page.getByTestId('company-suggestions-listbox')).toBeHidden();

    // Verify dark mode toggle and expanded section fit without horizontal overflow.
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.getByTestId('company-identity-toggle').click();
    await expect(page.getByTestId('company-website-input')).toHaveValue('verylongenterprise.example.de');
    const darkOverflowCheck = await page.getByRole('dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1);
    expect(darkOverflowCheck).toBe(true);

    await position.fill('Staff Architect');
    await page.getByRole('button', { name: TRANSLATIONS.de.board.save }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    const submitted = JSON.parse(await page.locator('#root').innerText());
    expect(submitted.identity).toMatchObject({
        mode: 'select',
        selectedCompanyId: 'comp-retained',
        websiteDomain: 'verylongenterprise.example.de',
        websiteChanged: false,
    });
});
