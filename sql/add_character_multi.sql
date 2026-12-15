-- Multi-character support for AI characters.
-- multi            = number of personas (1 = single character, max 4)
-- multi_characters = JSON array of every persona [{ "name": "Nina", "age": 45 }, ...]
--                    when multi > 1; the first entry mirrors name/age.
--                    Empty array for single characters.
ALTER TABLE public.characters
    ADD COLUMN IF NOT EXISTS multi INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS multi_characters JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.characters DROP CONSTRAINT IF EXISTS characters_multi_range;
ALTER TABLE public.characters
    ADD CONSTRAINT characters_multi_range CHECK (multi BETWEEN 1 AND 4);

COMMENT ON COLUMN public.characters.multi IS
    'Number of AI personas shown for this character (1 = single, max 4).';
COMMENT ON COLUMN public.characters.multi_characters IS
    'JSON array of {name, age} personas when multi > 1 (first mirrors name/age).';
