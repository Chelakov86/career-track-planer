import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, History, KeyRound, Plug, ShieldAlert, Trash2 } from 'lucide-react';
import { TRANSLATIONS } from '../constants';
import { supabase } from '../lib/supabase';
import { generateIntegrationToken, hashIntegrationToken } from '../lib/integrationToken';
import { formatLocalizedDateTime } from '../lib/date';
import {
  IntegrationAuditAction,
  IntegrationAuditEntry,
  IntegrationScope,
  IntegrationToken,
  Language
} from '../types';

interface IntegrationViewProps {
  language: Language;
  userId: string;
}

const ALL_SCOPES: IntegrationScope[] = [
  'jobs:read',
  'jobs:create',
  'jobs:update-status',
  'jobs:update-notes',
  'interviews:read'
];

const TOKEN_COLUMNS = 'id, name, scopes, expires_at, created_at, last_used_at, revoked_at';

const mapToken = (row: any): IntegrationToken => ({
  id: row.id,
  name: row.name,
  scopes: row.scopes as IntegrationScope[],
  expiresAt: row.expires_at,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
  revokedAt: row.revoked_at
});

const mapAuditEntry = (row: any): IntegrationAuditEntry => ({
  id: row.id,
  tokenName: row.token_name,
  action: row.action as IntegrationAuditAction,
  jobId: row.job_id,
  details: row.details ?? {},
  createdAt: row.created_at
});

const isExpired = (token: IntegrationToken): boolean =>
  Boolean(token.expiresAt) && Date.parse(token.expiresAt as string) <= Date.now();

const cardClass = 'rounded-xl border border-gray-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 md:p-6 shadow-sm';
const inputClass = 'w-full min-h-11 rounded-lg border border-gray-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-2 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50';
const primaryButtonClass = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50';
const chipClass = (selected: boolean) =>
  `min-h-11 rounded-lg border px-4 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${selected
    ? 'border-primary bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400'
    : 'border-gray-300 dark:border-slate-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-slate-800'}`;

