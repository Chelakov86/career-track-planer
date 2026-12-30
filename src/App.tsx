import React, { useState, useEffect, useMemo } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { ScheduleView } from './components/ScheduleView';
import { JobBoard } from './components/JobBoard';
import { Dashboard } from './components/Dashboard';
import { TimelineView } from './components/TimelineView';
import { IntegrationView } from './components/IntegrationView';
import { LoginPage } from './components/LoginPage';
import { Layout } from './components/Layout';
import { CompanyArtworkContext } from './contexts/CompanyArtworkContext';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { FocusTimerProvider } from './contexts/FocusTimerContext';
import { useJobs } from './hooks/useJobs';
import { useCompanies } from './hooks/useCompanies';
import { useCompanyLogos } from './hooks/useCompanyLogos';
import { useApplicationEvents } from './hooks/useApplicationEvents';
import { getSchedule } from './constants';
import { getFocusEligibleBlockIds } from './lib/focusTimer';
import { Language } from './types';

// Routes that consume the Event Log.
const EVENT_LOG_ROUTES = new Set(['/stats', '/timeline']);
const LANGUAGE_STORAGE_KEY = 'career_track_language';

const readStoredLanguage = (): Language => {
  try {
    const saved = localStorage.getItem(LANGUAGE_STORAGE_KEY);
    return saved === 'en' || saved === 'de' ? saved : 'de';
  } catch {
    return 'de';
  }
};

const normalizePathname = (pathname: string) =>
  pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;

