import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  canAutomaticallyResolveCompanyLogo,
  COMPANY_LOGO_CLAIM_TTL_SECONDS,
  isCompanyLogoReadableFromStorage,
  isPersistedUuid,
} from '../lib/companyLogoResolution';
import { normalizeCompanyName } from '../lib/companyMonogram';
import type {
  Company,
  CompanyDomainProvenance,
  CompanyLogoCandidate,
  CompanyLogoPreferenceStatus,
  CompanyLogoProvider,
  CompanyLogoResolutionState,
  CompanyLogoResolveOutcome,
  CompanyLogoSearchResult,
  JobApplication,
  JobCompanyAssociation,
  ResolvedCompanyLogoPatch,
  User,
} from '../types';

const COMPANY_LOGOS_BUCKET = 'company-logos';
const MAX_CONCURRENT_RESOLUTIONS = 2;
const CROSS_TAB_CHANNEL_NAME = 'career_track_company_logos_v1';
const LOCAL_CLAIM_TTL_MS = COMPANY_LOGO_CLAIM_TTL_SECONDS * 1_000;
const NETWORK_ERROR_BACKOFF_MS = 60_000;
const PENDING_RECHECK_DELAY_MS = 2_500;

interface ResolveApiResponse {
  outcome?: CompanyLogoResolveOutcome;
  revision?: number;
  retryAt?: string | null;
  logoObjectPath?: string | null;
  logoProvider?: CompanyLogoProvider | null;
  logoVerifiedAt?: string | null;
  websiteDomain?: string | null;
  domainProvenance?: CompanyDomainProvenance | null;
  candidates?: CompanyLogoCandidate[];
}

function sanitizeCandidatesFromApi(raw: unknown): CompanyLogoCandidate[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: CompanyLogoCandidate[] = [];
  for (const item of raw) {
    if (result.length >= 5) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const domain = typeof rec.domain === 'string' ? rec.domain.trim().toLowerCase() : '';
    if (!name || !domain || seen.has(domain)) continue;
    seen.add(domain);
    result.push({ name, domain });
  }
  return result;
}

type CrossTabLogoMessage =
  | {
      type: 'claim_started';
      userId: string;
      companyId: string;
      revision: number;
      preferenceRevision: number | null;
      expiresAt: number;
    }
  | {
      type: 'resolved';
      userId: string;
      companyId: string;
      preferenceRevision: number | null;
      patch: ResolvedCompanyLogoPatch;
    }
  | {
      type: 'settled';
      userId: string;
      companyId: string;
      revision: number;
      preferenceRevision: number | null;
      outcome: 'missing' | 'deferred' | 'disabled' | 'pending' | 'ambiguous';
      retryAtMs: number | null;
      candidates?: CompanyLogoCandidate[];
    };

export interface UseCompanyLogosOptions {
  companiesById: Record<string, Company>;
  associationsByJobId: Record<string, JobCompanyAssociation>;
  jobs: JobApplication[];
  hasCompleteSnapshot: boolean;
  loadFailed: boolean;
  logoPreferenceStatus: CompanyLogoPreferenceStatus;
  logoPreferenceRevision: number | null;
  applyResolvedCompanyLogo: (
    companyId: string,
    patch: ResolvedCompanyLogoPatch,
    expectedOwnerId?: string
  ) => void;
  applyCompanyLogoResolutionState: (
    companyId: string,
    state: CompanyLogoResolutionState,
    revision?: number,
    expectedOwnerId?: string
  ) => void;
  refetchCompanies: () => Promise<void>;
}

