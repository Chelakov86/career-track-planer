import { test, expect } from '@playwright/test';
import {
  doesInterviewOverlapBlock,
  formatInterviewTimeRange,
  formatTimeHHMM,
  getActiveBlockId,
  getMillisecondsUntilNextLocalMinute,
  getOverlappingBlocksForInterview,
  getOverlappingInterviewsForBlock,
  getSafeMeetingUrl,
  getScheduleProgressStorageKey,
  getTodayScheduledInterviews,
  isBlockActiveAt,
  parseTimeToMinutes,
  readScheduleProgress,
  writeScheduleProgress,
} from '../src/lib/schedule';
import { getSchedule } from '../src/constants';
import { ApplicationStatus, InterviewRound, JobApplication } from '../src/types';

const makeRound = (overrides: Partial<InterviewRound> = {}): InterviewRound => ({
  id: 'r1',
  jobId: 'j1',
  roundName: 'Technical Interview',
  interviewDate: '2026-12-12',
  startTime: '10:30:00',
  endTime: '11:30:00',
  status: 'scheduled',
  createdAt: '2026-12-10T10:00:00Z',
  updatedAt: '2026-12-10T10:00:00Z',
  ...overrides,
});

const makeJob = (overrides: Partial<JobApplication> = {}): JobApplication => ({
  id: 'j1',
  company: 'Acme Corp',
  position: 'Frontend Engineer',
  location: 'Remote',
  status: ApplicationStatus.INTERVIEW,
  dateAdded: '2026-12-01',
  lastUpdated: '2026-12-10',
  notes: '',
  interviewRounds: [],
  ...overrides,
});

const createMemoryStorage = (initial: Record<string, string> = {}) => {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
};

