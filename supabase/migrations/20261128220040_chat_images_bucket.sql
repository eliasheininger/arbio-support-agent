-- Storage bucket for the photos tenants send over WhatsApp.
--
-- Private: the photos show the inside of people's homes. As in the tables,
-- there are no policies, so only server code with the secret key reads or
-- writes it. Anyone else needs a signed URL.
--
-- Objects are named "<conversation_id>/<message id>.<ext>", and the message's
-- row in public.complaints points back at them in `media -> 'stored'`.
--
-- WhatsApp sends photos as JPEG, PNG or WebP up to 5 MB. HEIC and the higher
-- limit are for originals sent as a file. SVG is left out on purpose: it can
-- carry scripts.
--
-- The version in this file name (20261128220040) is the version recorded in
-- the remote project's migration history. Keep them equal, or
-- `supabase db push` will try to apply this file a second time.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-images',
  'chat-images',
  false,
  20971520, -- 20 MiB
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
)
on conflict (id) do update set
  public             = excluded.public,
  file_size_limit    = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