function parseRetryAtMs(retryAt: string | null | undefined, fallbackDelayMs?: number): number | null {
  if (retryAt) {
    const parsed = Date.parse(retryAt);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallbackDelayMs !== undefined ? Date.now() + fallbackDelayMs : null;
}

export const useCompanyLogos = (user: User | null, options: UseCompanyLogosOptions) => {
  const userId = user?.id ?? null;
  const {
    companiesById,
    associationsByJobId,
    jobs,
    hasCompleteSnapshot,
    loadFailed,
    logoPreferenceStatus,
    logoPreferenceRevision,
    applyResolvedCompanyLogo,
    applyCompanyLogoResolutionState,
    refetchCompanies,
  } = options;

  const [logoUrlsByCompanyId, setLogoUrlsByCompanyId] = useState<Record<string, string>>({});
  const [visibilityVersion, setVisibilityVersion] = useState(0);
  const [isForeground, setIsForeground] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible'
  );

  const sessionEpochRef = useRef(0);
  const lastUserIdRef = useRef<string | null>(null);
  const activeUserIdRef = useRef<string | null>(userId);
  activeUserIdRef.current = userId;

  // Multiple visible instances can refer to the same persisted job.
  const visibleInstancesRef = useRef(new Map<string, { jobId: string; companyId: string }>());

  // Authenticated Storage object URL cache (revoked on replacement / sign-out / unmount)
  const objectUrlByPathRef = useRef<Map<string, string>>(new Map());
  const pendingRevokeUrlsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const companyPathByIdRef = useRef<Map<string, string>>(new Map());
  const downloadingPathsRef = useRef<Set<string>>(new Set());
  const failedPathsRef = useRef<Set<string>>(new Set());

  // Automatic resolution coordination
  const inFlightCompaniesRef = useRef<Map<string, AbortController>>(new Map());
  const siblingClaimsRef = useRef<Map<string, number>>(new Map()); // `${companyId}:${revision}` -> expiresAtMs
  const cooldownsRef = useRef<Map<string, { untilMs: number | null; key: string }>>(new Map());
  const accountBackoffUntilRef = useRef<number>(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const channelRef = useRef<BroadcastChannel | null>(null);

  const latestStateRef = useRef({
    companiesById,
    associationsByJobId,
    jobs,
    hasCompleteSnapshot,
    loadFailed,
    logoPreferenceStatus,
    logoPreferenceRevision,
    isForeground,
  });
  latestStateRef.current = {
    companiesById,
    associationsByJobId,
    jobs,
    hasCompleteSnapshot,
    loadFailed,
    logoPreferenceStatus,
    logoPreferenceRevision,
    isForeground,
  };

  const isCurrentLookup = useCallback((ownerId: string, revision: number | null) => {
    const state = latestStateRef.current;
    return activeUserIdRef.current === ownerId && state.logoPreferenceStatus === 'enabled' &&
      state.logoPreferenceRevision === revision;
  }, []);

  useEffect(() => {
    for (const controller of inFlightCompaniesRef.current.values()) controller.abort();
    siblingClaimsRef.current.clear();
  }, [logoPreferenceStatus, logoPreferenceRevision]);

  const revokeUnusedObjectUrls = useCallback(() => {
    const referencedPaths = new Set<string>(companyPathByIdRef.current.values());
    for (const [path, objectUrl] of objectUrlByPathRef.current.entries()) {
      if (!referencedPaths.has(path)) {
        objectUrlByPathRef.current.delete(path);
        // Defer revocation briefly so CompanyLogo can finish decoding the
        // replacement image before releasing the previous preview; sign-out
        // revokes every URL immediately.
        const timer = setTimeout(() => {
          pendingRevokeUrlsRef.current.delete(objectUrl);
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            // Ignore revoke errors in restricted environments.
          }
        }, 5_000);
        pendingRevokeUrlsRef.current.set(objectUrl, timer);
      }
    }
  }, []);

  const clearAllSessionState = useCallback(() => {
    sessionEpochRef.current += 1;

    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    for (const controller of inFlightCompaniesRef.current.values()) {
      controller.abort();
    }
    inFlightCompaniesRef.current.clear();

    for (const [objectUrl, timer] of pendingRevokeUrlsRef.current.entries()) {
      clearTimeout(timer);
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors in restricted environments.
      }
    }
    pendingRevokeUrlsRef.current.clear();

    for (const objectUrl of objectUrlByPathRef.current.values()) {
      try {
        URL.revokeObjectURL(objectUrl);
      } catch {
        // Ignore revoke errors in restricted environments.
      }
    }
    objectUrlByPathRef.current.clear();
    companyPathByIdRef.current.clear();
    downloadingPathsRef.current.clear();
    failedPathsRef.current.clear();
    siblingClaimsRef.current.clear();
    cooldownsRef.current.clear();
    accountBackoffUntilRef.current = 0;

    setLogoUrlsByCompanyId({});
  }, []);

  // Track foreground visibility so hidden/background tabs never initiate outbound work.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibilityChange = () => {
      setIsForeground(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  // Reset and revoke all local object URLs on sign-out, account change, or unmount.
  useEffect(() => {
    const previousUserId = lastUserIdRef.current;
    if (previousUserId !== userId) {
      lastUserIdRef.current = userId;
      clearAllSessionState();
      // Only clear visible instances on sign-out or switching between two
      // authenticated accounts; transitioning null -> userId happens in the
      // same commit where the first visible views mount.
      if (previousUserId !== null || userId === null) {
        visibleInstancesRef.current.clear();
      }
    }
  }, [userId, clearAllSessionState]);

  useEffect(() => {
    return () => {
      clearAllSessionState();
    };
  }, [clearAllSessionState]);

  // Carry only finite retry deadlines through a reload in this tab. The queue
  // still checks both company and preference revisions before using a deadline.
  useEffect(() => {
    if (!userId) return;
    const storageKey = 'company-logo-retries:' + userId;
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
      sessionStorage.removeItem(storageKey);
      if (Array.isArray(saved)) {
        for (const entry of saved) {
          if (!Array.isArray(entry)) continue;
          const [id, key, untilMs] = entry;
          if (isPersistedUuid(id) && typeof key === 'string' && Number.isFinite(untilMs) && untilMs > Date.now()) {
            cooldownsRef.current.set(id, { key, untilMs });
          }
        }
      }
    } catch {
      // The server enforces cooldowns even when session storage is unavailable.
    }
    const saveDeadlines = () => {
      if (activeUserIdRef.current !== userId) return;
      const now = Date.now();
      const deadlines = Array.from(cooldownsRef.current)
        .filter(([, cooldown]) => cooldown.untilMs !== null && cooldown.untilMs > now)
        .map(([id, { key, untilMs }]) => [id, key, untilMs]);
      try {
        sessionStorage.setItem(storageKey, JSON.stringify(deadlines));
      } catch {
        // Storage is optional.
      }
    };
    window.addEventListener('pagehide', saveDeadlines);
    return () => window.removeEventListener('pagehide', saveDeadlines);
  }, [userId]);

  // Set up cross-tab BroadcastChannel for coalescing resolutions and sharing outcomes.
  useEffect(() => {
    if (!userId || typeof BroadcastChannel === 'undefined') {
      return;
    }

    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(CROSS_TAB_CHANNEL_NAME);
      channelRef.current = channel;
    } catch {
      return;
    }

    channel.onmessage = (event: MessageEvent<CrossTabLogoMessage>) => {
      const msg = event.data;
      if (!msg || !isCurrentLookup(msg.userId, msg.preferenceRevision)) return;

      if (msg.type === 'claim_started') {
        const claimKey = `${msg.companyId}:${msg.revision}`;
        siblingClaimsRef.current.set(claimKey, msg.expiresAt);
      } else if (msg.type === 'resolved') {
        siblingClaimsRef.current.delete(`${msg.companyId}:${msg.patch.revision - 1}`);
        cooldownsRef.current.delete(msg.companyId);
        applyResolvedCompanyLogo(msg.companyId, msg.patch, msg.userId);
      } else if (msg.type === 'settled') {
        const cooldownKey = `${msg.revision}:${msg.preferenceRevision ?? 'none'}`;
        siblingClaimsRef.current.delete(`${msg.companyId}:${msg.revision}`);
        cooldownsRef.current.set(msg.companyId, {
          untilMs: msg.retryAtMs,
          key: cooldownKey,
        });
        if (msg.outcome === 'ambiguous') {
          applyCompanyLogoResolutionState(
            msg.companyId,
            { outcome: 'ambiguous', candidates: sanitizeCandidatesFromApi(msg.candidates) },
            msg.revision,
            msg.userId
          );
        } else if (msg.outcome === 'missing') {
          applyCompanyLogoResolutionState(
            msg.companyId,
            { outcome: 'missing', candidates: [] },
            msg.revision,
            msg.userId
          );
        }
      }
    };

    return () => {
      try {
        channel?.close();
      } catch {
        // Ignore close errors.
      }
      if (channelRef.current === channel) {
        channelRef.current = null;
      }
    };
  }, [userId, applyResolvedCompanyLogo, applyCompanyLogoResolutionState, isCurrentLookup]);

  const broadcastMessage = useCallback((message: CrossTabLogoMessage) => {
    try {
      channelRef.current?.postMessage(message);
    } catch {
      // BroadcastChannel is best-effort; server claims remain authoritative.
    }
  }, []);

  const reportCompanyVisibility = useCallback(
    (instanceId: string, jobId: string, companyId: string | null) => {
      const map = visibleInstancesRef.current;
      const prev = map.get(instanceId);
      if (companyId) {
        if (prev?.jobId === jobId && prev.companyId === companyId) return;
        map.set(instanceId, { jobId, companyId });
        setVisibilityVersion((v) => v + 1);
      } else {
        if (prev === undefined) return;
        map.delete(instanceId);
        setVisibilityVersion((v) => v + 1);
      }
    },
    []
  );

  // Build map of visible persisted jobs per Company so stale/unpersisted links are skipped.
  const getVisibleCompaniesSnapshot = useCallback((manual?: { jobId: string; companyId: string }) => {
    const state = latestStateRef.current;
    const jobsById = new Map<string, JobApplication>();
    for (const job of state.jobs) {
      jobsById.set(job.id, job);
    }

    const visibleCompanyIds = new Set<string>();
    const validLinkByCompanyId = new Map<string, { association: JobCompanyAssociation; isStale: boolean }>();

    const instances = manual ? [manual] : visibleInstancesRef.current.values();
    for (const { jobId, companyId: reportedCompanyId } of instances) {
      if (!isPersistedUuid(jobId)) continue;
      const job = jobsById.get(jobId);
      if (!job) continue;

      const association = state.associationsByJobId[job.id];
      if (!association || association.companyId !== reportedCompanyId) continue;

      const isStale = association.normalizedCompanyNameSnapshot !== normalizeCompanyName(job.company);
      if (isStale) continue;

      visibleCompanyIds.add(reportedCompanyId);
      const existing = validLinkByCompanyId.get(reportedCompanyId);
      if (!existing || (existing.association.needsReview && !association.needsReview)) {
        validLinkByCompanyId.set(reportedCompanyId, { association, isStale: false });
      }
    }

    return { visibleCompanyIds, validLinkByCompanyId };
  }, []);

  // 1. Download authenticated private Storage images on demand for visible Companies.
  useEffect(() => {
    if (!userId) return;

    const epoch = sessionEpochRef.current;
    const ownerId = userId;
    const { visibleCompanyIds } = getVisibleCompaniesSnapshot();

    // Clear URLs for companies whose stored logo was removed or switched to generated mode.
    let removedAny = false;
    const nextRemovedIds: string[] = [];
    for (const [companyId] of companyPathByIdRef.current.entries()) {
      const company = companiesById[companyId];
      if (!company || !isCompanyLogoReadableFromStorage(company)) {
        companyPathByIdRef.current.delete(companyId);
        nextRemovedIds.push(companyId);
        removedAny = true;
      }
    }
    if (removedAny) {
      setLogoUrlsByCompanyId((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const id of nextRemovedIds) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      revokeUnusedObjectUrls();
    }

    // Fetch private bytes for visible companies with a readable stored logo path.
    for (const companyId of visibleCompanyIds) {
      const company = companiesById[companyId];
      if (!company || !isCompanyLogoReadableFromStorage(company) || !company.logoObjectPath) {
        continue;
      }

      const objectPath = company.logoObjectPath;
      const currentMappedPath = companyPathByIdRef.current.get(companyId);
      const cachedUrl = objectUrlByPathRef.current.get(objectPath);

      if (cachedUrl) {
        if (currentMappedPath !== objectPath) {
          companyPathByIdRef.current.set(companyId, objectPath);
          setLogoUrlsByCompanyId((prev) =>
            prev[companyId] === cachedUrl ? prev : { ...prev, [companyId]: cachedUrl }
          );
          revokeUnusedObjectUrls();
        }
        continue;
      }

      if (downloadingPathsRef.current.has(objectPath) || failedPathsRef.current.has(objectPath)) {
        continue;
      }

      downloadingPathsRef.current.add(objectPath);

      void (async () => {
        try {
          const { data, error } = await supabase.storage
            .from(COMPANY_LOGOS_BUCKET)
            .download(objectPath);

          if (epoch !== sessionEpochRef.current || activeUserIdRef.current !== ownerId) {
            return;
          }

          if (error || !data || data.size === 0) {
            failedPathsRef.current.add(objectPath);
            return;
          }

          const objectUrl = URL.createObjectURL(data);

          if (epoch !== sessionEpochRef.current || activeUserIdRef.current !== ownerId) {
            try {
              URL.revokeObjectURL(objectUrl);
            } catch {
              // Ignore revoke errors.
            }
            return;
          }

          // Ensure this objectPath is still referenced by at least one current Company.
          const currentCompanies = latestStateRef.current.companiesById;
          const matchingCompanyIds: string[] = [];
          for (const candidate of Object.values(currentCompanies) as Company[]) {
            if (isCompanyLogoReadableFromStorage(candidate) && candidate.logoObjectPath === objectPath) {
              matchingCompanyIds.push(candidate.id);
            }
          }

          if (matchingCompanyIds.length === 0) {
            try {
              URL.revokeObjectURL(objectUrl);
            } catch {
              // Ignore revoke errors.
            }
            return;
          }

          objectUrlByPathRef.current.set(objectPath, objectUrl);
          for (const id of matchingCompanyIds) {
            companyPathByIdRef.current.set(id, objectPath);
          }

          setLogoUrlsByCompanyId((prev) => {
            const next = { ...prev };
            for (const id of matchingCompanyIds) {
              next[id] = objectUrl;
            }
            return next;
          });

          revokeUnusedObjectUrls();
        } catch {
          if (epoch === sessionEpochRef.current) {
            failedPathsRef.current.add(objectPath);
          }
        } finally {
          downloadingPathsRef.current.delete(objectPath);
        }
      })();
    }
  }, [
    userId,
    companiesById,
    associationsByJobId,
    jobs,
    visibilityVersion,
    getVisibleCompaniesSnapshot,
    revokeUnusedObjectUrls,
  ]);

  // 2. Dispatch bounded automatic resolution requests for visible eligible Companies.
  const pumpResolutionQueueRef = useRef<() => void>(() => {});

  const scheduleQueuePump = useCallback((delayMs: number) => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    const clampedDelay = Math.max(250, Math.min(delayMs, 60_000));
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      pumpResolutionQueueRef.current();
    }, clampedDelay);
  }, []);

  const pumpResolutionQueue = useCallback((manual?: { jobId: string; companyId: string }) => {
    const ownerId = activeUserIdRef.current;
    const state = latestStateRef.current;
    if (!ownerId || !state.isForeground) return;
    if (!state.hasCompleteSnapshot || state.loadFailed) return;
    if (state.logoPreferenceStatus !== 'enabled') return;

    const nowMs = Date.now();
    if (accountBackoffUntilRef.current > nowMs) {
      scheduleQueuePump(accountBackoffUntilRef.current - nowMs);
      return;
    }

    if (inFlightCompaniesRef.current.size >= MAX_CONCURRENT_RESOLUTIONS) {
      return;
    }

    const { visibleCompanyIds, validLinkByCompanyId } = getVisibleCompaniesSnapshot(manual);
    let earliestRetryMs: number | null = null;

    for (const companyId of visibleCompanyIds) {
      if (inFlightCompaniesRef.current.size >= MAX_CONCURRENT_RESOLUTIONS) {
        break;
      }
      if (inFlightCompaniesRef.current.has(companyId)) {
        continue;
      }

      const company = state.companiesById[companyId];
      const linkInfo = validLinkByCompanyId.get(companyId);
      if (!company || !linkInfo) continue;

      if (
        !canAutomaticallyResolveCompanyLogo({
          company,
          association: linkInfo.association,
          isStale: linkInfo.isStale,
          preferenceStatus: state.logoPreferenceStatus,
          snapshotHealthy: state.hasCompleteSnapshot && !state.loadFailed,
          nowMs,
        })
      ) {
        continue;
      }

      const cooldownKey = `${company.revision}:${state.logoPreferenceRevision ?? 'none'}`;
      const cooldown = cooldownsRef.current.get(companyId);
      if (!manual && cooldown && cooldown.key === cooldownKey) {
        if (cooldown.untilMs === null) {
          // Disabled or exhausted automatic retries for this revision/preference.
          continue;
        }
        if (cooldown.untilMs > nowMs) {
          if (earliestRetryMs === null || cooldown.untilMs < earliestRetryMs) {
            earliestRetryMs = cooldown.untilMs;
          }
          continue;
        }
      }

      const siblingClaimKey = `${companyId}:${company.revision}`;
      const siblingExpiresAt = siblingClaimsRef.current.get(siblingClaimKey);
      if (siblingExpiresAt && siblingExpiresAt > nowMs) {
        const recheckAt = Math.min(siblingExpiresAt, nowMs + PENDING_RECHECK_DELAY_MS);
        if (earliestRetryMs === null || recheckAt < earliestRetryMs) {
          earliestRetryMs = recheckAt;
        }
        continue;
      }

      const epoch = sessionEpochRef.current;
      const expectedRevision = company.revision;
      const prefRevision = state.logoPreferenceRevision;
      const controller = new AbortController();
      inFlightCompaniesRef.current.set(companyId, controller);

      const request = (async () => {
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          if (epoch !== sessionEpochRef.current || !isCurrentLookup(ownerId, prefRevision) || controller.signal.aborted) {
            return;
          }

          const accessToken = sessionData?.session?.access_token;
          if (!accessToken) {
            cooldownsRef.current.set(companyId, {
              untilMs: Date.now() + NETWORK_ERROR_BACKOFF_MS,
              key: cooldownKey,
            });
            return;
          }

          // The last visible row may have disappeared while waiting for auth.
          if (!manual) {
            const current = latestStateRef.current;
            const currentCompany = current.companiesById[companyId];
            const currentLink = getVisibleCompaniesSnapshot().validLinkByCompanyId.get(companyId);
            if (
              document.visibilityState !== 'visible' ||
              currentCompany?.revision !== expectedRevision ||
              !currentLink ||
              !canAutomaticallyResolveCompanyLogo({
                company: currentCompany,
                association: currentLink.association,
                isStale: currentLink.isStale,
                preferenceStatus: current.logoPreferenceStatus,
                snapshotHealthy: current.hasCompleteSnapshot && !current.loadFailed,
                nowMs: Date.now(),
              })
            ) {
              return;
            }
          }

          broadcastMessage({
            type: 'claim_started',
            userId: ownerId,
            companyId,
            revision: expectedRevision,
            preferenceRevision: prefRevision,
            expiresAt: Date.now() + LOCAL_CLAIM_TTL_MS,
          });

          const response = await fetch('/api/company-logos/resolve', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({
              companyId,
              expectedRevision,
              ...(manual ? { intent: 'refresh' } : {}),
            }),
            signal: controller.signal,
          });

          if (epoch !== sessionEpochRef.current || !isCurrentLookup(ownerId, prefRevision) || controller.signal.aborted) {
            return;
          }

          if (response.status === 409) {
            cooldownsRef.current.delete(companyId);
            void refetchCompanies();
            return;
          }

          if (response.status === 429) {
            const body = (await response.json().catch(() => ({}))) as ResolveApiResponse;
            const retryAfterHeader = response.headers.get('retry-after');
            const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
            const retryMs =
              parseRetryAtMs(
                body.retryAt,
                Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : 15_000
              ) ?? Date.now() + 15_000;
            accountBackoffUntilRef.current = Math.max(accountBackoffUntilRef.current, retryMs);
            return;
          }

          if (!response.ok) {
            cooldownsRef.current.set(companyId, {
              untilMs: Date.now() + NETWORK_ERROR_BACKOFF_MS,
              key: cooldownKey,
            });
            return;
          }

          const payload = (await response.json().catch(() => ({}))) as ResolveApiResponse;
          if (!isCurrentLookup(ownerId, prefRevision) || controller.signal.aborted) return;

          if (payload.outcome === 'ready' && typeof payload.revision === 'number') {
            const patch: ResolvedCompanyLogoPatch = {
              revision: payload.revision,
              logoObjectPath: payload.logoObjectPath ?? null,
              logoProvider: payload.logoProvider ?? null,
              logoVerifiedAt: payload.logoVerifiedAt ?? null,
              ...(payload.websiteDomain !== undefined ? { websiteDomain: payload.websiteDomain } : {}),
              ...(payload.domainProvenance !== undefined ? { domainProvenance: payload.domainProvenance } : {}),
              reviewState: 'none',
            };
            cooldownsRef.current.set(companyId, {
              untilMs: null,
              key: cooldownKey,
            });
            applyResolvedCompanyLogo(companyId, patch, ownerId);
            broadcastMessage({
              type: 'resolved',
              userId: ownerId,
              companyId,
              preferenceRevision: prefRevision,
              patch,
            });
            return true;
          }

          if (payload.outcome === 'ambiguous') {
            const candidates = sanitizeCandidatesFromApi(payload.candidates);
            const nextRevision = typeof payload.revision === 'number' ? payload.revision : expectedRevision;
            // Record cooldown under expectedRevision so the synchronous finally-pump
            // cannot re-fire before React commits reviewState = 'ambiguous'.
            cooldownsRef.current.set(companyId, {
              untilMs: null,
              key: cooldownKey,
            });
            applyCompanyLogoResolutionState(
              companyId,
              { outcome: 'ambiguous', candidates },
              nextRevision,
              ownerId
            );
            broadcastMessage({
              type: 'settled',
              userId: ownerId,
              companyId,
              revision: nextRevision,
              preferenceRevision: prefRevision,
              outcome: 'ambiguous',
              retryAtMs: null,
              candidates,
            });
            return;
          }

          if (payload.outcome === 'pending') {
            const retryAtMs = parseRetryAtMs(payload.retryAt, PENDING_RECHECK_DELAY_MS);
            const nextCheckMs = Math.min(retryAtMs ?? Date.now() + PENDING_RECHECK_DELAY_MS, Date.now() + PENDING_RECHECK_DELAY_MS);
            cooldownsRef.current.set(companyId, {
              untilMs: nextCheckMs,
              key: cooldownKey,
            });
            return;
          }

          if (payload.outcome === 'disabled') {
            cooldownsRef.current.set(companyId, {
              untilMs: null,
              key: cooldownKey,
            });
            broadcastMessage({
              type: 'settled',
              userId: ownerId,
              companyId,
              revision: expectedRevision,
              preferenceRevision: prefRevision,
              outcome: 'disabled',
              retryAtMs: null,
            });
            return;
          }

          if (payload.outcome === 'missing' || payload.outcome === 'deferred') {
            const retryAtMs = payload.retryAt ? parseRetryAtMs(payload.retryAt) : null;
            cooldownsRef.current.set(companyId, {
              untilMs: retryAtMs,
              key: cooldownKey,
            });
            if (payload.outcome === 'missing') {
              const nextRevision =
                typeof payload.revision === 'number' ? payload.revision : expectedRevision;
              applyCompanyLogoResolutionState(
                companyId,
                { outcome: 'missing', candidates: [] },
                nextRevision,
                ownerId
              );
            }
            broadcastMessage({
              type: 'settled',
              userId: ownerId,
              companyId,
              revision: expectedRevision,
              preferenceRevision: prefRevision,
              outcome: payload.outcome,
              retryAtMs,
            });
          }
        } catch (error: any) {
          if (error?.name === 'AbortError' || epoch !== sessionEpochRef.current) {
            return;
          }
          cooldownsRef.current.set(companyId, {
            untilMs: Date.now() + NETWORK_ERROR_BACKOFF_MS,
            key: cooldownKey,
          });
        } finally {
          if (inFlightCompaniesRef.current.get(companyId) === controller) {
            inFlightCompaniesRef.current.delete(companyId);
          }
          if (epoch === sessionEpochRef.current && activeUserIdRef.current === ownerId) {
            pumpResolutionQueueRef.current();
          }
        }
      })();
      if (manual) return request;
    }

    if (earliestRetryMs !== null && earliestRetryMs > nowMs && earliestRetryMs - nowMs <= 60_000) {
      scheduleQueuePump(earliestRetryMs - nowMs);
    }
  }, [
    getVisibleCompaniesSnapshot,
    broadcastMessage,
    applyResolvedCompanyLogo,
    isCurrentLookup,
    applyCompanyLogoResolutionState,
    refetchCompanies,
    scheduleQueuePump,
  ]);

  pumpResolutionQueueRef.current = pumpResolutionQueue;

  useEffect(() => {
    pumpResolutionQueue();
  }, [
    userId,
    companiesById,
    associationsByJobId,
    jobs,
    hasCompleteSnapshot,
    loadFailed,
    logoPreferenceStatus,
    logoPreferenceRevision,
    isForeground,
    visibilityVersion,
    pumpResolutionQueue,
  ]);

  const searchCompanyLogos = useCallback(async (query: string): Promise<CompanyLogoSearchResult> => {
    const ownerId = activeUserIdRef.current;
    const state = latestStateRef.current;
    if (!ownerId) {
      return { outcome: 'error', candidates: [] };
    }
    if (state.logoPreferenceStatus !== 'enabled') {
      return { outcome: 'disabled', candidates: [] };
    }

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (!accessToken || sessionData.session?.user.id !== ownerId) {
        return { outcome: 'error', candidates: [] };
      }
      if (!isCurrentLookup(ownerId, state.logoPreferenceRevision)) return { outcome: 'disabled', candidates: [] };

      const response = await fetch('/api/company-logos/search', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ query }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        outcome?: string;
        candidates?: unknown;
        query?: string;
        retryAt?: string | null;
        reason?: string;
      };

      if (!isCurrentLookup(ownerId, state.logoPreferenceRevision)) return { outcome: 'disabled', candidates: [] };

      if (response.status === 429) {
        return {
          outcome: 'rate_limited',
          candidates: [],
          retryAt: payload.retryAt ?? null,
        };
      }

      if (response.status === 400 || response.status === 413) {
        return {
          outcome: 'invalid_query',
          candidates: [],
          reason: payload.reason,
        };
      }

      if (!response.ok) {
        return { outcome: 'error', candidates: [] };
      }

      if (payload.outcome === 'disabled') {
        return { outcome: 'disabled', candidates: [] };
      }
      if (payload.outcome === 'deferred') {
        return { outcome: 'deferred', candidates: [], retryAt: payload.retryAt ?? null };
      }

      const candidates = sanitizeCandidatesFromApi(payload.candidates);
      if (payload.outcome === 'missing' || candidates.length === 0) {
        return {
          outcome: 'missing',
          candidates: [],
          query: payload.query,
        };
      }

      return {
        outcome: 'candidates',
        candidates,
        query: payload.query,
      };
    } catch {
      return { outcome: 'error', candidates: [] };
    }
  }, [isCurrentLookup]);

  const refreshCompanyLogo = useCallback(async (jobId: string, companyId: string) =>
    Boolean(await pumpResolutionQueue({ jobId, companyId })), [pumpResolutionQueue]);

  return {
    refreshCompanyLogo,
    logoUrlsByCompanyId,
    reportCompanyVisibility,
    searchCompanyLogos,
  };
};
