import React, { useEffect, useRef } from 'react';
import { Timer } from 'lucide-react';
import { Language } from '../types';
import { TRANSLATIONS } from '../constants';
import { useFocusTrap } from '../hooks/useFocusTrap';

interface FocusSwitchConfirmModalProps {
  language: Language;
  currentBlockTitle: string;
  targetBlockTitle: string;
  remainingDisplay: string;
  onConfirm: () => void;
  onCancel: () => void;
}

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50';

export const FocusSwitchConfirmModal: React.FC<FocusSwitchConfirmModalProps> = ({
  language,
  currentBlockTitle,
  targetBlockTitle,
  remainingDisplay,
  onConfirm,
  onCancel,
}) => {
  const t = TRANSLATIONS[language].schedule.focusTimer;
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  useFocusTrap(dialogRef, true, cancelButtonRef);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onCancel]);

  const description = t.switchMessage
    .replace('{currentTitle}', currentBlockTitle)
    .replace('{remaining}', remainingDisplay)
    .replace('{targetTitle}', targetBlockTitle);

  return (
    <div
      data-testid="focus-switch-backdrop"
      className="fixed inset-0 bg-black/20 dark:bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="focus-switch-modal-title"
        aria-describedby="focus-switch-modal-description"
        data-testid="focus-switch-dialog"
        className="bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-gray-200 dark:border-slate-700 max-w-md w-full p-6"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex flex-col items-center text-center gap-4">
          <div className="p-3 bg-primary/10 dark:bg-primary/20 rounded-full">
            <Timer className="w-7 h-7 text-primary dark:text-blue-400" aria-hidden="true" />
          </div>
          <div className="space-y-1.5">
            <h3
              id="focus-switch-modal-title"
              className="text-lg font-bold text-gray-900 dark:text-white"
            >
              {t.switchTitle}
            </h3>
            <p
              id="focus-switch-modal-description"
              className="text-sm text-gray-600 dark:text-slate-300 leading-relaxed [overflow-wrap:anywhere]"
            >
              {description}
            </p>
          </div>
          <div className="flex flex-col-reverse sm:flex-row gap-2.5 w-full mt-1">
            <button
              ref={cancelButtonRef}
              type="button"
              data-testid="focus-switch-cancel"
              onClick={onCancel}
              className={`flex-1 px-4 py-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-700 dark:text-slate-200 rounded-lg text-sm font-medium hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors ${FOCUS_RING}`}
            >
              {t.switchCancel}
            </button>
            <button
              type="button"
              data-testid="focus-switch-confirm"
              onClick={onConfirm}
              className={`flex-1 px-4 py-2 bg-primary text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition-colors shadow-sm ${FOCUS_RING}`}
            >
              {t.switchConfirm}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
