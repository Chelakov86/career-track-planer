import { Page, expect } from '@playwright/test';

/**
 * Default language is DE. These are common German translation strings
 * used across tests to assert visible UI text.
 */
export const DE = {
    login: {
        title: 'Willkommen zurück',
        subtitle: 'Melde dich an, um deine Karriereplanung fortzusetzen.',
        emailLabel: 'E-Mail-Adresse',
        sendMagicLink: 'Magic Link senden',
        sending: 'Wird gesendet...',
        emailPlaceholder: 'E-Mail-Adresse eingeben',
        securedBy: 'Gesichert durch Supabase Auth',
        checkEmail: 'E-Mail prüfen!',
        resendLink: 'Magic Link erneut senden',
        resendSuccess: 'Ein neuer Magic Link wurde gesendet.',
        retryResend: 'Erneut versuchen',
        useDifferentEmail: 'Andere E-Mail-Adresse verwenden',
        errorSendingLink: 'Der Magic Link konnte nicht gesendet werden. Bitte versuche es erneut.',
        errorResendingLink: 'Der Magic Link konnte nicht erneut gesendet werden. Bitte versuche es erneut.',
        languageLabel: 'Sprache',
        themeLabel: 'Design',
    },
    nav: {
        board: 'Bewerbungen',
        timeline: 'Timeline',
        schedule: 'Tagesplan',
        stats: 'Statistik',
        subtitle: 'Jobsuche Planer',
        logout: 'Abmelden',
    },
    board: {
        title: 'Bewerbungstracker',
        subtitle: 'Visualisiere deinen Bewerbungsprozess.',
        addJob: 'Bewerbung hinzufügen',
        exportCSV: 'CSV-Export',
        moreActions: 'Mehr',
        moreActionsTitle: 'Weitere Aktionen',
        backToTop: 'Nach oben',
        showLess: 'Weniger anzeigen',
        save: 'Speichern',
        cancel: 'Abbrechen',
        close: 'Schließen',
        edit: 'Bearbeiten',
        editJob: 'Bewerbung bearbeiten',
        moveTo: 'Verschieben nach...',
        deleteTitle: 'Bewerbung löschen?',
        confirmDelete: 'Löschen',
        deleteJob: 'Bewerbung löschen',
        viewDetails: 'Details anzeigen',
        columns: ['Recherche', 'Zu bewerben', 'Beworben', 'Interview', 'Angebot', 'Abgelehnt'],
        filter: 'Filter',
        sort: 'Sortieren nach',
        viewJob: 'Bewerbung anzeigen',
        placeholders: {
            company: 'Firma',
            position: 'Position',
            location: 'Ort (z.B. Remote)',
            salary: 'Gehalt (z.B. 60k)',
            link: 'Link zur Stelle',
            notes: 'Notizen & Gedanken...',
        },
    },
    dashboard: {
        title: 'Statistik',
        subtitle: 'Verfolge deinen Bewerbungsfortschritt',
        total: 'Bewerbungen Gesamt',
        active: 'Aktive Pipeline',
        activeInterviews: 'Aktive Interviews',
        interviewRate: 'Interview-Quote',
        offerRate: 'Angebots-Quote',
        interviews: 'Interviews',
        funnel: 'Pipeline-Verteilung',
        analyticsTitle: 'Bewerbungsanalyse',
        scopeCurrent: 'Aktuell',
        scopeCohort: 'Zeitraum-Kohorte',
        scopePeriod: 'Zeitraum',
        scopeAllHistory: 'Gesamter Verlauf',
        incompleteHistoryBadge: 'Altdaten',
        viewTimeline: 'Zur Timeline',
        period: 'Zeitraum',
        grain: 'Auflösung',
        periodPresets: {
            thisWeek: 'Diese Woche',
            last4Weeks: 'Letzte 4 Wochen',
            last8Weeks: 'Letzte 8 Wochen',
            last3Months: 'Letzte 3 Monate',
            thisYear: 'Dieses Jahr',
            allTime: 'Gesamter Zeitraum',
            custom: 'Benutzerdefinierter Zeitraum',
        },
        from: 'Von',
        to: 'Bis',
        day: 'Tag',
        week: 'Woche',
        month: 'Monat',
        added: 'Hinzugefügt',
        applied: 'Beworben',
        rejected: 'Abgelehnt',
        interviewsSeries: 'Interviews',
        periodTotals: 'Summen im Zeitraum',
        rejectionDepth: 'Ablehnungen nach Interview-Runden',
        zeroRounds: '0 Runden',
        oneRound: '1 Runde',
        twoRounds: '2 Runden',
        threePlusRounds: '3+ Runden',
        recentActivity: 'Letzte Übergänge',
        jobsInPeriod: 'Bewerbungen im Zeitraum',
        noApplicationDataInPeriod: 'Keine Bewerbungsdaten in diesem Zeitraum',
    },
    timeline: {
        title: 'Bewerbungs-Zeitstrahl',
        noEvents: 'Keine Ereignisse anzuzeigen',
        eventTypes: {
            jobAdded: 'Job hinzugefügt',
            jobRejected: 'Abgelehnt',
            interviewScheduled: 'Interview geplant',
            interviewCompleted: 'Interview abgeschlossen',
            awaitingFeedback: 'Warte auf Rückmeldung',
        },
    },
    schedule: {
        title: 'Tagesablauf',
        subtitle: 'Strukturierte Blöcke für maximale Produktivität.',
        export: 'Alles exportieren (.ics)',
        addToCal: 'Kalender',
        aiCoach: 'KI-Tipp',
        coachAdvice: 'Coach Ratschlag',
        coachAdviceFailed: 'Der KI-Coach konnte keinen Ratschlag erstellen. Bitte versuche es erneut.',
        coachAdviceErrorRetry: 'Erneut versuchen',
        dismissAdvice: 'Ratschlag schließen',
        nowBadge: 'Jetzt',
        todaysInterviews: 'Heutige geplante Interviews',
        noInterviewsToday: 'Heute sind keine Interview-Runden geplant.',
        untimedInterviews: 'Ohne feste Uhrzeit',
        joinMeeting: 'Beitreten',
        viewDetails: 'Details anzeigen',
    },
    toggleTheme: 'Design wechseln',
} as const;

