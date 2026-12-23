-- #125. Apply after add_company_identity_controls.sql. Safe to rerun.
BEGIN;

CREATE OR REPLACE FUNCTION public.associate_integration_job_company(
  p_user_id UUID,
  p_job_id UUID,
  p_expected_company_name TEXT,
  p_domain_hint TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_domain_hint TEXT := pg_catalog.lower(pg_catalog.btrim(p_domain_hint));
  v_association RECORD;
BEGIN
  -- Use the matcher's lock before inspecting a link that the app may have
  -- created since the application insert committed.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('associate_job_company:' || p_user_id::TEXT, 0)
  );

  IF EXISTS (
    SELECT 1 FROM public.job_companies AS jc
    WHERE jc.user_id = p_user_id AND jc.job_id = p_job_id
      AND (jc.association_source <> 'automatic' OR jc.domain_hint IS NOT NULL)
  ) THEN
    RETURN;
  END IF;

  SELECT * INTO v_association
  FROM public.associate_job_company_for_owner(
    p_user_id, p_job_id, p_expected_company_name, p_domain_hint => v_domain_hint
  );

  -- A compatible automatic link can be returned unchanged by the matcher.
  -- Attach the hint to that link while still holding the same owner lock.
  IF v_association.association_source = 'automatic' AND v_association.domain_hint IS NULL
     AND v_domain_hint <> '' THEN
    UPDATE public.job_companies AS jc
    SET domain_hint = v_domain_hint, revision = jc.revision + 1
    WHERE jc.user_id = p_user_id AND jc.job_id = p_job_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.associate_integration_job_company(UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.associate_integration_job_company(UUID, UUID, TEXT, TEXT)
  TO service_role;

COMMIT;
