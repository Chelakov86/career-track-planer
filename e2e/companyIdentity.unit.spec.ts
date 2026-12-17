import { test, expect } from '@playwright/test';
import { fetchAllRows } from '../src/lib/fetchAllRows';
import { normalizeCompanyName } from '../src/lib/companyMonogram';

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
});
