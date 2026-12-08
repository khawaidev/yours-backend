-- ==========================================
-- AI voice calls + post-call feedback tables
-- Records Gemini Live voice calls and the
-- user's post-call rating / issues / comment.
-- ==========================================

CREATE TABLE IF NOT EXISTS public.calls (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
    character_id UUID REFERENCES public.characters(id) ON DELETE CASCADE NOT NULL,
    conversation_id UUID,
    model TEXT,
    started_at TIMESTAMPTZ DEFAULT now(),
    -- Set when the live session actually becomes ready (not when the call row
    -- is created). Billing is measured from this timestamp.
    connected_at TIMESTAMPTZ,
    ended_at TIMESTAMPTZ,
    duration_seconds INTEGER DEFAULT 0,
    -- Accumulated seconds counted toward billing (carryover + this session).
    billed_seconds INTEGER DEFAULT 0,
    -- Love Tokens charged for this call after the minute rollover.
    charged_tokens NUMERIC DEFAULT 0,
    turns INTEGER DEFAULT 0,
    interruptions INTEGER DEFAULT 0,
    avg_response_latency_ms INTEGER DEFAULT 0,
    user_stt_failures INTEGER DEFAULT 0,
    ai_response_failures INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT now()
);

-- Migrate older installs that predate the billing columns.
ALTER TABLE public.calls ADD COLUMN IF NOT EXISTS connected_at TIMESTAMPTZ;
ALTER TABLE public.calls ADD COLUMN IF NOT EXISTS billed_seconds INTEGER DEFAULT 0;
ALTER TABLE public.calls ADD COLUMN IF NOT EXISTS charged_tokens NUMERIC DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_calls_user ON public.calls(user_id, started_at DESC);

ALTER TABLE public.calls ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'calls' AND policyname = 'calls_user_select'
    ) THEN
        CREATE POLICY calls_user_select ON public.calls
            FOR SELECT USING (auth.uid() = user_id);
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.call_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    call_id UUID REFERENCES public.calls(id) ON DELETE CASCADE,
    user_id UUID REFERENCES public.profiles(id) ON DELETE CASCADE NOT NULL,
    character_id UUID,
    rating INTEGER,
    rating_label TEXT,
    issues TEXT[],
    comment TEXT,
    duration_seconds INTEGER DEFAULT 0,
    turns INTEGER DEFAULT 0,
    interruptions INTEGER DEFAULT 0,
    avg_response_latency_ms INTEGER DEFAULT 0,
    user_stt_failures INTEGER DEFAULT 0,
    ai_response_failures INTEGER DEFAULT 0,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_call_feedback_user ON public.call_feedback(user_id, created_at DESC);

ALTER TABLE public.call_feedback ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'call_feedback' AND policyname = 'call_feedback_user_insert'
    ) THEN
        CREATE POLICY call_feedback_user_insert ON public.call_feedback
            FOR INSERT WITH CHECK (auth.uid() = user_id);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'call_feedback' AND policyname = 'call_feedback_user_select'
    ) THEN
        CREATE POLICY call_feedback_user_select ON public.call_feedback
            FOR SELECT USING (auth.uid() = user_id);
    END IF;
END $$;

-- ==========================================
-- Voice-call billing carryover
-- One row per user. Keeps only the unbilled
-- remainder (previous session) and the latest
-- completed session length, so short calls can
-- roll over until a full 60s block is reached.
-- ==========================================

CREATE TABLE IF NOT EXISTS public.voice_call_billing (
    user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
    pending_seconds INTEGER NOT NULL DEFAULT 0,
    last_session_seconds INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.voice_call_billing ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'voice_call_billing' AND policyname = 'voice_call_billing_user_select'
    ) THEN
        CREATE POLICY voice_call_billing_user_select ON public.voice_call_billing
            FOR SELECT USING (auth.uid() = user_id);
    END IF;
END $$;
