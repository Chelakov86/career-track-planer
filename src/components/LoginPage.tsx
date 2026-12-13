import React, { useEffect, useId, useRef, useState } from 'react';
import { Language } from '../types';
import { TRANSLATIONS } from '../constants';
import { useAuth } from '../contexts/AuthContext';
import { ThemeSelector } from './ThemeSelector';
import {
  DEFAULT_RESEND_COOLDOWN_SECONDS,
  EmailCooldown,
  MagicLinkError,
  getActiveCooldownSeconds,
  normalizeEmail,
  parseMagicLinkError,
  splitByPlaceholder,
} from '../lib/magicLink';

interface LoginPageProps {
  language: Language;
  setLanguage: (lang: Language) => void;
}

type PendingFocusTarget = 'sent-heading' | 'email-input' | 'resend-button' | 'submit-button' | null;

const LANGUAGES: readonly Language[] = ['en', 'de'];

export const LoginPage: React.FC<LoginPageProps> = ({ language, setLanguage }) => {
  const { loginWithEmail, isSendingMagicLink } = useAuth();
  const t = TRANSLATIONS[language];
  const languageLabelId = useId();
  const formErrorId = useId();

  const [email, setEmail] = useState('');
  const [sentEmail, setSentEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [formError, setFormError] = useState<MagicLinkError | null>(null);
  const [sentError, setSentError] = useState<MagicLinkError | null>(null);
  const [resendFeedbackCount, setResendFeedbackCount] = useState(0);
  const [showResendFeedback, setShowResendFeedback] = useState(false);
  const [emailCooldown, setEmailCooldown] = useState<EmailCooldown | null>(null);
  const [providerCooldownUntil, setProviderCooldownUntil] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const inFlightRef = useRef(false);
  const emailInputRef = useRef<HTMLInputElement>(null);
  const submitButtonRef = useRef<HTMLButtonElement>(null);
  const sentHeadingRef = useRef<HTMLHeadingElement>(null);
  const resendButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<PendingFocusTarget>(null);

  const activeFormCooldown = getActiveCooldownSeconds({
    email,
    emailCooldown,
    providerCooldownUntil,
    nowMs,
  });

  const activeSentCooldown = getActiveCooldownSeconds({
    email: sentEmail,
    emailCooldown,
    providerCooldownUntil,
    nowMs,
  });

  const latestCooldownDeadline = Math.max(emailCooldown?.until ?? 0, providerCooldownUntil ?? 0);
  const hasRunningCooldown = latestCooldownDeadline > nowMs;

  useEffect(() => {
    if (!hasRunningCooldown) return;

    const syncClock = () => {
      const current = Date.now();
      setNowMs(current);
    };

    const intervalId = window.setInterval(syncClock, 250);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        syncClock();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [hasRunningCooldown]);

  useEffect(() => {
    if (emailCooldown && emailCooldown.until <= nowMs) {
      setEmailCooldown(null);
    }
    if (providerCooldownUntil !== null && providerCooldownUntil <= nowMs) {
      setProviderCooldownUntil(null);
    }
  }, [emailCooldown, providerCooldownUntil, nowMs]);

  useEffect(() => {
    if (formError?.kind === 'rate_limit' && activeFormCooldown === 0) {
      setFormError(null);
    }
  }, [formError, activeFormCooldown]);

  useEffect(() => {
    if (sentError?.kind === 'rate_limit' && activeSentCooldown === 0) {
      setSentError(null);
    }
  }, [sentError, activeSentCooldown]);

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;

    if (target === 'sent-heading' && sent) {
      sentHeadingRef.current?.focus();
      pendingFocusRef.current = null;
    } else if (target === 'email-input' && !sent && !isSendingMagicLink) {
      emailInputRef.current?.focus();
      pendingFocusRef.current = null;
    } else if (target === 'resend-button' && sent && !isSendingMagicLink && activeSentCooldown === 0) {
      resendButtonRef.current?.focus();
      pendingFocusRef.current = null;
    } else if (target === 'submit-button' && !sent && !isSendingMagicLink && activeFormCooldown === 0) {
      submitButtonRef.current?.focus();
      pendingFocusRef.current = null;
    }
  }, [sent, isSendingMagicLink, activeFormCooldown, activeSentCooldown, formError, sentError, resendFeedbackCount]);

  const formatErrorMessage = (error: MagicLinkError, genericMessage: string): string => {
    if (error.kind === 'rate_limit') {
      return t.login.rateLimitError.replace('{seconds}', String(error.retryAfterSeconds));
    }
    return genericMessage;
  };

  const applyProviderCooldown = (retryAfterSeconds: number) => {
    const now = Date.now();
    const until = now + retryAfterSeconds * 1000;
    setProviderCooldownUntil((prev) => (prev !== null && prev > until ? prev : until));
    setNowMs(now);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || isSendingMagicLink || inFlightRef.current) return;

    const currentCooldown = getActiveCooldownSeconds({
      email: trimmedEmail,
      emailCooldown,
      providerCooldownUntil,
      nowMs: Date.now(),
    });
    if (currentCooldown > 0) return;

    inFlightRef.current = true;
    setFormError(null);
    try {
      await loginWithEmail(trimmedEmail);
      const now = Date.now();
      setEmail(trimmedEmail);
      setSentEmail(trimmedEmail);
      setSent(true);
      setSentError(null);
      setShowResendFeedback(false);
      setEmailCooldown({
        email: normalizeEmail(trimmedEmail),
        until: now + DEFAULT_RESEND_COOLDOWN_SECONDS * 1000,
      });
      setNowMs(now);
      pendingFocusRef.current = 'sent-heading';
    } catch (error) {
      const parsed = parseMagicLinkError(error);
      setFormError(parsed);
      if (parsed.kind === 'rate_limit') {
        applyProviderCooldown(parsed.retryAfterSeconds);
        pendingFocusRef.current = 'email-input';
      } else {
        pendingFocusRef.current = 'submit-button';
      }
    } finally {
      inFlightRef.current = false;
    }
  };

  const handleResend = async () => {
    if (!sentEmail || isSendingMagicLink || inFlightRef.current) return;

    const currentCooldown = getActiveCooldownSeconds({
      email: sentEmail,
      emailCooldown,
      providerCooldownUntil,
      nowMs: Date.now(),
    });
    if (currentCooldown > 0) return;

    inFlightRef.current = true;
    setSentError(null);
    setShowResendFeedback(false);
    try {
      await loginWithEmail(sentEmail);
      const now = Date.now();
      setEmailCooldown({
        email: normalizeEmail(sentEmail),
        until: now + DEFAULT_RESEND_COOLDOWN_SECONDS * 1000,
      });
      setNowMs(now);
      setShowResendFeedback(true);
      setResendFeedbackCount((count) => count + 1);
      pendingFocusRef.current = 'sent-heading';
    } catch (error) {
      const parsed = parseMagicLinkError(error);
      setSentError(parsed);
      if (parsed.kind === 'rate_limit') {
        applyProviderCooldown(parsed.retryAfterSeconds);
        pendingFocusRef.current = 'sent-heading';
      } else {
        pendingFocusRef.current = 'resend-button';
      }
    } finally {
      inFlightRef.current = false;
    }
  };

  const handleUseDifferentEmail = () => {
    if (isSendingMagicLink || inFlightRef.current) return;
    setEmail(sentEmail);
    setSent(false);
    setFormError(null);
    setSentError(null);
    setShowResendFeedback(false);
    pendingFocusRef.current = 'email-input';
  };

  const [checkEmailBefore, checkEmailAfter] = splitByPlaceholder(
    t.login.checkEmailDescription,
    '{email}'
  );

  const submitLabel = isSendingMagicLink
    ? t.login.sending
    : activeFormCooldown > 0
      ? t.login.sendMagicLinkCooldown.replace('{seconds}', String(activeFormCooldown))
      : t.login.sendMagicLink;

  const resendLabel = isSendingMagicLink
    ? t.login.sending
    : activeSentCooldown > 0
      ? t.login.resendCooldown.replace('{seconds}', String(activeSentCooldown))
      : sentError
        ? t.login.retryResend
        : t.login.resendLink;

  return (
    <main className="min-h-screen flex flex-col items-center justify-center bg-background-light dark:bg-background-dark p-4 transition-colors">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-lg shadow-sm p-6 sm:p-8 border border-gray-200 dark:border-slate-700 animate-fadeIn transition-colors">
        <div className="flex flex-col items-center text-center mb-8">
          <img
            src="/favicon.svg?v=2"
            alt="CareerTrack"
            width={64}
            height={64}
            className="w-16 h-16 rounded-lg shadow-sm mb-4"
          />
          <h1 className="text-2xl font-bold leading-tight text-gray-900 dark:text-white mb-2">
            {t.login.title}
          </h1>
          <p className="text-sm text-gray-500 dark:text-slate-400">{t.login.subtitle}</p>
        </div>

        {sent ? (
          <div className="flex flex-col gap-4 w-full">
            <div className="text-center p-4 bg-emerald-50 dark:bg-emerald-900/20 rounded-lg border border-emerald-200 dark:border-emerald-900/60">
              <h2
                ref={sentHeadingRef}
                tabIndex={-1}
                className="text-sm font-bold text-emerald-800 dark:text-emerald-200 mb-1.5 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                {t.login.checkEmail}
              </h2>
              <p className="text-sm text-emerald-700 dark:text-emerald-300 break-words">
                {checkEmailBefore}
                <strong className="font-semibold text-emerald-900 dark:text-emerald-100 break-all">
                  {sentEmail}
                </strong>
                {checkEmailAfter}
              </p>
            </div>

            <div role="status" aria-live="polite" aria-atomic="true" className={showResendFeedback ? '' : 'sr-only'}>
              {showResendFeedback && (
                <p
                  key={resendFeedbackCount}
                  className="rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-900/20 px-3 py-2 text-center text-xs font-medium text-emerald-700 dark:text-emerald-300"
                >
                  {t.login.resendSuccess}
                </p>
              )}
            </div>

            {sentError && (
              <p
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-sm text-red-700 dark:text-red-300"
              >
                {formatErrorMessage(sentError, t.login.errorResendingLink)}
              </p>
            )}

            <div className="flex flex-col gap-2">
              <button
                ref={resendButtonRef}
                type="button"
                onClick={handleResend}
                disabled={isSendingMagicLink || activeSentCooldown > 0}
                aria-busy={isSendingMagicLink || undefined}
                className="w-full flex items-center justify-center gap-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 hover:bg-gray-50 dark:hover:bg-slate-700/70 text-gray-900 dark:text-white text-sm px-4 py-2.5 rounded-lg transition-colors shadow-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {resendLabel}
              </button>

              <button
                type="button"
                onClick={handleUseDifferentEmail}
                disabled={isSendingMagicLink}
                className="w-full flex items-center justify-center px-4 py-2 text-sm font-medium rounded-lg text-primary dark:text-blue-400 hover:bg-primary/5 dark:hover:bg-primary/10 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t.login.useDifferentEmail}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleLogin} className="flex flex-col gap-4 w-full">
            <div>
              <label htmlFor="login-email" className="sr-only">
                {t.login.emailLabel}
              </label>
              <input
                ref={emailInputRef}
                id="login-email"
                type="email"
                autoComplete="email"
                placeholder={t.login.emailPlaceholder}
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (formError?.kind === 'generic') {
                    setFormError(null);
                  }
                }}
                aria-invalid={formError ? true : undefined}
                aria-describedby={formError ? formErrorId : undefined}
                disabled={isSendingMagicLink}
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-white placeholder:text-gray-500 dark:placeholder:text-slate-400 focus:border-transparent focus:ring-2 focus:ring-primary/50 outline-none transition-all disabled:opacity-60"
                required
              />
            </div>

            {formError && (
              <p
                id={formErrorId}
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-sm text-red-700 dark:text-red-300"
              >
                {formatErrorMessage(formError, t.login.errorSendingLink)}
              </p>
            )}

            <button
              ref={submitButtonRef}
              type="submit"
              disabled={isSendingMagicLink || activeFormCooldown > 0}
              aria-busy={isSendingMagicLink || undefined}
              className="w-full flex items-center justify-center gap-2 bg-primary hover:bg-blue-700 text-white text-sm px-4 py-2.5 rounded-lg transition-all shadow-sm enabled:hover:shadow-md font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {submitLabel}
            </button>
          </form>
        )}

        <div className="mt-6 pt-5 border-t border-gray-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <ThemeSelector language={language} placement="top" />
            <span className="text-xs font-medium text-gray-500 dark:text-slate-400">
              {t.themeLabel}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span
              id={languageLabelId}
              className="text-xs font-medium text-gray-500 dark:text-slate-400"
            >
              {t.languageLabel}
            </span>
            <div
              role="group"
              aria-labelledby={languageLabelId}
              className="flex bg-gray-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg p-0.5"
            >
              {LANGUAGES.map((lang) => (
                <button
                  key={lang}
                  type="button"
                  onClick={() => setLanguage(lang)}
                  aria-pressed={language === lang}
                  className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                    language === lang
                      ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400'
                      : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-gray-200'
                  }`}
                >
                  {lang.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="mt-5 pt-4 border-t border-gray-100 dark:border-slate-800 text-center">
          <p className="text-xs text-gray-500 dark:text-slate-400">
            {t.login.securedBy}
          </p>
        </div>
      </div>
    </main>
  );
};
