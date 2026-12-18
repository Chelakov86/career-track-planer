import { test, expect } from '@playwright/test';
import { fetchAllRows } from '../src/lib/fetchAllRows';
import { normalizeCompanyName } from '../src/lib/companyMonogram';
import { findJobsNeedingCompanyRepair, resolveJobCompanyIdentity } from '../src/lib/companyIdentity';
import {
  filterCompanySuggestions,
  isSharedHiringListingUrl,
  normalizeCompanyWebsite,
  predictAutomaticCompanyMatch,
} from '../src/lib/companyDomain';
import type { Company, JobCompanyAssociation } from '../src/types';

test.describe('companyIdentity Unit Tests', () => {
  test('fetchAllRows supports custom unique keys such as job_id across multiple pages', async () => {
    const dataset = [
      { job_id: 'job-1', company_id: 'comp-a' },
      { job_id: 'job-2', company_id: 'comp-a' },
      { job_id: 'job-3', company_id: 'comp-b' },
    ];

    const calls: Array<[number, number]> = [];
    const rows = await fetchAllRows(
      async (from, to) => {
        calls.push([from, to]);
        const slice = dataset.slice(from, from + 2);
        return { data: slice, count: dataset.length, error: null };
      },
      (row) => row.job_id
    );

    expect(rows).toEqual(dataset);
    expect(calls).toEqual([
      [0, 999],
      [2, 1001],
    ]);
  });

  test('fetchAllRows rejects overlapping ranges when using custom keys', async () => {
    await expect(
      fetchAllRows(
        async () => ({
          data: [
            { job_id: 'job-1', company_id: 'comp-a' },
            { job_id: 'job-1', company_id: 'comp-b' },
          ],
          count: 2,
          error: null,
        }),
        (row) => row.job_id
      )
    ).rejects.toThrow('Overlapping query ranges');
  });

  test('fetchAllRows rejects incomplete pages and mid-pagination count drift', async () => {
    let page = 0;
    await expect(
      fetchAllRows(
        async () => {
          page += 1;
          if (page === 1) {
            return { data: [{ job_id: 'job-1' }], count: 3, error: null };
          }
          // Empty page while total count is still 3 -> incomplete result.
          return { data: [], count: 3, error: null };
        },
        (row) => row.job_id
      )
    ).rejects.toThrow('Incomplete or inconsistent query result');

    page = 0;
    await expect(
      fetchAllRows(
        async () => {
          page += 1;
          if (page === 1) {
            return { data: [{ job_id: 'job-1' }], count: 3, error: null };
          }
          // Total count drifted mid-read from 3 to 4 -> inconsistent snapshot.
          return { data: [{ job_id: 'job-2' }], count: 4, error: null };
        },
        (row) => row.job_id
      )
    ).rejects.toThrow('Incomplete or inconsistent query result');
  });

  test('normalizeCompanyName preserves punctuation and legal suffixes while folding Unicode case and whitespace', () => {
    expect(normalizeCompanyName('  Microsoft  ')).toBe('microsoft');
    expect(normalizeCompanyName('microsoft')).toBe('microsoft');
    expect(normalizeCompanyName('Microsoft Corp.')).toBe('microsoft corp.');
    expect(normalizeCompanyName('Microsoft Corp.')).not.toBe(normalizeCompanyName('Microsoft'));
    expect(normalizeCompanyName('Ernst & Young GmbH')).toBe('ernst & young gmbh');
    expect(normalizeCompanyName('Straße\u00A0GmbH')).toBe('strasse gmbh');
    expect(normalizeCompanyName('STRASSE   GmbH')).toBe('strasse gmbh');
    expect(normalizeCompanyName('Cafe\u0301   AG')).toBe(normalizeCompanyName('Café AG'));
    expect(normalizeCompanyName('ΟΣ')).toBe(normalizeCompanyName('ος'));
  });

  test('resolveJobCompanyIdentity suppresses stale, conflict, non-automatic, and degraded-snapshot discovery', () => {
    const companiesById: Record<string, Company> = {
      'comp-clean': {
        id: 'comp-clean',
        displayName: 'Acme Corp',
        normalizedName: 'acme corp',
        websiteDomain: null,
        domainProvenance: null,
        logoMode: 'automatic',
        reviewState: 'none',
        revision: 1,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'comp-conflict': {
        id: 'comp-conflict',
        displayName: 'Mercury',
        normalizedName: 'mercury',
        websiteDomain: null,
        domainProvenance: null,
        logoMode: 'automatic',
        reviewState: 'conflict',
        revision: 1,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'comp-generated': {
        id: 'comp-generated',
        displayName: 'Local Co',
        normalizedName: 'local co',
        websiteDomain: null,
        domainProvenance: null,
        logoMode: 'generated',
        reviewState: 'none',
        revision: 1,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
    };

    const associationsByJobId: Record<string, JobCompanyAssociation> = {
      'job-clean': {
        jobId: 'job-clean',
        companyId: 'comp-clean',
        normalizedCompanyNameSnapshot: 'acme corp',
        associationSource: 'automatic',
        needsReview: false,
        domainHint: null,
        revision: 1,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'job-stale': {
        jobId: 'job-stale',
        companyId: 'comp-clean',
        normalizedCompanyNameSnapshot: 'acme corp',
        associationSource: 'explicit',
        needsReview: false,
        domainHint: null,
        revision: 3,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'job-conflict': {
        jobId: 'job-conflict',
        companyId: 'comp-conflict',
        normalizedCompanyNameSnapshot: 'mercury',
        associationSource: 'automatic',
        needsReview: true,
        domainHint: null,
        revision: 1,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'job-generated': {
        jobId: 'job-generated',
        companyId: 'comp-generated',
        normalizedCompanyNameSnapshot: 'local co',
        associationSource: 'automatic',
        needsReview: false,
        domainHint: null,
        revision: 1,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
    };

    expect(
      resolveJobCompanyIdentity({ id: 'job-clean', company: '  ACME   CORP ' }, companiesById, associationsByJobId, true)
    ).toMatchObject({
      company: companiesById['comp-clean'],
      isStale: false,
      discoveryEligible: true,
    });

    // Degraded / incomplete snapshot suppresses discovery while still rendering identity safely.
    expect(
      resolveJobCompanyIdentity({ id: 'job-clean', company: 'Acme Corp' }, companiesById, associationsByJobId, false)
    ).toMatchObject({
      company: companiesById['comp-clean'],
      isStale: false,
      discoveryEligible: false,
    });

    // Stale snapshot (older-client edit) hides stale Company and suppresses discovery.
    expect(
      resolveJobCompanyIdentity({ id: 'job-stale', company: 'Zeta Labs' }, companiesById, associationsByJobId, true)
    ).toMatchObject({
      company: null,
      isStale: true,
      discoveryEligible: false,
    });

    // Conflict / needsReview suppresses discovery.
    expect(
      resolveJobCompanyIdentity({ id: 'job-conflict', company: 'Mercury' }, companiesById, associationsByJobId, true)
    ).toMatchObject({
      company: companiesById['comp-conflict'],
      isStale: false,
      discoveryEligible: false,
    });

    // Generated logo mode suppresses discovery.
    expect(
      resolveJobCompanyIdentity({ id: 'job-generated', company: 'Local Co' }, companiesById, associationsByJobId, true)
    ).toMatchObject({
      company: companiesById['comp-generated'],
      isStale: false,
      discoveryEligible: false,
    });

    // Missing association suppresses discovery.
    expect(
      resolveJobCompanyIdentity({ id: 'job-unlinked', company: 'Beta AG' }, companiesById, associationsByJobId, true)
    ).toEqual({
      company: null,
      association: null,
      isStale: false,
      discoveryEligible: false,
    });
  });

  test('findJobsNeedingCompanyRepair detects missing and stale links in deterministic order while skipping blanks and valid links', () => {
    const associationsByJobId: Record<string, JobCompanyAssociation> = {
      'job-valid': {
        jobId: 'job-valid',
        companyId: 'c1',
        normalizedCompanyNameSnapshot: 'acme corp',
        associationSource: 'explicit',
        needsReview: false,
        domainHint: null,
        revision: 2,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'job-stale': {
        jobId: 'job-stale',
        companyId: 'c1',
        normalizedCompanyNameSnapshot: 'old corp',
        associationSource: 'automatic',
        needsReview: false,
        domainHint: null,
        revision: 4,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'job-conflict-valid': {
        jobId: 'job-conflict-valid',
        companyId: 'c2',
        normalizedCompanyNameSnapshot: 'mercury',
        associationSource: 'automatic',
        needsReview: true,
        domainHint: null,
        revision: 1,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'job-explicit-stale-unflagged': {
        jobId: 'job-explicit-stale-unflagged',
        companyId: 'c3',
        normalizedCompanyNameSnapshot: 'old explicit',
        associationSource: 'separated',
        needsReview: false,
        domainHint: null,
        revision: 2,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
      'job-explicit-stale-flagged': {
        jobId: 'job-explicit-stale-flagged',
        companyId: 'c4',
        normalizedCompanyNameSnapshot: 'old explicit 2',
        associationSource: 'explicit',
        needsReview: true,
        domainHint: null,
        revision: 3,
        createdAt: '2026-06-01T00:00:00Z',
        updatedAt: '2026-06-01T00:00:00Z',
      },
    };

    const candidates = findJobsNeedingCompanyRepair(
      [
        { id: 'job-missing-later', company: 'Zeta AG', dateAdded: '2026-06-05' },
        { id: 'job-valid', company: '  ACME  CORP ', dateAdded: '2026-06-01' },
        { id: 'job-blank', company: '   ', dateAdded: '2026-06-01' },
        { id: 'job-stale', company: 'New Corp', dateAdded: '2026-06-02' },
        { id: 'job-conflict-valid', company: 'Mercury', dateAdded: '2026-06-03' },
        { id: 'job-explicit-stale-unflagged', company: 'Renamed Explicit', dateAdded: '2026-06-03' },
        { id: 'job-explicit-stale-flagged', company: 'Renamed Explicit 2', dateAdded: '2026-06-04' },
        { id: 'job-missing-earlier', company: 'Alpha GmbH', dateAdded: '2026-06-01' },
      ],
      associationsByJobId
    );

    expect(candidates).toEqual([
      {
        jobId: 'job-missing-earlier',
        expectedCompanyName: 'Alpha GmbH',
        expectedNormalizedName: 'alpha gmbh',
        expectedAssociationRevision: null,
        reason: 'missing',
      },
      {
        jobId: 'job-stale',
        expectedCompanyName: 'New Corp',
        expectedNormalizedName: 'new corp',
        expectedAssociationRevision: 4,
        reason: 'stale',
      },
      {
        jobId: 'job-explicit-stale-unflagged',
        expectedCompanyName: 'Renamed Explicit',
        expectedNormalizedName: 'renamed explicit',
        expectedAssociationRevision: 2,
        reason: 'stale',
      },
      {
        jobId: 'job-missing-later',
        expectedCompanyName: 'Zeta AG',
        expectedNormalizedName: 'zeta ag',
        expectedAssociationRevision: null,
        reason: 'missing',
      },
    ]);
  });
});

test.describe('Company website normalization and employer matching (#118)', () => {
  test('normalizes bare public domains and HTTP(S) URLs with public-suffix-aware parsing', () => {
    expect(normalizeCompanyWebsite('')).toEqual({ ok: true, domain: null });
    expect(normalizeCompanyWebsite('   ')).toEqual({ ok: true, domain: null });
    expect(normalizeCompanyWebsite(null)).toEqual({ ok: true, domain: null });

    expect(normalizeCompanyWebsite('STRIPE.COM')).toEqual({ ok: true, domain: 'stripe.com' });
    expect(normalizeCompanyWebsite('www.stripe.com.')).toEqual({ ok: true, domain: 'stripe.com' });
    expect(normalizeCompanyWebsite('https://WWW.Example.co.uk/careers?ref=1#top')).toEqual({
      ok: true,
      domain: 'example.co.uk',
    });
    expect(normalizeCompanyWebsite('http://careers.zalando.de:80/jobs')).toEqual({
      ok: true,
      domain: 'careers.zalando.de',
    });
    expect(normalizeCompanyWebsite('https://stripe.com:443/about')).toEqual({
      ok: true,
      domain: 'stripe.com',
    });
    expect(normalizeCompanyWebsite('https://münchen.de/')).toEqual({
      ok: true,
      domain: 'xn--mnchen-3ya.de',
    });
  });

  test('rejects credentials, IPs, private/local hosts, nonstandard ports, malformed domains, and shared hiring hosts', () => {
    expect(normalizeCompanyWebsite('https://user:pass@stripe.com')).toEqual({
      ok: false,
      error: 'credentials_not_allowed',
    });
    expect(normalizeCompanyWebsite('https://@stripe.com')).toEqual({
      ok: false,
      error: 'credentials_not_allowed',
    });
    expect(normalizeCompanyWebsite('stripe.com:8080')).toEqual({
      ok: false,
      error: 'port_not_allowed',
    });
    expect(normalizeCompanyWebsite('https://stripe.com:80')).toEqual({
      ok: false,
      error: 'port_not_allowed',
    });
    expect(normalizeCompanyWebsite('127.0.0.1')).toEqual({
      ok: false,
      error: 'ip_not_allowed',
    });
    expect(normalizeCompanyWebsite('https://[::1]/')).toEqual({
      ok: false,
      error: 'ip_not_allowed',
    });
    expect(normalizeCompanyWebsite('localhost')).toEqual({
      ok: false,
      error: 'private_host_not_allowed',
    });
    expect(normalizeCompanyWebsite('app.local')).toEqual({
      ok: false,
      error: 'private_host_not_allowed',
    });
    expect(normalizeCompanyWebsite('service.internal')).toEqual({
      ok: false,
      error: 'private_host_not_allowed',
    });
    expect(normalizeCompanyWebsite('intranet')).toEqual({
      ok: false,
      error: 'private_host_not_allowed',
    });
    expect(normalizeCompanyWebsite('ftp://stripe.com')).toEqual({
      ok: false,
      error: 'invalid_protocol',
    });
    expect(normalizeCompanyWebsite('javascript:alert(1)')).toEqual({
      ok: false,
      error: 'invalid_protocol',
    });
    expect(normalizeCompanyWebsite('co.uk')).toEqual({
      ok: false,
      error: 'invalid_domain',
    });
    expect(normalizeCompanyWebsite('not a domain')).toEqual({
      ok: false,
      error: 'invalid_domain',
    });
    expect(normalizeCompanyWebsite(`https://${'a'.repeat(2050)}.com`)).toEqual({
      ok: false,
      error: 'too_long',
    });

    const sharedHiringUrls = [
      'linkedin.com',
      'https://www.linkedin.com/jobs/view/123456',
      'https://de.linkedin.com/company/zalando',
      'indeed.com',
      'https://de.indeed.com/viewjob?jk=abc',
      'https://www.indeed.co.uk/jobs',
      'stepstone.de',
      'https://www.stepstone.de/stellenangebote--Dev--123.html',
      'https://boards.greenhouse.io/zalando/jobs/42',
      'https://job-boards.eu.greenhouse.io/acme/jobs/1',
      'https://jobs.lever.co/example/123',
      'workday.com',
      'https://acme.wd3.myworkdayjobs.com/en-US/careers',
      'https://wd1.myworkdaysite.com/recruiting/acme',
    ];
    for (const url of sharedHiringUrls) {
      expect(normalizeCompanyWebsite(url), `should reject ${url}`).toEqual({
        ok: false,
        error: 'shared_hiring_host',
      });
      expect(isSharedHiringListingUrl(url), `should recognize listing platform ${url}`).toBe(true);
    }
    expect(isSharedHiringListingUrl('https://careers.zalando.de/jobs/1')).toBe(false);
  });

  test('filters local saved suggestions including retained employers and predicts compatible matches', () => {
    const googleGmbh: Company = {
      id: 'c-google-gmbh',
      displayName: 'Google GmbH',
      normalizedName: 'google gmbh',
      websiteDomain: 'google.com',
      domainProvenance: 'user_confirmed',
      logoMode: 'automatic',
      reviewState: 'none',
      revision: 2,
      createdAt: '2026-06-01T00:00:00Z',
      updatedAt: '2026-06-01T00:00:00Z',
    };
    const mercuryUs: Company = {
      id: 'c-mercury-us',
      displayName: 'Mercury',
      normalizedName: 'mercury',
      websiteDomain: 'mercury.com',
      domainProvenance: 'user_confirmed',
      logoMode: 'automatic',
      reviewState: 'none',
      revision: 1,
      createdAt: '2026-06-01T00:00:00Z',
      updatedAt: '2026-06-01T00:00:00Z',
    };
    const mercuryUk: Company = {
      id: 'c-mercury-uk',
      displayName: 'Mercury',
      normalizedName: 'mercury',
      websiteDomain: 'mercury.co.uk',
      domainProvenance: 'user_confirmed',
      logoMode: 'automatic',
      reviewState: 'none',
      revision: 1,
      createdAt: '2026-06-01T00:00:00Z',
      updatedAt: '2026-06-01T00:00:00Z',
    };
    const retainedCorp: Company = {
      id: 'c-retained',
      displayName: 'Retained Labs',
      normalizedName: 'retained labs',
      websiteDomain: 'retainedlabs.de',
      domainProvenance: 'user_confirmed',
      logoMode: 'automatic',
      reviewState: 'none',
      revision: 1,
      createdAt: '2026-06-01T00:00:00Z',
      updatedAt: '2026-06-01T00:00:00Z',
    };

    const allCompanies = [googleGmbh, mercuryUs, mercuryUk, retainedCorp];
    const usageCounts = {
      'c-google-gmbh': 2,
      'c-mercury-us': 1,
      'c-mercury-uk': 1,
    };

    const retainedResults = filterCompanySuggestions(allCompanies, usageCounts, 'retained');
    expect(retainedResults).toHaveLength(1);
    expect(retainedResults[0]).toMatchObject({
      company: retainedCorp,
      usageCount: 0,
      isRetained: true,
    });
    expect(filterCompanySuggestions(allCompanies, usageCounts, 'mercury.co.uk').map((r) => r.company.id)).toEqual([
      'c-mercury-uk',
    ]);

    const googleCloudMatch = predictAutomaticCompanyMatch(allCompanies, 'Google Cloud', 'google.com');
    expect(googleCloudMatch.kind).toBe('separate_distinct');
    expect(googleCloudMatch.matchedCompany).toBeNull();
    expect(googleCloudMatch.relatedDomainCompanies.map((c) => c.id)).toEqual(['c-google-gmbh']);

    expect(predictAutomaticCompanyMatch(allCompanies, 'Mercury', 'mercury.co.uk')).toMatchObject({
      kind: 'existing',
      matchedCompany: mercuryUk,
    });
    expect(predictAutomaticCompanyMatch(allCompanies, 'Mercury', 'mercury.io')).toMatchObject({
      kind: 'separate_distinct',
      matchedCompany: null,
    });
    expect(predictAutomaticCompanyMatch(allCompanies, 'Mercury', null)).toMatchObject({
      kind: 'conflict',
      matchedCompany: null,
    });
  });
});
