import { useRef } from 'react';
import { useCompanyArtwork, useCompanyLogoVisibility } from '../contexts/CompanyArtworkContext';
import type { JobApplication } from '../types';
import { CompanyLogo, type CompanyLogoSize } from './CompanyLogo';

export function JobCompanyLogo({ job, size = 'sm' }: {
  job: Pick<JobApplication, 'id' | 'company'>;
  size?: CompanyLogoSize;
}) {
  const artwork = useCompanyArtwork();
  const company = artwork?.getJobCompany(job.id)?.identity.company;
  const tileRef = useRef<HTMLSpanElement>(null);
  useCompanyLogoVisibility(tileRef, job.id, company?.id);

  return (
    <span ref={tileRef} className="inline-flex shrink-0">
      <CompanyLogo
        key={company?.id}
        name={company?.displayName ?? job.company}
        logoUrl={company && artwork?.logoUrlsByCompanyId[company.id]}
        size={size}
      />
    </span>
  );
}
