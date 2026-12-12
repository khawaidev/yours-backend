-- Adds the opening chat bubble shown before the user sends anything.
-- Run against the Yours Supabase project (project ref: dgbxcakkqrgrapwsvrol).

ALTER TABLE public.characters
    ADD COLUMN IF NOT EXISTS first_message TEXT;

COMMENT ON COLUMN public.characters.first_message IS
    'Opening message rendered as the character''s first chat bubble. NULL falls back to the client default greeting.';

-- Make PostgREST pick up the new column immediately.
NOTIFY pgrst, 'reload schema';