export const IntegrationView: React.FC<IntegrationViewProps> = ({ language, userId }) => {
  const t = TRANSLATIONS[language].integration;
  const [tokens, setTokens] = useState<IntegrationToken[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [auditEntries, setAuditEntries] = useState<IntegrationAuditEntry[]>([]);
  const [auditLoadFailed, setAuditLoadFailed] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<IntegrationScope[]>(['jobs:read', 'interviews:read']);
  const [expiryDays, setExpiryDays] = useState('90');
  const [creating, setCreating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const endpoint = `${window.location.origin}/api/integration/jobs`;

  const scopeLabels: Record<IntegrationScope, string> = {
    'jobs:read': t.scopeJobsRead,
    'jobs:create': t.scopeJobsCreate,
    'jobs:update-status': t.scopeJobsUpdateStatus,
    'jobs:update-notes': t.scopeJobsUpdateNotes,
    'interviews:read': t.scopeInterviewsRead
  };

  const presets: { label: string; scopes: IntegrationScope[] }[] = [
    { label: t.presetReadOnly, scopes: ['jobs:read', 'interviews:read'] },
    { label: t.presetResearch, scopes: ['jobs:read', 'jobs:create', 'interviews:read'] },
    { label: t.presetFull, scopes: ALL_SCOPES }
  ];

  const auditActionLabels: Record<IntegrationAuditAction, string> = {
    'job.created': t.auditActionJobCreated,
    'job.deduplicated': t.auditActionJobDeduplicated,
    'job.status_updated': t.auditActionJobStatusUpdated,
    'job.notes_updated': t.auditActionJobNotesUpdated,
    'job.updated': t.auditActionJobUpdated
  };

  const loadTokens = useCallback(async () => {
    setLoading(true);
    const { data, error } = await supabase
      .from('integration_tokens')
      .select(TOKEN_COLUMNS)
      .eq('user_id', userId)
      .order('created_at', { ascending: false });
    if (error) {
      console.error('Error loading integration tokens:', error);
      setLoadFailed(true);
    } else {
      setLoadFailed(false);
      setTokens((data ?? []).map(mapToken));
    }
    setLoading(false);
  }, [userId]);

  const loadAuditEntries = useCallback(async () => {
    const { data, error } = await supabase
      .from('integration_audit_log')
      .select('id, token_name, action, job_id, details, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(20);
    if (error) {
      console.error('Error loading integration audit log:', error);
      setAuditLoadFailed(true);
    } else {
      setAuditLoadFailed(false);
      setAuditEntries((data ?? []).map(mapAuditEntry));
    }
  }, [userId]);

  useEffect(() => {
    void loadTokens();
    void loadAuditEntries();
  }, [loadTokens, loadAuditEntries]);

  const toggleScope = (scope: IntegrationScope) => {
    setScopes(prev => prev.includes(scope)
      ? prev.filter(item => item !== scope)
      : ALL_SCOPES.filter(item => item === scope || prev.includes(item)));
  };

  const createToken = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName || creating || scopes.length === 0) return;
    setCreating(true);
    setActionError(null);
    setCopied(false);
    try {
      const plaintext = generateIntegrationToken();
      const tokenHash = await hashIntegrationToken(plaintext);
      const expiresAt = expiryDays === 'never'
        ? null
        : new Date(Date.now() + Number(expiryDays) * 24 * 60 * 60 * 1000).toISOString();
      const { data, error } = await supabase
        .from('integration_tokens')
        .insert({
          user_id: userId,
          name: trimmedName,
          token_hash: tokenHash,
          scopes,
          expires_at: expiresAt
        })
        .select(TOKEN_COLUMNS)
        .single();
      if (error) throw error;
      setTokens(prev => [mapToken(data), ...prev]);
      setCreatedToken(plaintext);
      setName('');
    } catch (error) {
      console.error('Error creating integration token:', error);
      setActionError(t.createError);
    } finally {
      setCreating(false);
    }
  };

  const copyCreatedToken = async () => {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const revokeToken = async (token: IntegrationToken) => {
    if (!window.confirm(t.revokeConfirm)) return;
    setActionError(null);
    const revokedAt = new Date().toISOString();
    const { error } = await supabase
      .from('integration_tokens')
      .update({ revoked_at: revokedAt })
      .eq('id', token.id)
      .eq('user_id', userId);
    if (error) {
      console.error('Error revoking integration token:', error);
      setActionError(t.revokeError);
      return;
    }
    setTokens(prev => prev.map(item =>
      item.id === token.id ? { ...item, revokedAt } : item));
  };

  const auditEntryText = (entry: IntegrationAuditEntry): string => {
    const job = [entry.details.company, entry.details.position]
      .filter(Boolean)
      .join(' · ');
    const statusChange = entry.details.fromStatus && entry.details.toStatus
      ? ` (${entry.details.fromStatus} → ${entry.details.toStatus})`
      : '';
    return `${entry.tokenName} ${auditActionLabels[entry.action]} ${job}${statusChange}`.trim();
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 md:space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-gray-900 dark:text-white md:text-2xl">
          <Plug aria-hidden="true" className="h-6 w-6 text-primary" />
          {t.title}
        </h1>
        <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">{t.subtitle}</p>
      </div>

      <section className={cardClass}>
        <h2 className="text-sm font-semibold text-gray-900 dark:text-white">{t.endpointLabel}</h2>
        <code className="mt-2 block break-all rounded-lg bg-gray-50 dark:bg-slate-800 px-3 py-2 text-sm text-gray-800 dark:text-gray-200">
          {endpoint}
        </code>
        <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">{t.usageHint}</p>
      </section>

      {createdToken && (
        <section className="rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 p-4 md:p-6 shadow-sm" role="alert">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
            <ShieldAlert aria-hidden="true" className="h-5 w-5" />
            {t.createdTitle}
          </h2>
          <p className="mt-1 text-sm text-amber-800 dark:text-amber-300">{t.createdWarning}</p>
          <code className="mt-3 block break-all rounded-lg bg-white dark:bg-slate-900 px-3 py-2 text-sm text-gray-900 dark:text-white">
            {createdToken}
          </code>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={copyCreatedToken} className={primaryButtonClass}>
              {copied
                ? <Check aria-hidden="true" className="h-4 w-4" />
                : <Copy aria-hidden="true" className="h-4 w-4" />}
              {copied ? t.copied : t.copyButton}
            </button>
            <button
              type="button"
              onClick={() => setCreatedToken(null)}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-gray-300 dark:border-slate-700 px-4 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              {t.dismissCreated}
            </button>
          </div>
        </section>
      )}

      <section className={cardClass}>
        <h2 className="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-white">
          <KeyRound aria-hidden="true" className="h-5 w-5 text-primary" />
          {t.createTitle}
        </h2>
        <form onSubmit={createToken} className="mt-4 space-y-4">
          <div>
            <label htmlFor="integration-token-name" className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
              {t.nameLabel}
            </label>
            <input
              id="integration-token-name"
              value={name}
              onChange={event => setName(event.target.value)}
              placeholder={t.namePlaceholder}
              maxLength={80}
              required
              className={inputClass}
            />
          </div>
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-gray-700 dark:text-gray-300">{t.scopeLabel}</legend>
            <div className="flex flex-wrap gap-2">
              {presets.map(preset => (
                <button
                  key={preset.label}
                  type="button"
                  aria-pressed={preset.scopes.length === scopes.length
                    && preset.scopes.every(scope => scopes.includes(scope))}
                  onClick={() => setScopes(preset.scopes)}
                  className={chipClass(preset.scopes.length === scopes.length
                    && preset.scopes.every(scope => scopes.includes(scope)))}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="mt-3 space-y-1">
              {ALL_SCOPES.map(scope => (
                <label
                  key={scope}
                  className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 py-1 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-800"
                >
                  <input
                    type="checkbox"
                    checked={scopes.includes(scope)}
                    onChange={() => toggleScope(scope)}
                    className="h-4 w-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  />
                  <span className="flex-1">{scopeLabels[scope]}</span>
                  <code className="text-xs text-gray-400 dark:text-gray-500">{scope}</code>
                </label>
              ))}
            </div>
            {scopes.length === 0 && (
              <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{t.scopeRequired}</p>
            )}
          </fieldset>
          <div>
            <label htmlFor="integration-token-expiry" className="mb-1 block text-sm font-medium text-gray-700 dark:text-gray-300">
              {t.expiryLabel}
            </label>
            <select
              id="integration-token-expiry"
              value={expiryDays}
              onChange={event => setExpiryDays(event.target.value)}
              className={inputClass}
            >
              {['30', '90', '180'].map(days => (
                <option key={days} value={days}>
                  {t.expiryDays.replace('{days}', days)}
                </option>
              ))}
              <option value="never">{t.expiryNever}</option>
            </select>
          </div>
          {actionError && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{actionError}</p>
          )}
          <button
            type="submit"
            disabled={creating || !name.trim() || scopes.length === 0}
            className={primaryButtonClass}
          >
            {creating ? t.creating : t.createButton}
          </button>
        </form>
      </section>

      <section className={cardClass}>
        <h2 className="text-base font-semibold text-gray-900 dark:text-white">{t.tokensTitle}</h2>
        {loading ? (
          <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">{t.loading}</p>
        ) : loadFailed ? (
          <div className="mt-3 space-y-3">
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{t.loadError}</p>
            <button type="button" onClick={() => void loadTokens()} className={primaryButtonClass}>
              {t.retry}
            </button>
          </div>
        ) : tokens.length === 0 ? (
          <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">{t.empty}</p>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100 dark:divide-slate-800">
            {tokens.map(token => {
              const expired = !token.revokedAt && isExpired(token);
              return (
                <li key={token.id} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-gray-900 dark:text-white">{token.name}</p>
                    <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                      {token.scopes.map(scope => scopeLabels[scope] ?? scope).join(', ')}
                    </p>
                    <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                      {t.createdAt}: {formatLocalizedDateTime(token.createdAt, language) ?? token.createdAt}
                      {' · '}{t.lastUsedAt}: {token.lastUsedAt
                        ? formatLocalizedDateTime(token.lastUsedAt, language) ?? token.lastUsedAt
                        : t.neverUsed}
                      {' · '}{token.expiresAt
                        ? `${t.expiresAt}: ${formatLocalizedDateTime(token.expiresAt, language) ?? token.expiresAt}`
                        : t.noExpiry}
                    </p>
                  </div>
                  {token.revokedAt ? (
                    <span className="rounded-full bg-gray-100 dark:bg-slate-800 px-2 py-0.5 text-xs font-medium text-gray-500 dark:text-gray-400">
                      {t.revoked}
                    </span>
                  ) : expired ? (
                    <span className="rounded-full bg-amber-100 dark:bg-amber-900/40 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                      {t.expired}
                    </span>
                  ) : (
                    <span className="rounded-full bg-emerald-100 dark:bg-emerald-900/40 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                      {t.active}
                    </span>
                  )}
                  {!token.revokedAt && (
                    <button
                      type="button"
                      onClick={() => void revokeToken(token)}
                      className="inline-flex min-h-11 items-center gap-1 rounded-lg px-3 py-2 text-sm font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                    >
                      <Trash2 aria-hidden="true" className="h-4 w-4" />
                      {t.revokeButton}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className={cardClass}>
        <h2 className="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-white">
          <History aria-hidden="true" className="h-5 w-5 text-primary" />
          {t.auditTitle}
        </h2>
        {auditLoadFailed ? (
          <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{t.auditLoadError}</p>
        ) : auditEntries.length === 0 ? (
          <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">{t.auditEmpty}</p>
        ) : (
          <ul className="mt-3 divide-y divide-gray-100 dark:divide-slate-800">
            {auditEntries.map(entry => (
              <li key={entry.id} className="py-3">
                <p className="text-sm text-gray-800 dark:text-gray-200">{auditEntryText(entry)}</p>
                <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
                  {formatLocalizedDateTime(entry.createdAt, language) ?? entry.createdAt}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
