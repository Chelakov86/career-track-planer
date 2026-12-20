import React, { useState, useEffect } from 'react';
import { Outlet } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import type { CompanyLogoSettingsProps } from './CompanyLogoSettings';
import { Language } from '../types';

const SIDEBAR_STORAGE_KEY = 'career_track_sidebar_collapsed';

interface LayoutProps {
    language: Language;
    setLanguage: (lang: Language) => void;
    companyLogoSettings: CompanyLogoSettingsProps;
}

export const Layout: React.FC<LayoutProps> = ({
    language,
    setLanguage,
    companyLogoSettings,
}) => {
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
        try {
            return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
        } catch {
            return false;
        }
    });

    useEffect(() => {
        try {
            localStorage.setItem(SIDEBAR_STORAGE_KEY, String(sidebarCollapsed));
        } catch {
            // The menu remains usable when browser storage is unavailable.
        }
    }, [sidebarCollapsed]);

    useEffect(() => {
        const media = window.matchMedia('(min-width: 768px)');
        const closeOnDesktop = () => {
            if (media.matches) setMobileMenuOpen(false);
        };
        media.addEventListener('change', closeOnDesktop);
        return () => media.removeEventListener('change', closeOnDesktop);
    }, []);

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && mobileMenuOpen) {
                setMobileMenuOpen(false);
            }
        };
        document.addEventListener('keydown', handleKeyDown);
        return () => document.removeEventListener('keydown', handleKeyDown);
    }, [mobileMenuOpen]);

    return (
        <div className="h-screen min-h-screen flex flex-col md:flex-row bg-[#f6f6f8] dark:bg-[#101622] transition-colors duration-200">
            <Header
                language={language}
                mobileMenuOpen={mobileMenuOpen}
                setMobileMenuOpen={setMobileMenuOpen}
            />

            <Sidebar
                language={language}
                setLanguage={setLanguage}
                mobileMenuOpen={mobileMenuOpen}
                closeMobileMenu={() => setMobileMenuOpen(false)}
                collapsed={sidebarCollapsed}
                toggleCollapsed={() => setSidebarCollapsed(value => !value)}
                companyLogoSettings={companyLogoSettings}
            />

            <main className="min-w-0 min-h-0 flex-1 overflow-y-auto h-[calc(100vh-64px)] md:h-screen p-4 md:p-6 lg:p-8 relative">
                <div className="max-w-[1920px] mx-auto h-full">
                    <Outlet />
                </div>
            </main>

            {/* Overlay for mobile menu */}
            {mobileMenuOpen && (
                <div
                    className="fixed inset-0 bg-black/50 dark:bg-black/80 z-40 md:hidden"
                    onClick={() => setMobileMenuOpen(false)}
                />
            )}
        </div>
    );
};
