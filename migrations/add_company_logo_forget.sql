-- #124. Apply after add_company_logo_upload.sql. Safe to rerun.
BEGIN;

-- Check all links in the database, including jobs outside the loaded board.
-- The invoker is subject to the existing owner policies on both tables.
CREATE OR REPLACE FUNCTION public.list_unused_companies()
RETURNS TABLE (id UUID, display_name TEXT, revision INTEGER)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT c.id, c.display_name, c.revision
  FROM public.companies AS c
  WHERE c.user_id = (SELECT auth.uid())
    AND (SELECT auth.jwt() ->> 'is_anonymous') IS DISTINCT FROM 'true'
    AND NOT EXISTS (
      SELECT 1 FROM public.job_companies AS jc
      WHERE jc.user_id = c.user_id AND jc.company_id = c.id
    );
$$;

REVOKE ALL ON FUNCTION public.list_unused_companies() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_unused_companies() TO authenticated;

CREATE OR REPLACE FUNCTION public.forget_company(
  p_user_id UUID,
  p_company_id UUID,
  p_expected_revision INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_revision INTEGER;
BEGIN
  -- Match the association lock order so selection and automatic reuse cannot
  -- pick a Company between the reference check and deletion.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('associate_job_company:' || p_user_id::TEXT, 0)
  );

  SELECT c.revision INTO v_revision
  FROM public.companies AS c
  WHERE c.user_id = p_user_id AND c.id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'company_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF p_expected_revision IS DISTINCT FROM v_revision THEN
    RAISE EXCEPTION 'company_revision_conflict' USING ERRCODE = '40001';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.job_companies AS jc
    WHERE jc.user_id = p_user_id AND jc.company_id = p_company_id
  ) THEN
    RAISE EXCEPTION 'company_in_use' USING ERRCODE = '40001';
  END IF;

  -- The resolution FK cascades claims/candidates. The existing lifecycle
  -- trigger queues the current logo path in the same transaction.
  DELETE FROM public.companies AS c
  WHERE c.user_id = p_user_id AND c.id = p_company_id;
END;
$$;

REVOKE ALL ON FUNCTION public.forget_company(UUID, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.forget_company(UUID, UUID, INTEGER) TO service_role;

COMMIT;
