export type Language = 'en' | 'de';


export type InterviewRoundStatus = 'scheduled' | 'completed' | 'awaiting_feedback';

export enum ApplicationStatus {
  RESEARCH = 'RESEARCH',
  TO_APPLY = 'TO_APPLY',
  APPLIED = 'APPLIED',
  INTERVIEW = 'INTERVIEW',
  OFFER = 'OFFER',
  REJECTED = 'REJECTED'
}

export interface User {
  id: string;
  name: string;
  email: string;
  avatar: string;
}

export interface InterviewRound {
  id: string;
  jobId: string;
  roundName: string;
  interviewDate: string;  // ISO YYYY-MM-DD
  startTime?: string;     // HH:MM
  endTime?: string;       // HH:MM
  status: InterviewRoundStatus;
  notes?: string;
  meetingLink?: string;
  sourceProvider?: 'google_calendar';
  sourceCalendarId?: string;
  sourceEventId?: string;
  sourceEventUrl?: string;
  createdAt: string;
  updatedAt: string;
}

export interface JobApplication {
  id: string;
  company: string;
  position: string;
  location: string;
  status: ApplicationStatus;
  dateAdded: string;
  lastUpdated: string;
  updatedAt?: string | null;
  notes: string;
  salary?: string;
  link?: string;
  interviewRounds?: InterviewRound[];
}

export type CompanyDomainProvenance =
  | 'user_confirmed'
  | 'candidate_confirmed'
  | 'provider_exact'
  | 'agent_hint'
  | 'job_link_hint';

export type CompanyLogoMode = 'automatic' | 'uploaded' | 'generated';

export type CompanyLogoProvider = 'logo_dev' | 'hunter';

export type CompanyLogoPreferenceStatus = 'loading' | 'enabled' | 'disabled' | 'unreadable';

export type CompanyLogoResolveOutcome = 'ready' | 'pending' | 'disabled' | 'deferred' | 'missing' | 'ambiguous';

export interface CompanyLogoCandidate {
  name: string;
  domain: string;
}

export interface CompanyLogoResolutionState {
  outcome: 'ambiguous' | 'missing';
  candidates: CompanyLogoCandidate[];
}

export type CompanyLogoSearchOutcome =
  | 'candidates'
  | 'missing'
  | 'disabled'
  | 'deferred'
  | 'rate_limited'
  | 'invalid_query'
  | 'error';

export interface CompanyLogoSearchResult {
  outcome: CompanyLogoSearchOutcome;
  candidates: CompanyLogoCandidate[];
  query?: string;
  retryAt?: string | null;
  reason?: string;
}

export type CompanyReviewState = 'none' | 'ambiguous' | 'conflict';

export type JobCompanyAssociationSource = 'automatic' | 'explicit' | 'separated';

export type AssociateJobCompanyMode = 'automatic' | 'select' | 'separate';

export type UnusedCompany = Pick<Company, 'id' | 'displayName' | 'revision'>;
export type ForgetCompanyResult = 'forgotten' | 'changed' | 'error';

