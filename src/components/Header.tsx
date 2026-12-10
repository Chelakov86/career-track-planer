import React from 'react';
import { Menu, X } from 'lucide-react';
import { ThemeSelector } from './ThemeSelector';
import { TRANSLATIONS } from '../constants';
import { Language } from '../types';

interface HeaderProps {
    language: Language;
    setLanguage: (lang: Language) => void;
    mobileMenuOpen: boolean;
    setMobileMenuOpen: (open: boolean) => void;
}

export const Header: React.FC<HeaderProps> = ({
    language,
    setLanguage,
    mobileMenuOpen,
    setMobileMenuOpen
}) => {
    const t = TRANSLATIONS[language];

    return (
        <header
            className="md:hidden bg-white dark:bg-slate-900 border-b border-gray-200 dark:border-slate-800 px-4 pb-4 flex justify-between items-center sticky top-0 z-[35]"
            style={{ paddingTop: 'max(1rem, env(safe-area-inset-top))' }}
        >
            <div className="flex items-center gap-2">
                <img src="/favicon.svg?v=2" alt="" width={32} height={32} className="w-8 h-8 shrink-0 rounded-lg" />
                <span className="font-bold text-gray-800 dark:text-white">CareerTrack</span>
            </div>
            <div className="flex items-center gap-2">
                <ThemeSelector language={language} />
                <button
                    type="button"
                    onClick={() => setLanguage(language === 'en' ? 'de' : 'en')}
                    aria-label={`${t.nav.language}: ${language.toUpperCase()}`}
                    className="text-xs font-semibold bg-gray-100 dark:bg-slate-800 px-2 py-1 rounded text-gray-600 dark:text-gray-300 uppercase"
                >
                    {language}
                </button>
                <button
                    type="button"
                    onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                    aria-label={mobileMenuOpen ? t.nav.closeMenu : t.nav.openMenu}
                    aria-expanded={mobileMenuOpen}
                    aria-controls="app-sidebar"
                    className="text-gray-600 dark:text-gray-400 p-2 -m-2 rounded-lg hover:bg-gray-100 dark:hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900"
                >
                    {mobileMenuOpen ? <X /> : <Menu />}
                </button>
            </div>
        </header>
    );
};
