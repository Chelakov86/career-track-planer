-- #125. Apply after add_company_identity_controls.sql. Safe to rerun.
BEGIN;

CREATE OR REPLACE FUNCTION public.create_integration_job_with_company_hint(
  p_user_id UUID,
  p_job JSONB,
  p_domain_hint TEXT
)
RETURNS SETOF public.jobs
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_job public.jobs%ROWTYPE;
BEGIN
  -- Keep the job and its association invisible to app repair until commit.
  INSERT INTO public.jobs (user_id, company, position, location, status,
                           date_added, last_updated, notes, salary, link)
  VALUES (p_user_id, p_job->>'company', p_job->>'position', p_job->>'location',
          p_job->>'status', (p_job->>'date_added')::DATE, (p_job->>'last_updated')::DATE,
          p_job->>'notes', p_job->>'salary', p_job->>'link')
  RETURNING * INTO v_job;

  BEGIN
    PERFORM public.associate_job_company_for_owner(
      p_user_id, v_job.id, v_job.company, p_domain_hint => p_domain_hint
    );
  EXCEPTION WHEN OTHERS THEN
    -- Roll back the optional association. The saved job and its
    -- trigger-written creation event remain available to the app.
    RAISE LOG 'Integration company association failed (SQLSTATE %)', SQLSTATE;
  END;

  RETURN NEXT v_job;
END;
$$;

REVOKE ALL ON FUNCTION public.create_integration_job_with_company_hint(UUID, JSONB, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_integration_job_with_company_hint(UUID, JSONB, TEXT)
  TO service_role;

COMMIT;