test.describe('schedule lib unit tests', () => {
  test('parseTimeToMinutes and formatTimeHHMM handle HH:MM, HH:MM:SS and invalid inputs', () => {
    expect(parseTimeToMinutes('09:00')).toBe(540);
    expect(parseTimeToMinutes('09:05:30')).toBe(545);
    expect(parseTimeToMinutes('23:59')).toBe(1439);
    expect(parseTimeToMinutes('00:00')).toBe(0);
    expect(parseTimeToMinutes('24:00')).toBeNull();
    expect(parseTimeToMinutes('12:60')).toBeNull();
    expect(parseTimeToMinutes('invalid')).toBeNull();
    expect(parseTimeToMinutes('')).toBeNull();
    expect(parseTimeToMinutes(undefined)).toBeNull();

    expect(formatTimeHHMM('9:05:00')).toBe('09:05');
    expect(formatTimeHHMM('14:30:59')).toBe('14:30');
    expect(formatTimeHHMM('bad')).toBeNull();

    expect(formatInterviewTimeRange('10:00:00', '11:15:00')).toBe('10:00 – 11:15');
    expect(formatInterviewTimeRange('10:00', undefined)).toBe('10:00');
    expect(formatInterviewTimeRange(undefined, '11:00')).toBeNull();
  });

  test('isBlockActiveAt and getActiveBlockId enforce start inclusive and end exclusive', () => {
    const schedule = getSchedule('en');
    const localAt = (h: number, m: number, s = 0) => new Date(2026, 11, 12, h, m, s, 0);

    expect(getActiveBlockId(schedule, localAt(8, 59, 59))).toBeNull();
    expect(getActiveBlockId(schedule, localAt(9, 0, 0))).toBe('1');
    expect(getActiveBlockId(schedule, localAt(9, 59, 59))).toBe('1');
    expect(getActiveBlockId(schedule, localAt(10, 0, 0))).toBe('2');
    expect(getActiveBlockId(schedule, localAt(11, 59, 59))).toBe('2');
    expect(getActiveBlockId(schedule, localAt(12, 0, 0))).toBe('3');
    expect(getActiveBlockId(schedule, localAt(13, 0, 0))).toBe('4');
    expect(getActiveBlockId(schedule, localAt(14, 0, 0))).toBe('5');
    expect(getActiveBlockId(schedule, localAt(15, 0, 0))).toBeNull();

    expect(isBlockActiveAt({ startTime: '09:00', endTime: '10:00' }, localAt(10, 0, 0))).toBe(false);
    expect(getMillisecondsUntilNextLocalMinute(new Date(2026, 11, 12, 9, 0, 15, 250))).toBe(44_750);
    expect(getMillisecondsUntilNextLocalMinute(new Date(2026, 11, 12, 9, 0, 0, 0))).toBe(60_000);
  });

  test('getSafeMeetingUrl accepts only valid http/https URLs', () => {
    expect(getSafeMeetingUrl('https://meet.google.com/abc-defg-hij')).toBe('https://meet.google.com/abc-defg-hij');
    expect(getSafeMeetingUrl('  http://example.com/room?id=1  ')).toBe('http://example.com/room?id=1');
    expect(getSafeMeetingUrl('javascript:alert(1)')).toBeNull();
    expect(getSafeMeetingUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(getSafeMeetingUrl('mailto:hr@example.com')).toBeNull();
    expect(getSafeMeetingUrl('meet.google.com/no-protocol')).toBeNull();
    expect(getSafeMeetingUrl('   ')).toBeNull();
    expect(getSafeMeetingUrl(undefined)).toBeNull();
  });

  test('getTodayScheduledInterviews filters, sorts timed rounds and separates untimed rounds', () => {
    const jobs: JobApplication[] = [
      makeJob({
        id: 'j1',
        company: 'Beta Labs',
        position: 'Backend Engineer',
        interviewRounds: [
          makeRound({ id: 'r-late', jobId: 'j1', startTime: '14:30:00', endTime: '15:30:00', meetingLink: 'https://zoom.us/j/1' }),
          makeRound({ id: 'r-untimed-b', jobId: 'j1', startTime: undefined, endTime: undefined, meetingLink: 'javascript:alert(1)' }),
          makeRound({ id: 'r-completed', jobId: 'j1', startTime: '09:30', status: 'completed' }),
          makeRound({ id: 'r-feedback', jobId: 'j1', startTime: '09:45', status: 'awaiting_feedback' }),
          makeRound({ id: 'r-tomorrow', jobId: 'j1', interviewDate: '2026-12-13', startTime: '09:15' }),
        ],
      }),
      makeJob({
        id: 'j2',
        company: 'Alpha Corp',
        position: 'Frontend Engineer',
        interviewRounds: [
          makeRound({ id: 'r-early', jobId: 'j2', startTime: '09:30', endTime: '10:30' }),
          makeRound({ id: 'r-untimed-a', jobId: 'j2', startTime: '', endTime: '' }),
        ],
      }),
    ];

    const result = getTodayScheduledInterviews(jobs, '2026-12-12');
    expect(result.timed.map(item => item.round.id)).toEqual(['r-early', 'r-late']);
    expect(result.untimed.map(item => item.round.id)).toEqual(['r-untimed-a', 'r-untimed-b']);
    expect(result.timed[1].safeMeetingUrl).toBe('https://zoom.us/j/1');
    expect(result.untimed[1].safeMeetingUrl).toBeNull();
  });

  test('overlap helpers detect half-open and point-in-time overlaps without affecting untimed rounds', () => {
    const schedule = getSchedule('en');
    const jobs: JobApplication[] = [
      makeJob({
        interviewRounds: [
          // Spans across 09:00-10:00 and 10:00-12:00
          makeRound({ id: 'r-span', startTime: '09:30', endTime: '10:30' }),
          // Exact boundary 12:00-13:00 overlaps only block 3 (Lunch Break)
          makeRound({ id: 'r-lunch', startTime: '12:00', endTime: '13:00' }),
          // Point-in-time (no endTime) at 13:15 overlaps only block 4
          makeRound({ id: 'r-point', startTime: '13:15', endTime: undefined }),
          // Outside routine hours (15:00-16:00)
          makeRound({ id: 'r-after', startTime: '15:00', endTime: '16:00' }),
          // Untimed
          makeRound({ id: 'r-untimed', startTime: undefined, endTime: undefined }),
        ],
      }),
    ];

    const { timed, untimed } = getTodayScheduledInterviews(jobs, '2026-12-12');
    const byId = new Map([...timed, ...untimed].map(item => [item.round.id, item]));

    expect(getOverlappingBlocksForInterview(byId.get('r-span')!, schedule).map(b => b.id)).toEqual(['1', '2']);
    expect(getOverlappingBlocksForInterview(byId.get('r-lunch')!, schedule).map(b => b.id)).toEqual(['3']);
    expect(getOverlappingBlocksForInterview(byId.get('r-point')!, schedule).map(b => b.id)).toEqual(['4']);
    expect(getOverlappingBlocksForInterview(byId.get('r-after')!, schedule)).toEqual([]);
    expect(getOverlappingBlocksForInterview(byId.get('r-untimed')!, schedule)).toEqual([]);

    expect(getOverlappingInterviewsForBlock(timed, schedule[0]).map(i => i.round.id)).toEqual(['r-span']);
    expect(getOverlappingInterviewsForBlock(timed, schedule[1]).map(i => i.round.id)).toEqual(['r-span']);
    expect(getOverlappingInterviewsForBlock(timed, schedule[2]).map(i => i.round.id)).toEqual(['r-lunch']);
    expect(getOverlappingInterviewsForBlock(timed, schedule[3]).map(i => i.round.id)).toEqual(['r-point']);
    expect(getOverlappingInterviewsForBlock(timed, schedule[4])).toEqual([]);

    expect(doesInterviewOverlapBlock({ startMinutes: 600, endMinutes: 660 }, { startTime: '09:00', endTime: '10:00' })).toBe(false);
  });

  test('schedule progress storage isolates users, enforces local date, strips invalid IDs and handles storage errors', () => {
    const validIds = new Set(['1', '2', '3', '4', '5']);
    const storage = createMemoryStorage();

    expect(writeScheduleProgress('user-a', '2026-12-12', new Set(['3', '1', 'unknown']), validIds, storage)).toBe(true);
    expect(storage.data.get(getScheduleProgressStorageKey('user-a'))).toBe(
      JSON.stringify({ date: '2026-12-12', completedBlockIds: ['1', '3'] })
    );

    // Same user & date restores correctly
    expect(Array.from(readScheduleProgress('user-a', '2026-12-12', validIds, storage))).toEqual(['1', '3']);
    // Different user does not see user-a's completions
    expect(Array.from(readScheduleProgress('user-b', '2026-12-12', validIds, storage))).toEqual([]);
    // Different local date (midnight rollover) resets cleanly
    expect(Array.from(readScheduleProgress('user-a', '2026-12-13', validIds, storage))).toEqual([]);

    // Corrupt JSON & invalid payloads fall back cleanly
    storage.data.set(getScheduleProgressStorageKey('user-corrupt'), '{not-valid-json');
    expect(Array.from(readScheduleProgress('user-corrupt', '2026-12-12', validIds, storage))).toEqual([]);

    storage.data.set(getScheduleProgressStorageKey('user-bad-shape'), JSON.stringify({ date: '2026-12-12', completedBlockIds: 'nope' }));
    expect(Array.from(readScheduleProgress('user-bad-shape', '2026-12-12', validIds, storage))).toEqual([]);

    // Clearing all completions removes the key
    expect(writeScheduleProgress('user-a', '2026-12-12', new Set(), validIds, storage)).toBe(true);
    expect(storage.data.has(getScheduleProgressStorageKey('user-a'))).toBe(false);

    // Inaccessible / throwing storage fails gracefully
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(Array.from(readScheduleProgress('user-a', '2026-12-12', validIds, throwingStorage))).toEqual([]);
    expect(writeScheduleProgress('user-a', '2026-12-12', new Set(['1']), validIds, throwingStorage)).toBe(false);
    expect(writeScheduleProgress('user-a', '2026-12-12', new Set(), validIds, throwingStorage)).toBe(false);
  });
});
