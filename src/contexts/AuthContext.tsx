import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { User } from '../types';
import { supabase } from '../lib/supabase';
import { getGoogleCalendarProviderToken, requestGoogleCalendarAccess } from '../lib/googleCalendarAuth';

interface AuthContextType {
  user: User | null;
  loginWithGoogle: () => Promise<void>;
  loginWithEmail: (email: string) => Promise<void>;
  getGoogleCalendarProviderToken: () => Promise<string | null>;
  requestGoogleCalendarAccess: () => Promise<void>;
  logout: () => Promise<void>;
  isLoading: boolean;
  isSendingMagicLink: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const mapSupabaseUserToUser = (supabaseUser: any): User => ({
  id: supabaseUser.id,
  name: supabaseUser.user_metadata?.full_name || supabaseUser.email?.split('@')[0] || 'User',
  email: supabaseUser.email || '',
  avatar: supabaseUser.user_metadata?.avatar_url || supabaseUser.user_metadata?.picture || `https://api.dicebear.com/7.x/avataaars/svg?seed=${supabaseUser.id}`,
});

const areUsersEqual = (a: User | null, b: User | null): boolean => {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.email === b.email &&
    a.avatar === b.avatar
  );
};

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSendingMagicLink, setIsSendingMagicLink] = useState(false);
  const magicLinkRequestRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    let isActive = true;

    // onAuthStateChange always emits INITIAL_SESSION after client initialization,
    // so subscribing once avoids the duplicate user emission from getSession().
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!isActive) return;

      const nextUser = session?.user ? mapSupabaseUserToUser(session.user) : null;
      setUser((prevUser) => (areUsersEqual(prevUser, nextUser) ? prevUser : nextUser));
      setIsLoading(false);
    });

    return () => {
      isActive = false;
      subscription.unsubscribe();
    };
  }, []);

  const loginWithGoogle = async () => {
    try {
      const { error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          queryParams: {
            access_type: 'offline',
            prompt: 'consent',
          },
        },
      });
      if (error) throw error;
    } catch (error) {
      console.error("Error logging in with Google:", error);
      throw error;
    }
  };

  const loginWithEmail = useCallback(async (email: string) => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) return;
    if (magicLinkRequestRef.current) {
      return magicLinkRequestRef.current;
    }

    setIsSendingMagicLink(true);
    const request = (async () => {
      try {
        const { error } = await supabase.auth.signInWithOtp({
          email: trimmedEmail,
          options: {
            emailRedirectTo: import.meta.env.VITE_SITE_URL || window.location.origin,
          },
        });
        if (error) throw error;
      } catch (error) {
        console.error("Error sending magic link:", error);
        throw error;
      } finally {
        magicLinkRequestRef.current = null;
        setIsSendingMagicLink(false);
      }
    })();

    magicLinkRequestRef.current = request;
    return request;
  }, []);

  const logout = async () => {
    await supabase.auth.signOut();
    setUser(null);
    localStorage.removeItem('career_track_jobs');
  };

  return (
    <AuthContext.Provider value={{
      user,
      loginWithGoogle,
      loginWithEmail,
      getGoogleCalendarProviderToken,
      requestGoogleCalendarAccess: () => requestGoogleCalendarAccess(user),
      logout,
      isLoading,
      isSendingMagicLink
    }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
