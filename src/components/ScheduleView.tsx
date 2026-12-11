import React, { useEffect, useRef, useState } from 'react';
import { ScheduleBlock, Language } from '../types';
import { generateTaskAdvice } from '../services/geminiService';
import { TRANSLATIONS } from '../constants';
import { formatLocalDate } from '../lib/date';
import { downloadFile } from '../lib/csvExport';
import { Briefcase, Zap, Coffee, BookOpen, Share2, Clock, Sparkles, Download, CalendarPlus, X } from 'lucide-react';

interface ScheduleViewProps {
  schedule: ScheduleBlock[];
  language: Language;
}

const CategoryIcon = ({ category }: { category: string }) => {
  switch (category) {
    case 'Research': return <Briefcase className="w-5 h-5 text-primary dark:text-blue-400" />;
    case 'Deep Work': return <Zap className="w-5 h-5 text-orange-500 dark:text-orange-400" />;
    case 'Break': return <Coffee className="w-5 h-5 text-green-500 dark:text-green-400" />;
    case 'Learning': return <BookOpen className="w-5 h-5 text-blue-500 dark:text-blue-400" />;
    case 'Network': return <Share2 className="w-5 h-5 text-purple-500 dark:text-purple-400" />;
    default: return <Clock className="w-5 h-5 text-gray-500 dark:text-gray-400" />;
  }
};

interface AdviceState {
  text: string;
  error: boolean;
}

const ADVICE_STORAGE_KEY = (lang: Language) => `careertrack.advice.${lang}`;

const writeStoredAdvice = (lang: Language, advice: Record<string, AdviceState>) => {
  try {
    const persistable: Record<string, AdviceState> = {};
    for (const [blockId, entry] of Object.entries(advice)) {
      if (entry && !entry.error && typeof entry.text === 'string' && entry.text.trim().length > 0) {
        persistable[blockId] = { text: entry.text, error: false };
      }
    }

    if (Object.keys(persistable).length === 0) {
      localStorage.removeItem(ADVICE_STORAGE_KEY(lang));
      return;
    }

    localStorage.setItem(
      ADVICE_STORAGE_KEY(lang),
      JSON.stringify({
        date: formatLocalDate(),
        advice: persistable,
      })
    );
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
};

const readStoredAdvice = (lang: Language): Record<string, AdviceState> => {
  try {
    const raw = localStorage.getItem(ADVICE_STORAGE_KEY(lang));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.date !== formatLocalDate()) return {};
    if (!parsed.advice || typeof parsed.advice !== 'object') return {};

    const cleaned: Record<string, AdviceState> = {};
    let hadInvalidEntries = false;

    for (const [blockId, entry] of Object.entries(parsed.advice as Record<string, unknown>)) {
      if (
        entry &&
        typeof entry === 'object' &&
        !(entry as AdviceState).error &&
        typeof (entry as AdviceState).text === 'string' &&
        (entry as AdviceState).text.trim().length > 0
      ) {
        cleaned[blockId] = { text: (entry as AdviceState).text, error: false };
      } else {
        hadInvalidEntries = true;
      }
    }

    if (hadInvalidEntries) {
      writeStoredAdvice(lang, cleaned);
    }

    return cleaned;
  } catch {
    return {};
  }
};

