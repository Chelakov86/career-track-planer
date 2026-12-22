import type { SupabaseClient } from '@supabase/supabase-js';

export const COMPANY_LOGOS_BUCKET = 'company-logos';
const CLEANUP_BATCH_LIMIT = 10;

interface CleanupQueueRow {
  id: string;
  bucket_id: string;
  object_path: string;
  user_id?: string | null;
  attempts: number;
}

function nextCleanupBackoffMs(attempts: number): number {
  if (attempts <= 1) return 5 * 60_000; // 5m
  if (attempts === 2) return 15 * 60_000; // 15m
  if (attempts === 3) return 60 * 60_000; // 1h
  if (attempts === 4) return 6 * 60 * 60_000; // 6h
  return 24 * 60 * 60_000; // 24h
}

export async function enqueueStorageCleanup(
  supabase: SupabaseClient,
  objectPath: string,
  userId?: string | null,
  companyId?: string | null
): Promise<void> {
  if (!objectPath) return;
  const { error } = await supabase
    .from('company_logo_storage_cleanup_queue')
    .upsert(
      {
        bucket_id: COMPANY_LOGOS_BUCKET,
        object_path: objectPath,
        user_id: userId ?? null,
        company_id: companyId ?? null,
      },
      { onConflict: 'object_path', ignoreDuplicates: true }
    );
  if (error) {
    console.error('company_logo_cleanup_enqueue_failed');
  }
}

/**
 * Best-effort drain of due orphaned Storage objects via the Supabase Storage
 * deletion API. Retries failed deletions with exponential backoff. Never logs
 * object paths or owner identifiers.
 */
export async function drainCompanyLogoCleanupQueue(
  supabase: SupabaseClient,
  now: Date = new Date()
): Promise<{ deletedCount: number; retriedCount: number }> {
  const nowIso = now.toISOString();

  const { data, error } = await supabase
    .from('company_logo_storage_cleanup_queue')
    .select('id, bucket_id, object_path, user_id, attempts')
    .lte('next_attempt_at', nowIso)
    .order('next_attempt_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(CLEANUP_BATCH_LIMIT);

  if (error) throw new Error('company_logo_cleanup_queue_read_failed');
  if (!data || data.length === 0) {
    return { deletedCount: 0, retriedCount: 0 };
  }

  const rows = data as CleanupQueueRow[];
  const byBucket = new Map<string, CleanupQueueRow[]>();
  for (const row of rows) {
    const bucket = row.bucket_id || COMPANY_LOGOS_BUCKET;
    const list = byBucket.get(bucket) ?? [];
    list.push(row);
    byBucket.set(bucket, list);
  }

  let deletedCount = 0;
  let retriedCount = 0;

  for (const [bucketId, bucketRows] of byBucket.entries()) {
    // Double-check none of these paths are currently referenced by any Company.
    // Scope by user_id when every queued row carries it so Postgres can use
    // idx_companies_user_logo_object_path (user_id, logo_object_path).
    const paths = bucketRows.map((row) => row.object_path);
    const allHaveUserIds = bucketRows.every(
      (row) => typeof row.user_id === 'string' && row.user_id.length > 0
    );
    const refQuery = supabase.from('companies').select('logo_object_path');
    const { data: referencedRows, error: refError } = allHaveUserIds
      ? await refQuery
          .in(
            'user_id',
            Array.from(new Set(bucketRows.map((row) => row.user_id as string)))
          )
          .in('logo_object_path', paths)
      : await refQuery.in('logo_object_path', paths);

    if (refError) throw new Error('company_logo_cleanup_reference_read_failed');

    const referencedSet = new Set<string>(
      (referencedRows ?? [])
        .map((r: any) => r?.logo_object_path)
        .filter((p: unknown): p is string => typeof p === 'string')
    );

    const safeToDelete: CleanupQueueRow[] = [];
    const stillReferencedIds: string[] = [];
    for (const row of bucketRows) {
      if (referencedSet.has(row.object_path)) {
        stillReferencedIds.push(row.id);
      } else {
        safeToDelete.push(row);
      }
    }

    if (stillReferencedIds.length > 0) {
      const { error: discardError } = await supabase
        .from('company_logo_storage_cleanup_queue')
        .delete()
        .in('id', stillReferencedIds);
      if (discardError) throw new Error('company_logo_cleanup_queue_delete_failed');
    }

    if (safeToDelete.length === 0) {
      continue;
    }

    const { error: removeError } = await supabase.storage
      .from(bucketId)
      .remove(safeToDelete.map((row) => row.object_path));

    if (!removeError) {
      const { error: deleteError } = await supabase
        .from('company_logo_storage_cleanup_queue')
        .delete()
        .in('id', safeToDelete.map((row) => row.id));
      if (deleteError) throw new Error('company_logo_cleanup_queue_delete_failed');
      deletedCount += safeToDelete.length;
    } else {
      for (const row of safeToDelete) {
        const nextAttempts = row.attempts + 1;
        const nextAttemptAt = new Date(now.getTime() + nextCleanupBackoffMs(nextAttempts)).toISOString();
        const { error: retryError } = await supabase
          .from('company_logo_storage_cleanup_queue')
          .update({
            attempts: nextAttempts,
            next_attempt_at: nextAttemptAt,
            last_error: 'storage_remove_failed',
          })
          .eq('id', row.id);
        if (retryError) throw new Error('company_logo_cleanup_queue_retry_failed');
        retriedCount += 1;
      }
    }
  }

  return { deletedCount, retriedCount };
}
