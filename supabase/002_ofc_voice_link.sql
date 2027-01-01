-- Our Family Compass: run after 001_ofc_family.sql. Safe to re-run. The page works before and after.
-- 1) Lets the page link a recording to a thought that was saved before its recording reached the bucket.
--    Only an empty voice_path can be filled, only with that thought's own file name; no other column can change.
-- 2) Takes back the update, delete and truncate rights that the project's default grants gave beyond 001.
--    (Row-level security already blocks update and delete; truncate is not covered by it.)

revoke update, delete, truncate on public.ofc_thoughts from authenticated;
revoke update, delete, truncate on public.ofc_framework from authenticated;
revoke delete, truncate on public.ofc_notes from authenticated;
revoke delete, truncate on public.ofc_pieces from authenticated;
grant update (voice_path) on public.ofc_thoughts to authenticated;

drop policy if exists "Family can link a voice note to ofc_thoughts" on public.ofc_thoughts;
create policy "Family can link a voice note to ofc_thoughts" on public.ofc_thoughts
  for update to authenticated
  using (voice_path is null)
  with check (voice_path in (compass || '/' || id || '.m4a', compass || '/' || id || '.webm'));

-- Link any recording that is already in the bucket but not on its row.
update public.ofc_thoughts t set voice_path = o.name
  from storage.objects o
  where t.voice_path is null and o.bucket_id = 'ofc-voice'
    and o.name in (t.compass || '/' || t.id || '.m4a', t.compass || '/' || t.id || '.webm');