export const EN = {
    login: {
        title: 'Welcome Back',
        subtitle: 'Sign in to continue your career journey.',
        emailLabel: 'Email address',
        sendMagicLink: 'Send Magic Link',
        sending: 'Sending...',
        emailPlaceholder: 'Enter your email',
        securedBy: 'Secured by Supabase Auth',
        checkEmail: 'Check your email!',
        resendLink: 'Resend magic link',
        resendSuccess: 'A new magic link has been sent.',
        retryResend: 'Try again',
        useDifferentEmail: 'Use a different email',
        errorSendingLink: 'Could not send the magic link. Please try again.',
        errorResendingLink: 'Could not resend the magic link. Please try again.',
        languageLabel: 'Language',
        themeLabel: 'Theme',
    },
    toggleTheme: 'Change theme',
    nav: {
        board: 'Application Board',
        timeline: 'Timeline',
        schedule: 'Daily Schedule',
        stats: 'Analytics',
    },
    board: {
        title: 'Job Tracker',
        columns: ['Research', 'To Apply', 'Applied', 'Interview', 'Offer', 'Rejected'],
    },
    dashboard: {
        title: 'Statistics',
        funnel: 'Pipeline Distribution',
        analyticsTitle: 'Application Analytics',
        active: 'Active Pipeline',
        activeInterviews: 'Active Interviews',
        interviewRate: 'Interview Rate',
        offerRate: 'Offer Rate',
        recentActivity: 'Recent Transitions',
        viewTimeline: 'View Timeline',
        jobsInPeriod: 'Jobs in this period',
        added: 'Added',
    },
    timeline: {
        title: 'Application Timeline',
    },
    schedule: {
        title: 'Daily Routine',
        aiCoach: 'AI Coach',
        coachAdvice: "Coach's Advice",
        dismissAdvice: 'Dismiss advice',
        nowBadge: 'Now',
        todaysInterviews: "Today's Scheduled Interviews",
        noInterviewsToday: 'No scheduled interview rounds today.',
        untimedInterviews: 'Without set time',
        joinMeeting: 'Join',
        viewDetails: 'View Details',
    },
} as const;

/** Wait for the app to finish loading (spinner gone, board/page visible) */
export async function waitForAppLoad(page: Page) {
    // Wait for the loading spinner to disappear
    await page.waitForSelector('.animate-spin', { state: 'detached', timeout: 15000 }).catch(() => {
        // spinner might already be gone
    });
    // Wait for the main content to be visible
    await page.waitForTimeout(500);
}

/** Navigate and wait for load */
export async function navigateTo(page: Page, path: string) {
    await page.goto(path);
    await waitForAppLoad(page);
}

export async function openSettings(page: Page) {
    const opener = page.getByRole('banner').getByRole('button', { name: /Menü öffnen|Open menu/ });
    await expect(page.locator('#app-sidebar')).toBeAttached();
    if (await opener.isVisible()) await opener.click();
    return page.locator('#app-sidebar');
}

export async function closeSettings(page: Page) {
    const close = page.locator('#app-sidebar').getByRole('button', { name: /Menü schließen|Close menu/ });
    if (await close.isVisible()) await close.click();
}

export async function selectLanguage(page: Page, target: 'en' | 'de') {
    const sidebar = await openSettings(page);
    await sidebar.getByRole('button', { name: target.toUpperCase(), exact: true }).click();
    await closeSettings(page);
}