const AppContent: React.FC = () => {
  const { user, isLoading } = useAuth();
  const location = useLocation();
  const [language, setLanguage] = useState<Language>(readStoredLanguage);
  const needsApplicationEvents = EVENT_LOG_ROUTES.has(normalizePathname(location.pathname));

  const {
    jobs,
    persistedJobsSnapshot,
    jobsSnapshotFailed,
    jobsRevision,
    loadFailed,
    addJob,
    editJob,
    updateStatus,
    deleteJob,
    refetchJobs,
    loading,
  } = useJobs(user);
  const {
    companies,
    companiesById,
    associationsByJobId,
    companyLogoStatesByCompanyId,
    companyUsageCounts,
    logoPreferenceStatus,
    logoPreferenceRevision,
    loadUnusedCompanies,
    unusedCompaniesVersion,
    forgetCompany,
    setCompanyLogoPreference,
    saveCompanyLogoMode,
    uploadCompanyLogo,
    loadFailed: companiesLoadFailed,
    hasCompleteSnapshot: companiesHasCompleteSnapshot,
    resolveCompanyForJob,
    associateJobCompany,
    updateCompanyWebsite,
    applyResolvedCompanyLogo,
    applyCompanyLogoResolutionState,
    removeAssociationForJob,
    refetchCompanies,
  } = useCompanies(user, { jobs, persistedJobsSnapshot, jobsSnapshotFailed });
  const {
    logoUrlsByCompanyId,
    reportCompanyVisibility,
    refreshCompanyLogo,
    searchCompanyLogos,
  } = useCompanyLogos(user, {
    companiesById,
    associationsByJobId,
    jobs,
    hasCompleteSnapshot: companiesHasCompleteSnapshot,
    loadFailed: companiesLoadFailed,
    logoPreferenceStatus,
    logoPreferenceRevision,
    applyResolvedCompanyLogo,
    applyCompanyLogoResolutionState,
    refetchCompanies,
  });
  const {
    events: applicationEvents,
    loading: applicationEventsLoading,
    error: applicationEventsError,
  } = useApplicationEvents(user, jobsRevision, { enabled: needsApplicationEvents });

  const companyArtwork = useMemo(() => {
    const jobsById = new Map(jobs.map(job => [job.id, job]));
    return {
      getJobCompany(jobId: string) {
        const job = jobsById.get(jobId);
        return job ? { job, identity: resolveCompanyForJob(job) } : null;
      },
      logoUrlsByCompanyId,
      reportCompanyVisibility,
    };
  }, [jobs, resolveCompanyForJob, logoUrlsByCompanyId, reportCompanyVisibility]);

  const currentSchedule = getSchedule(language);
  const focusBlockKey = currentSchedule
    .filter(block => block.category !== 'Break')
    .map(block => block.id)
    .join(',');
  const validFocusBlockIds = useMemo(
    () => getFocusEligibleBlockIds(currentSchedule),
    // Keep the eligible ID set stable across EN/DE switches when IDs are unchanged.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [focusBlockKey]
  );

  useEffect(() => {
    document.documentElement.lang = language === 'de' ? 'de' : 'en';
    document.title = language === 'de' ? 'CareerTrack Planer' : 'CareerTrack Planner';
    try {
      localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
    } catch {
      // Keep the app usable when browser storage is unavailable.
    }
  }, [language]);

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-slate-900">
        <div className="w-10 h-10 border-4 border-primary/30 dark:border-primary/20 border-t-primary rounded-full animate-spin"></div>
      </div>
    );
  }

  if (!user) {
    return <LoginPage language={language} setLanguage={setLanguage} />;
  }

  return (
    <FocusTimerProvider key={user.id} userId={user.id} validFocusBlockIds={validFocusBlockIds}>
      <Routes>
        <Route
          element={
            <CompanyArtworkContext.Provider value={companyArtwork}>
              <Layout
                language={language}
                setLanguage={setLanguage}
                companyLogoSettings={{
                  status: logoPreferenceStatus,
                  onChange: setCompanyLogoPreference,
                  onRetry: refetchCompanies,
                  loadUnusedCompanies,
                  unusedCompaniesVersion,
                  onForgetCompany: forgetCompany,
                }}
              />
            </CompanyArtworkContext.Provider>
          }
        >
          <Route
            path="/"
            element={
              <JobBoard
                key={user.id}
                jobsRevision={jobsRevision}
                jobs={jobs}
                userId={user.id}
                onAddJob={addJob}
                onEditJob={editJob}
                onUpdateStatus={updateStatus}
                onDeleteJob={deleteJob}
                onRefetchJobs={refetchJobs}
                resolveCompanyForJob={resolveCompanyForJob}
                companies={companies}
                companyUsageCounts={companyUsageCounts}
                logoUrlsByCompanyId={logoUrlsByCompanyId}
                companyLogoStatesByCompanyId={companyLogoStatesByCompanyId}
                logoPreferenceStatus={logoPreferenceStatus}
                onRefreshCompanyLogo={refreshCompanyLogo}
                onSearchCompanyLogos={searchCompanyLogos}
                onAssociateJobCompany={associateJobCompany}
                onUpdateCompanyWebsite={updateCompanyWebsite}
                onSaveCompanyLogoMode={saveCompanyLogoMode}
                onUploadCompanyLogo={uploadCompanyLogo}
                onRefetchCompanies={refetchCompanies}
                onJobDeleted={removeAssociationForJob}
                language={language}
                loading={loading}
                loadFailed={jobsSnapshotFailed}
                roundsFailed={loadFailed && !jobsSnapshotFailed}
              />
            }
          />
          <Route
            path="/timeline"
            element={
              <TimelineView
                events={applicationEvents}
                loading={loading || applicationEventsLoading}
                failed={loadFailed || Boolean(applicationEventsError)}
                jobs={jobs}
                language={language}
              />
            }
          />
          <Route
            path="/schedule"
            element={
              <ScheduleView
                schedule={currentSchedule}
                language={language}
                jobs={jobs}
                jobsLoading={loading}
                jobsError={loadFailed}
                onRetryJobs={() => refetchJobs('retry')}
                userId={user.id}
              />
            }
          />
          <Route
            path="/stats"
            element={
              <Dashboard
                jobs={jobs}
                jobsLoading={loading}
                jobsError={loadFailed}
                events={applicationEvents}
                eventsLoading={loading || applicationEventsLoading}
                eventsError={loadFailed || Boolean(applicationEventsError)}
                language={language}
              />
            }
          />
          <Route
            path="/integration"
            element={<IntegrationView language={language} userId={user.id} />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </FocusTimerProvider>
  );
};

const App: React.FC = () => {
  return (
    <AuthProvider>
      <ThemeProvider>
        <AppContent />
      </ThemeProvider>
    </AuthProvider>
  );
};

export default App;