export interface Company {
  id: string;
  displayName: string;
  normalizedName: string;
  websiteDomain?: string | null;
  domainProvenance?: CompanyDomainProvenance | null;
  logoMode: CompanyLogoMode;
  logoProvider?: CompanyLogoProvider | null;
  logoObjectPath?: string | null;
  logoVerifiedAt?: string | null;
  reviewState: CompanyReviewState;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedCompanyLogoPatch {
  revision: number;
  logoObjectPath: string | null;
  logoProvider: CompanyLogoProvider | null;
  logoVerifiedAt: string | null;
  websiteDomain?: string | null;
  domainProvenance?: CompanyDomainProvenance | null;
  reviewState?: CompanyReviewState;
}

export interface JobCompanyAssociation {
  jobId: string;
  companyId: string;
  normalizedCompanyNameSnapshot: string;
  associationSource: JobCompanyAssociationSource;
  needsReview: boolean;
  domainHint?: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedJobCompany {
  company: Company | null;
  association: JobCompanyAssociation | null;
  isStale: boolean;
  discoveryEligible: boolean;
}

export interface AssociateJobCompanyParams {
  jobId: string;
  expectedCompanyName: string;
  expectedOwnerId?: string;
  mode?: AssociateJobCompanyMode;
  selectedCompanyId?: string | null;
  domainHint?: string | null;
  expectedAssociationRevision?: number | null;
  expectedCompanyRevision?: number | null;
}

export interface AssociateJobCompanyResult {
  jobId: string;
  company: Company;
  association: JobCompanyAssociation;
  createdCompany: boolean;
}

export interface UpdateCompanyWebsiteParams {
  companyId: string;
  websiteDomain: string | null;
  expectedRevision: number;
  domainProvenance?: 'user_confirmed' | 'candidate_confirmed';
  jobId?: string | null;
  expectedAssociationRevision?: number | null;
  expectedOwnerId?: string;
}

export interface SaveCompanyLogoModeParams {
  companyId: string;
  mode: 'generated' | 'automatic';
  expectedRevision: number;
  jobId: string;
  expectedAssociationRevision: number;
  expectedOwnerId?: string;
}

export interface UploadCompanyLogoParams {
  companyId: string;
  file: Blob;
  expectedRevision: number;
  jobId: string;
  expectedAssociationRevision: number;
  expectedOwnerId?: string;
}

export type CompanyLogoUploadErrorCode =
  | 'image_too_large'
  | 'dimensions_exceeded'
  | 'unsupported_format'
  | 'animated_image_not_allowed'
  | 'empty_image'
  | 'invalid_image'
  | 'company_revision_conflict'
  | 'association_revision_conflict'
  | 'company_review_required'
  | 'company_not_found'
  | 'rate_limited'
  | 'storage_upload_failed'
  | 'internal_error'
  | 'upload_failed';

export interface JobCompanyIdentitySubmission {
  jobFieldsDirty: boolean;
  companyIdentityDirty: boolean;
  mode: AssociateJobCompanyMode;
  selectedCompanyId?: string | null;
  websiteDomain?: string | null;
  websiteProvenance?: 'user_confirmed' | 'candidate_confirmed';
  websiteChanged: boolean;
  logoModeChange?: {
    companyId: string;
    revision: number;
    associationRevision: number | null;
    mode: SaveCompanyLogoModeParams['mode'];
  };
  logoUpload?: {
    file: Blob;
    companyId: string | null;
    revision: number | null;
    associationRevision: number | null;
  };
  matchingDomainHint?: string | null;
  expectedWebsiteTargetCompanyId?: string | null;
  expectedCompanyRevision?: number | null;
  expectedCompanyWasConflict?: boolean;
  expectedAssociationRevision?: number | null;
}

export interface ApplicationEvent {
  id: string;
  jobId: string;
  fromStatus: ApplicationStatus | null;
  toStatus: ApplicationStatus;
  occurredOn: string; // ISO YYYY-MM-DD
  createdAt: string;
  backfilled: boolean;
}

export type IntegrationScope =
  | 'jobs:read'
  | 'jobs:create'
  | 'jobs:update-status'
  | 'jobs:update-notes'
  | 'interviews:read';

export interface IntegrationToken {
  id: string;
  name: string;
  scopes: IntegrationScope[];
  expiresAt?: string | null;
  createdAt: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
}

export type IntegrationAuditAction =
  | 'job.created'
  | 'job.deduplicated'
  | 'job.status_updated'
  | 'job.notes_updated'
  | 'job.updated';

export interface IntegrationAuditEntry {
  id: string;
  tokenName: string;
  action: IntegrationAuditAction;
  jobId?: string | null;
  details: {
    company?: string;
    position?: string;
    fromStatus?: string;
    toStatus?: string;
    status?: string;
  };
  createdAt: string;
}

export type Grain = 'day' | 'week' | 'month';

export type PeriodPreset =
  | 'this_week'
  | 'last_4_weeks'
  | 'last_8_weeks'
  | 'last_3_months'
  | 'this_year'
  | 'all_time'
  | 'custom';

export type TimelineEventType = 'job_added' | 'job_applied' | 'job_rejected' | 'job_offer' | 'status_changed' | 'interview_scheduled' | 'interview_completed' | 'interview_feedback';

export interface ScheduleBlock {
  id: string;
  startTime: string; // HH:MM
  endTime: string;   // HH:MM
  title: string;
  description: string;
  category: 'Research' | 'Deep Work' | 'Break' | 'Learning' | 'Network' | 'Admin';
  isFixed: boolean;
}

export interface DailyStat {
  date: string;
  applicationsSent: number;
  studyHours: number;
}
