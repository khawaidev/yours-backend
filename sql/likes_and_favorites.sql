-- Add likes_count to public.characters (min 1000 = 1k, max 100000000 = 100M)
ALTER TABLE public.characters
    ADD COLUMN IF NOT EXISTS likes_count BIGINT NOT NULL DEFAULT 1000;

UPDATE public.characters
SET likes_count = LEAST(100000000, GREATEST(1000, COALESCE(likes_count, 1000)));

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'characters_likes_count_range'
    ) THEN
        ALTER TABLE public.characters
            ADD CONSTRAINT characters_likes_count_range
            CHECK (likes_count >= 1000 AND likes_count <= 100000000);
    END IF;
END $$;

-- Create favorite_characters table for per-user chat favorites
CREATE TABLE IF NOT EXISTS public.favorite_characters (
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    character_id UUID REFERENCES public.characters(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT now(),
    PRIMARY KEY (user_id, character_id)
);

CREATE INDEX IF NOT EXISTS idx_favorite_characters_user ON public.favorite_characters(user_id, created_at DESC);

ALTER TABLE public.favorite_characters ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE tablename = 'favorite_characters' AND policyname = 'Users can manage own favorite characters'
    ) THEN
        CREATE POLICY "Users can manage own favorite characters"
            ON public.favorite_characters
            FOR ALL
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);
    END IF;
END $$;
