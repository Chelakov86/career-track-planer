import { ApplicationEvent, ApplicationStatus, InterviewRound, JobApplication, TimelineEventType } from '../types';
import { formatLocalDate } from './date';

export type Activity = {
  id: string;
  job: JobApplication;
  date: string;
  type: TimelineEventType;
} & (
  | { event: ApplicationEvent; round?: never }
  | { round: InterviewRound; event?: never }
);

const roundTypes: Record<InterviewRound['status'], TimelineEventType> = {
  scheduled: 'interview_scheduled',
  completed: 'interview_completed',
  awaiting_feedback: 'interview_feedback',
};

function eventType(event: ApplicationEvent): TimelineEventType {
  if (event.fromStatus === null) return 'job_added';
  switch (event.toStatus) {
    case ApplicationStatus.APPLIED: return 'job_applied';
    case ApplicationStatus.REJECTED: return 'job_rejected';
    case ApplicationStatus.OFFER: return 'job_offer';
    default: return 'status_changed';
  }
}

// Read each day in sequence. Appointment times are local and do not timestamp
// status changes, so appointments have their own ordering after transitions.
function withinDay(a: Activity, b: Activity) {
  if (a.event && b.event) {
    return Number(b.event.fromStatus === null) - Number(a.event.fromStatus === null)
      || Date.parse(a.event.createdAt) - Date.parse(b.event.createdAt)
      || a.event.createdAt.localeCompare(b.event.createdAt)
      || a.id.localeCompare(b.id);
  }
  if (a.round && b.round) {
    return (a.round.startTime || '').localeCompare(b.round.startTime || '') || a.id.localeCompare(b.id);
  }
  return a.event ? -1 : 1;
}

export function buildActivity(jobs: JobApplication[], events: ApplicationEvent[], now: Date) {
  const byId = new Map(jobs.map(job => [job.id, job]));
  const today = formatLocalDate(now);
  const time = now.toTimeString().slice(0, 5);
  const history: Activity[] = [];
  const upcoming: Activity[] = [];

  for (const event of events) {
    const job = byId.get(event.jobId);
    if (!job) continue;
    history.push({ job, event, date: event.occurredOn, type: eventType(event), id: 'event-' + event.id });
  }
  for (const job of jobs) {
    for (const round of job.interviewRounds ?? []) {
      const date = round.interviewDate;
      const pinned = round.status === 'scheduled' && (date > today ||
        (date === today && (!round.startTime || round.startTime.slice(0, 5) >= time)));
      const target = pinned ? upcoming : history;
      target.push({ job, round, date, type: roundTypes[round.status], id: 'round-' + round.id });
    }
  }
  history.sort((a, b) => b.date.localeCompare(a.date) || withinDay(a, b));
  upcoming.sort((a, b) => a.date.localeCompare(b.date) || withinDay(a, b));
  return { history, upcoming };
}
