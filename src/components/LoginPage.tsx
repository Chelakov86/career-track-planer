import React from 'react';
import { Language } from '../types';
import { TRANSLATIONS } from '../constants';
import { useAuth } from '../contexts/AuthContext';

interface LoginPageProps {
  language: Language;
  setLanguage: (lang: Language) => void;
}

export const LoginPage: React.FC<LoginPageProps> = ({ language, setLanguage }) => {
  const { loginWithEmail, isLoading } = useAuth();
  const t = TRANSLATIONS[language];
  const [email, setEmail] = React.useState('');
  const [sent, setSent] = React.useState(false);
  const [loginError, setLoginError] = React.useState('');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email) return;
    setLoginError('');
    try {
      await loginWithEmail(email);
      setSent(true);
    } catch (error) {
      setLoginError(t.login.errorSendingLink);
    }
  };

  return (
    <main className="min-h-screen flex flex-col items-center justify-center bg-background-light dark:bg-background-dark p-4 transition-colors">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 rounded-lg shadow-sm p-8 border border-gray-200 dark:border-slate-800 animate-fadeIn transition-colors">
        <div className="flex flex-col items-center text-center mb-8">
          <img src="/favicon.svg?v=2" alt="CareerTrack" width={64} height={64} className="w-16 h-16 rounded-lg shadow-lg mb-4" />
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white mb-2">{t.login.title}</h1>
          <p className="text-gray-500 dark:text-gray-400">{t.login.subtitle}</p>
        </div>

        {sent ? (
          <div className="text-center p-4 bg-green-50 dark:bg-green-900/20 rounded-lg border border-green-200 dark:border-green-900">
            <h2 className="text-green-800 dark:text-green-200 font-semibold mb-2">{t.login.checkEmail}</h2>
            <p className="text-sm text-green-700 dark:text-green-300">
              {t.login.checkEmailMessage} <strong>{email}</strong>. {t.login.checkEmailAction}
            </p>
          </div>
        ) : (
          <form onSubmit={handleLogin} className="flex flex-col gap-4 w-full">
            <div>
              <label htmlFor="login-email" className="sr-only">
                {t.login.emailLabel}
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="email"
                placeholder={t.login.emailPlaceholder}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-3 rounded-lg border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-white placeholder:text-gray-500 dark:placeholder:text-slate-400 focus:ring-2 focus:ring-primary/50 outline-none transition-all"
                required
              />
            </div>
            {loginError && (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">{loginError}</p>
            )}
            <button
              type="submit"
              disabled={isLoading}
              className="w-full flex items-center justify-center gap-3 bg-primary hover:bg-blue-700 text-white px-6 py-3 rounded-lg transition-all shadow-md font-medium disabled:opacity-50"
            >
              {isLoading ? t.login.sending : t.login.sendMagicLink}
            </button>
            <p className="text-xs text-center text-gray-500 dark:text-slate-400">
              {t.login.securedBy}
            </p>
          </form>
        )}

        <div className="mt-8 flex items-center justify-center gap-2">
          <div className="text-xs text-gray-500 dark:text-slate-400 font-medium">{t.languageLabel}</div>
          <div className="flex bg-gray-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg p-0.5">
            <button
              onClick={() => setLanguage('en')}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${language === 'en' ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-gray-200'}`}
            >
              EN
            </button>
            <button
              onClick={() => setLanguage('de')}
              className={`px-3 py-1 text-xs font-semibold rounded-md transition-colors ${language === 'de' ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400' : 'text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-gray-200'}`}
            >
              DE
            </button>
          </div>
        </div>

        <div className="mt-8 text-center border-t border-gray-200 dark:border-slate-800 pt-6">
          <p className="text-xs text-gray-500 dark:text-slate-400">
            {t.login.footer}
          </p>
        </div>
      </div>
    </main>
  );
};
