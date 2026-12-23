import { createContext, RefObject, useContext, useEffect, useId } from 'react';
import type { JobApplication, ResolvedJobCompany } from '../types';

interface CompanyArtwork {
  getJobCompany: (jobId: string) => { job: JobApplication; identity: ResolvedJobCompany } | null;
  logoUrlsByCompanyId: Record<string, string>;
  reportCompanyVisibility: (instanceId: string, jobId: string, companyId: string | null) => void;
}

export const CompanyArtworkContext = createContext<CompanyArtwork | null>(null);

export function useCompanyArtwork() {
  return useContext(CompanyArtworkContext);
}

export function useCompanyLogoVisibility(
  ref: RefObject<HTMLElement>,
  jobId: string | undefined,
  companyId: string | undefined,
) {
  const instanceId = useId();
  const reportVisibility = useCompanyArtwork()?.reportCompanyVisibility;

  useEffect(() => {
    const element = ref.current;
    if (!element || !jobId || !companyId || !reportVisibility || typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      const isVisible = entry.isIntersecting && entry.intersectionRatio > 0 && element.getClientRects().length > 0;
      reportVisibility(instanceId, jobId, isVisible ? companyId : null);
    }, { threshold: 0.01 });

    observer.observe(element);
    return () => {
      observer.disconnect();
      observer.takeRecords();
      reportVisibility(instanceId, jobId, null);
    };
  }, [ref, instanceId, jobId, companyId, reportVisibility]);
}
