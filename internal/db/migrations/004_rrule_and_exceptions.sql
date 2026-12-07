CREATE TABLE IF NOT EXISTS calendars (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#1d4ed8',
    visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'household_view', 'household_edit')),
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_visible BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_calendars_owner_id ON calendars(owner_id);
CREATE INDEX IF NOT EXISTS idx_calendars_visibility ON calendars(visibility);

ALTER TABLE events
    ADD COLUMN IF NOT EXISTS calendar_id UUID REFERENCES calendars(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS rrule TEXT NOT NULL DEFAULT '';

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'visibility' AND is_nullable = 'NO'
    ) THEN
        ALTER TABLE events ALTER COLUMN visibility DROP NOT NULL;
    END IF;

    INSERT INTO calendars (owner_id, name)
    SELECT DISTINCT e.owner_id, 'Personal'
    FROM events e
    WHERE e.calendar_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM calendars c WHERE c.owner_id = e.owner_id);

    UPDATE events e
    SET calendar_id = (
        SELECT c.id
        FROM calendars c
        WHERE c.owner_id = e.owner_id
        ORDER BY c.sort_order ASC, c.created_at ASC
        LIMIT 1
    )
    WHERE e.calendar_id IS NULL;

    IF EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_name = 'events' AND column_name = 'calendar_id' AND is_nullable = 'YES'
    ) THEN
        ALTER TABLE events ALTER COLUMN calendar_id SET NOT NULL;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_events_calendar_id ON events(calendar_id);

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
