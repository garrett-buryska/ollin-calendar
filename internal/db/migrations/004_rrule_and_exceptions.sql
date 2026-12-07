ALTER TABLE events
    ADD COLUMN IF NOT EXISTS rrule TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'recurrence'
    ) THEN
        UPDATE events
        SET rrule = CASE recurrence
            WHEN 'daily' THEN 'FREQ=DAILY'
            WHEN 'weekly' THEN 'FREQ=WEEKLY'
            WHEN 'monthly' THEN 'FREQ=MONTHLY'
            WHEN 'yearly' THEN 'FREQ=YEARLY'
            ELSE ''
        END
        WHERE rrule = '';

        ALTER TABLE events DROP COLUMN recurrence;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS event_exceptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id UUID NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    occurrence_at TIMESTAMPTZ NOT NULL,
    cancelled BOOLEAN NOT NULL DEFAULT FALSE,
    calendar_id UUID REFERENCES calendars(id) ON DELETE CASCADE,
    title TEXT,
    description TEXT,
    location TEXT,
    meeting_url TEXT,
    color TEXT,
    start_at TIMESTAMPTZ,
    end_at TIMESTAMPTZ,
    all_day BOOLEAN,
    timezone TEXT,
    visibility TEXT CHECK (visibility IS NULL OR visibility IN ('private', 'household_view', 'household_edit')),
    last_edited_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (event_id, occurrence_at)
);

CREATE INDEX IF NOT EXISTS idx_event_exceptions_event_id ON event_exceptions(event_id);