export const ScheduleView: React.FC<ScheduleViewProps> = ({ schedule, language }) => {
  const [loadingIds, setLoadingIds] = useState<Record<string, boolean>>({});
  const [advice, setAdvice] = useState<Record<string, AdviceState>>(() => readStoredAdvice(language));
  const generationRef = useRef(0);
  const prevLanguageRef = useRef<Language>(language);
  const blockRequestTokenRef = useRef<Record<string, number>>({});
  const t = TRANSLATIONS[language];

  useEffect(() => {
    if (prevLanguageRef.current !== language) {
      prevLanguageRef.current = language;
      blockRequestTokenRef.current = {};
      setLoadingIds({});
      setAdvice(readStoredAdvice(language));
    }

    return () => {
      generationRef.current += 1;
    };
  }, [language]);

  const handleDismissAdvice = (blockId: string) => {
    blockRequestTokenRef.current[blockId] = (blockRequestTokenRef.current[blockId] ?? 0) + 1;
    setLoadingIds(prev => {
      if (!prev[blockId]) return prev;
      const next = { ...prev };
      delete next[blockId];
      return next;
    });
    setAdvice(prev => {
      if (!(blockId in prev)) return prev;
      const next = { ...prev };
      delete next[blockId];
      writeStoredAdvice(language, next);
      return next;
    });
  };

  const handleGetAdvice = async (block: ScheduleBlock) => {
    const requestGen = generationRef.current;
    const requestLanguage = language;
    const requestToken = (blockRequestTokenRef.current[block.id] ?? 0) + 1;
    blockRequestTokenRef.current[block.id] = requestToken;

    const isCurrentRequest = () =>
      generationRef.current === requestGen &&
      blockRequestTokenRef.current[block.id] === requestToken;

    setLoadingIds(prev => ({ ...prev, [block.id]: true }));
    try {
      const result = await generateTaskAdvice(block, requestLanguage);
      if (!isCurrentRequest()) return;
      setAdvice(prev => {
        const next = { ...prev, [block.id]: { text: result, error: false } };
        writeStoredAdvice(requestLanguage, next);
        return next;
      });
    } catch (error) {
      if (!isCurrentRequest()) return;
      console.error('Error generating advice:', error);
      setAdvice(prev => ({
        ...prev,
        [block.id]: { text: '', error: true },
      }));
    } finally {
      if (isCurrentRequest()) {
        setLoadingIds(prev => {
          if (!prev[block.id]) return prev;
          const next = { ...prev };
          delete next[block.id];
          return next;
        });
      }
    }
  };

  const handleGoogleCalendar = (block: ScheduleBlock) => {
    const today = formatLocalDate().replace(/-/g, '');
    
    const start = `${today}T${block.startTime.replace(':', '')}00`;
    const end = `${today}T${block.endTime.replace(':', '')}00`;
    
    const url = new URL('https://calendar.google.com/calendar/render');
    url.searchParams.append('action', 'TEMPLATE');
    url.searchParams.append('text', `CareerTrack: ${block.title}`);
    url.searchParams.append('details', `${block.description}\n\nCategory: ${t.categories[block.category]}`);
    url.searchParams.append('dates', `${start}/${end}`);
    
    window.open(url.toString(), '_blank');
  };

  const handleExportCalendar = () => {
    let icsContent = `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//CareerTrack//Scheduler//${language.toUpperCase()}\n`;
    
    const localDate = formatLocalDate();
    const today = localDate.replace(/-/g, '');
    
    schedule.forEach(block => {
      const start = `${today}T${block.startTime.replace(':', '')}00`;
      const end = `${today}T${block.endTime.replace(':', '')}00`;
      
      icsContent += "BEGIN:VEVENT\n";
      icsContent += `SUMMARY:CareerTrack: ${block.title}\n`;
      icsContent += `DTSTART:${start}\n`;
      icsContent += `DTEND:${end}\n`;
      icsContent += `DESCRIPTION:${block.description} (${t.categories[block.category]})\n`;
      icsContent += "END:VEVENT\n";
    });
    
    icsContent += "END:VCALENDAR";

    downloadFile(icsContent, `career_track_${localDate}.ics`, 'text/calendar;charset=utf-8');
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white">{t.schedule.title}</h1>
          <p className="text-gray-600 dark:text-gray-400 text-sm">{t.schedule.subtitle}</p>
        </div>
        <button
          onClick={handleExportCalendar}
          className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-gray-300 rounded-lg hover:border-primary/50 dark:hover:border-primary/50 transition-colors text-sm font-medium"
        >
          <Download className="w-4 h-4" />
          {t.schedule.export}
        </button>
      </div>

      {/* Schedule cards */}
      <div className="space-y-3">
        {schedule.map((block) => (
          <div key={block.id} className="bg-white dark:bg-slate-800 rounded-lg border border-gray-200 dark:border-slate-700 p-5 hover:shadow-sm transition-shadow">
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
              <div className="flex-1">
                <div className="flex items-center gap-2 mb-2">
                  <span className="text-xs text-gray-500 dark:text-gray-400">
                    {block.startTime} - {block.endTime}
                  </span>
                  <span className={`text-xs px-2 py-1 rounded-full border ${
                      block.category === 'Break' ? 'bg-green-50 dark:bg-green-900/30 border-green-200 dark:border-green-800 text-green-700 dark:text-green-300' :
                      block.category === 'Deep Work' ? 'bg-orange-50 dark:bg-orange-900/30 border-orange-200 dark:border-orange-800 text-orange-700 dark:text-orange-300' :
                      'bg-primary/10 dark:bg-primary/20 border-primary/30 dark:border-blue-400/30 text-primary dark:text-blue-400'
                    }`}>
                    {t.categories[block.category]}
                  </span>
                </div>

                <h2 className="text-lg font-semibold text-gray-800 dark:text-white mb-1 flex items-center gap-2">
                  <CategoryIcon category={block.category} />
                  {block.title}
                </h2>
                <p className="text-gray-600 dark:text-gray-400 text-sm leading-relaxed max-w-prose">{block.description}</p>

                {advice[block.id] && advice[block.id].error && (
                  <div
                    role="alert"
                    className="mt-4 p-4 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-900/50 animate-fadeIn"
                  >
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <h3 className="text-sm font-bold text-red-700 dark:text-red-300 flex items-center gap-2">
                        <Sparkles className="w-3 h-3" /> {t.schedule.coachAdvice}
                      </h3>
                      <button
                        type="button"
                        onClick={() => handleDismissAdvice(block.id)}
                        aria-label={t.schedule.dismissAdvice}
                        title={t.schedule.dismissAdvice}
                        className="p-1 -m-1 rounded-md text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="text-sm text-red-700 dark:text-red-300 whitespace-pre-wrap leading-relaxed">
                      {t.schedule.coachAdviceFailed}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleGetAdvice(block)}
                      disabled={Boolean(loadingIds[block.id])}
                      className="mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 text-sm font-medium hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {t.schedule.coachAdviceErrorRetry}
                    </button>
                  </div>
                )}

                {advice[block.id] && !advice[block.id].error && (
                  <div className="mt-4 p-4 bg-primary/5 dark:bg-primary/10 rounded-lg border border-primary/20 dark:border-primary/30 animate-fadeIn">
                    <div className="flex items-start justify-between gap-2 mb-2">
                      <h3 className="text-sm font-bold text-primary dark:text-blue-400 flex items-center gap-2">
                        <Sparkles className="w-3 h-3" /> {t.schedule.coachAdvice}
                      </h3>
                      <button
                        type="button"
                        onClick={() => handleDismissAdvice(block.id)}
                        aria-label={t.schedule.dismissAdvice}
                        title={t.schedule.dismissAdvice}
                        className="p-1 -m-1 rounded-md text-gray-600 dark:text-gray-300 hover:text-gray-800 dark:hover:text-white hover:bg-primary/10 dark:hover:bg-primary/20 transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                    <div className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap leading-relaxed">
                      {advice[block.id].text}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex flex-row md:flex-col gap-2 shrink-0 md:self-start mt-2 md:mt-0">
                <button
                  onClick={() => handleGoogleCalendar(block)}
                  className="flex items-center justify-center gap-2 px-3 py-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 text-gray-600 dark:text-gray-300 rounded-md text-sm font-medium hover:text-primary dark:hover:text-blue-400 hover:border-primary/30 dark:hover:border-blue-400/50 transition-colors w-full md:w-auto"
                  title={t.schedule.addToCal}
                >
                  <CalendarPlus className="w-4 h-4" />
                  <span className="md:hidden lg:inline">{t.schedule.addToCal}</span>
                </button>

                {block.category !== 'Break' && (
                  <button
                    onClick={() => handleGetAdvice(block)}
                    disabled={Boolean(loadingIds[block.id])}
                    // The visible label is hidden at the md breakpoint (md:hidden lg:inline);
                    // the explicit name keeps the action accessible and role-findable at tablet widths.
                    aria-label={t.schedule.getFocus}
                    className="flex items-center justify-center gap-2 px-3 py-2 bg-white dark:bg-slate-800 border border-primary/40 dark:border-blue-400/40 text-primary dark:text-blue-400 rounded-md text-sm font-medium hover:bg-primary/10 dark:hover:bg-primary/20 transition-colors disabled:opacity-50 w-full md:w-auto"
                  >
                    {loadingIds[block.id] ? (
                      <span className="animate-pulse">{t.schedule.thinking}</span>
                    ) : (
                      <>
                        <Sparkles className="w-4 h-4" />
                        <span className="md:hidden lg:inline">{t.schedule.getFocus}</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
