import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { generateIntegrationToken, hashIntegrationToken } from '../lib/integrationToken';
import {
  IntegrationAuditAction,
  IntegrationAuditEntry,
  IntegrationScope,
  IntegrationToken
} from '../types';

// Supabase boundary for the Integration page: token CRUD and the audit log.
// Database rows are snake_case; everything this hook exposes is camelCase,
// and components never touch Supabase or database field names directly.
// Only the SHA-256 hash of a token is stored; the plaintext is kept in
// `createdToken` state just long enough to show it to the user once.

interface DbIntegrationToken {
  id: string;
  name: string;
  scopes: IntegrationScope[];
  expires_at: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

interface DbIntegrationAuditEntry {
  id: string;
  token_name: string;
  action: IntegrationAuditAction;
  job_id: string | null;
  details: IntegrationAuditEntry['details'] | null;
  created_at: string;
}

export interface CreateIntegrationTokenInput {
  name: string;
  scopes: IntegrationScope[];
  /** Days until the token expires, or null for no expiry. */
  expiresInDays: number | null;
}

/** Which action failed; the component maps this to localized copy. */
export type IntegrationActionError = 'create' | 'revoke' | null;

const TOKEN_COLUMNS = 'id, name, scopes, expires_at, created_at, last_used_at, revoked_at';
const AUDIT_COLUMNS = 'id, token_name, action, job_id, details, created_at';

const mapToken = (row: DbIntegrationToken): IntegrationToken => ({
  id: row.id,
  name: row.name,
  scopes: row.scopes,
  expiresAt: row.expires_at,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  revokedAt: row.revoked_at
});

const mapAuditEntry = (row: DbIntegrationAuditEntry): IntegrationAuditEntry => ({
  id: row.id,
  tokenName: row.token_name,
  action: row.action,
  jobId: row.job_id,
  details: row.details ?? {},
  createdAt: row.created_at
});

export const useIntegrationTokens = (userId: string) => {
  const [tokens, setTokens] = useState<IntegrationToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [auditEntries, setAuditEntries] = useState<IntegrationAuditEntry[]>([]);
  const [auditLoadFailed, setAuditLoadFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<IntegrationActionError>(null);
  const [createdToken, setCreatedToken] = useState<string | null>(null);

  const userIdRef = useRef(userId);
  const tokenRequestRef = useRef(0);
  const auditRequestRef = useRef(0);

  const loadTokens = useCallback(async () => {
    const requestId = ++tokenRequestRef.current;
    setLoading(true);
    const { data, error } = await supabase
      .from('integration_tokens')
      .select(TOKEN_COLUMNS)
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (tokenRequestRef.current !== requestId || userIdRef.current !== userId) return;
    if (error) {
      console.error('Error loading integration tokens:', error);
      setLoadFailed(true);
    } else {
      setLoadFailed(false);
      setTokens(((data ?? []) as DbIntegrationToken[]).map(mapToken));
    }
    setLoading(false);
  }, [userId]);

  const loadAuditEntries = useCallback(async () => {
    const requestId = ++auditRequestRef.current;
    const { data, error } = await supabase
      .from('integration_audit_log')
      .select(AUDIT_COLUMNS)
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(20);
    if (auditRequestRef.current !== requestId || userIdRef.current !== userId) return;
    if (error) {
      console.error('Error loading integration audit log:', error);
      setAuditLoadFailed(true);
    } else {
      setAuditLoadFailed(false);
      setAuditEntries(((data ?? []) as DbIntegrationAuditEntry[]).map(mapAuditEntry));
    }
  }, [userId]);

  useEffect(() => {
    // Never show the previous user's tokens, audit entries, or a freshly
    // created plaintext token after an account switch.
    userIdRef.current = userId;
    setTokens([]);
    setAuditEntries([]);
    setCreatedToken(null);
    setActionError(null);
    void loadTokens();
    void loadAuditEntries();
  }, [userId, loadTokens, loadAuditEntries]);

  /** Returns true when the token was created (plaintext in `createdToken`). */
  const createToken = useCallback(async (
    input: CreateIntegrationTokenInput
  ): Promise<boolean> => {
    if (creating) return false;
    setCreating(true);
    setActionError(null);
    try {
      const plaintext = generateIntegrationToken();
      const tokenHash = await hashIntegrationToken(plaintext);
      const expiresAt = input.expiresInDays === null
        ? null
        : new Date(Date.now() + input.expiresInDays * 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from('integration_tokens')
        .insert({
          user_id: userId,
          name: input.name,
          token_hash: tokenHash,
          scopes: input.scopes,
          expires_at: expiresAt
        })
        .select(TOKEN_COLUMNS)
        .single();
      if (error) throw error;
      if (userIdRef.current !== userId) return false;
      setTokens(prev => [mapToken(data as DbIntegrationToken), ...prev]);
      setCreatedToken(plaintext);
      return true;
    } catch (error) {
      console.error('Error creating integration token:', error);
      if (userIdRef.current === userId) setActionError('create');
      return false;
    } finally {
      setCreating(false);
    }
  }, [creating, userId]);

  const revokeToken = useCallback(async (tokenId: string): Promise<boolean> => {
    setActionError(null);
    const revokedAt = new Date().toISOString();
    const { error } = await supabase
      .from('integration_tokens')
      .update({ revoked_at: revokedAt })
      .eq('id', tokenId)
      .eq('user_id', userId);
    if (error) {
      console.error('Error revoking integration token:', error);
      if (userIdRef.current === userId) setActionError('revoke');
      return false;
    }
    if (userIdRef.current === userId) {
      setTokens(prev => prev.map(item =>
        item.id === tokenId ? { ...item, revokedAt } : item));
    }
    return true;
  }, [userId]);

  const dismissCreatedToken = useCallback(() => setCreatedToken(null), []);

  return {
    tokens,
    loading,
    loadFailed,
    reloadTokens: loadTokens,
    auditEntries,
    auditLoadFailed,
    creating,
    actionError,
    createdToken,
    dismissCreatedToken,
    createToken,
    revokeToken
  };
};
