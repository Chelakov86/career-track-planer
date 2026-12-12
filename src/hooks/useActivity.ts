import { useEffect, useMemo, useState } from 'react';
import { ApplicationEvent, JobApplication } from '../types';
import { buildActivity } from '../lib/activity';

export function useActivity(jobs: JobApplication[], events: ApplicationEvent[]) {
  const [now, setNow] = useState(() => new Date());

  // Scheduled rounds can move into history while either view stays open.
  useEffect(() => {
    const timer = window.setTimeout(() => setNow(new Date()), 60000 - Date.now() % 60000);
    return () => window.clearTimeout(timer);
  }, [now]);

  return useMemo(() => ({ ...buildActivity(jobs, events, now), now }), [jobs, events, now]);
}
