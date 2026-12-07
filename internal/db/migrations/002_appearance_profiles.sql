CREATE TABLE IF NOT EXISTS appearance_profiles (
    member_id UUID PRIMARY KEY,
    theme TEXT NOT NULL DEFAULT 'chrono-editorial' CHECK (theme IN (
        'chrono-editorial',
        'midnight-obsidian',
        'nordic-mist',
        'warm-terracotta',
        'forest-study',
        'high-contrast'
    )),
    accent_color TEXT NOT NULL DEFAULT '',
    density TEXT NOT NULL DEFAULT 'comfortable' CHECK (density IN ('compact', 'comfortable', 'spacious')),
    clock_format TEXT NOT NULL DEFAULT '12h' CHECK (clock_format IN ('12h', '24h')),
    week_start_day TEXT NOT NULL DEFAULT 'sunday' CHECK (week_start_day IN ('sunday', 'monday', 'saturday')),
    working_hours_start TEXT NOT NULL DEFAULT '09:00',
    working_hours_end TEXT NOT NULL DEFAULT '17:00',
    dim_weekends BOOLEAN NOT NULL DEFAULT TRUE,
    show_declined_events BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
