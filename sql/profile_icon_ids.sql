-- Stores the user's avatar as one of five ids (1..5). Each id maps to
-- Assets/profile-icons/usericon<id>.png in the frontend. Default is 1.
-- Run against the Yours Supabase project (project ref: dgbxcakkqrgrapwsvrol).

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS profile_icon INTEGER;

-- Normalise legacy values ('usericon3', '3', NULL, junk) to an id 1..5 and
-- convert the column to INTEGER if it was created as TEXT.
ALTER TABLE public.profiles
    ALTER COLUMN profile_icon TYPE INTEGER USING (
        CASE
            WHEN profile_icon IS NULL THEN 1
            WHEN profile_icon::text ~ '^usericon[1-5]$' THEN substring(profile_icon::text from '[1-5]')::int
            WHEN profile_icon::text ~ '^[1-5]$' THEN profile_icon::text::int
            ELSE 1
        END
    );

UPDATE public.profiles SET profile_icon = 1 WHERE profile_icon IS NULL;

ALTER TABLE public.profiles
    ALTER COLUMN profile_icon SET DEFAULT 1;

ALTER TABLE public.profiles
    ALTER COLUMN profile_icon SET NOT NULL;

-- Enforce the 1..5 range once (skip if the constraint already exists).
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'profiles_profile_icon_range'
          AND conrelid = 'public.profiles'::regclass
    ) THEN
        ALTER TABLE public.profiles
            ADD CONSTRAINT profiles_profile_icon_range CHECK (profile_icon BETWEEN 1 AND 5);
    END IF;
END $$;

COMMENT ON COLUMN public.profiles.profile_icon IS
    'Avatar id 1..5 -> Assets/profile-icons/usericon<id>.png. Default 1.';

-- Make PostgREST pick up the change immediately.
NOTIFY pgrst, 'reload schema';
