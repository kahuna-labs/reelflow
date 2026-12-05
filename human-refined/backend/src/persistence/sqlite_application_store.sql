PRAGMA foreign_keys = ON;

CREATE TABLE accounts (
    account_id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    email_key TEXT NOT NULL UNIQUE,
    password_verifier TEXT NOT NULL
);

CREATE TABLE sessions (
    session_token_hash TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(account_id)
);

CREATE TABLE media_sources (
    source_id TEXT PRIMARY KEY,
    owner_account_id TEXT NOT NULL REFERENCES accounts(account_id),
    filename TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size BETWEEN 1 AND 52428800),
    sha256_hex TEXT NOT NULL
        CHECK (
            length(sha256_hex) = 64
            AND sha256_hex NOT GLOB '*[^0-9a-f]*'
        ),
    metadata_json TEXT NOT NULL,
    storage_object_id TEXT NOT NULL UNIQUE,
    UNIQUE (source_id, owner_account_id)
);

CREATE TABLE project_revisions (
    revision_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    owner_account_id TEXT NOT NULL REFERENCES accounts(account_id),
    revision_number INTEGER NOT NULL CHECK (revision_number > 0),
    created_at_utc TEXT NOT NULL,
    composition_json TEXT NOT NULL,
    UNIQUE (project_id, revision_number),
    UNIQUE (revision_id, project_id, owner_account_id),
    UNIQUE (revision_id, owner_account_id)
);

CREATE TABLE personal_projects (
    project_id TEXT PRIMARY KEY,
    owner_account_id TEXT NOT NULL REFERENCES accounts(account_id),
    name TEXT NOT NULL,
    current_revision_id TEXT NOT NULL,
    modified_at_utc TEXT NOT NULL,
    UNIQUE (project_id, owner_account_id),
    FOREIGN KEY (
        current_revision_id,
        project_id,
        owner_account_id
    ) REFERENCES project_revisions (
        revision_id,
        project_id,
        owner_account_id
    ) DEFERRABLE INITIALLY DEFERRED
);

CREATE TABLE project_revision_sources (
    revision_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    owner_account_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    PRIMARY KEY (revision_id, source_id),
    FOREIGN KEY (
        revision_id,
        project_id,
        owner_account_id
    ) REFERENCES project_revisions (
        revision_id,
        project_id,
        owner_account_id
    ),
    FOREIGN KEY (
        source_id,
        owner_account_id
    ) REFERENCES media_sources (
        source_id,
        owner_account_id
    )
);

CREATE TABLE project_templates (
    template_id TEXT PRIMARY KEY,
    owner_account_id TEXT NOT NULL REFERENCES accounts(account_id),
    name TEXT NOT NULL,
    composition_json TEXT NOT NULL,
    UNIQUE (template_id, owner_account_id)
);

CREATE TABLE template_sources (
    template_id TEXT NOT NULL,
    owner_account_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    PRIMARY KEY (template_id, source_id),
    FOREIGN KEY (
        template_id,
        owner_account_id
    ) REFERENCES project_templates (
        template_id,
        owner_account_id
    ) ON DELETE CASCADE,
    FOREIGN KEY (
        source_id,
        owner_account_id
    ) REFERENCES media_sources (
        source_id,
        owner_account_id
    )
);

CREATE TABLE portable_project_packages (
    package_id TEXT PRIMARY KEY,
    owner_account_id TEXT NOT NULL REFERENCES accounts(account_id),
    revision_id TEXT NOT NULL,
    suggested_filename TEXT NOT NULL,
    storage_object_id TEXT NOT NULL UNIQUE,
    FOREIGN KEY (
        revision_id,
        owner_account_id
    ) REFERENCES project_revisions (
        revision_id,
        owner_account_id
    )
);

CREATE TABLE production_jobs (
    job_id TEXT PRIMARY KEY,
    owner_account_id TEXT NOT NULL REFERENCES accounts(account_id),
    project_id TEXT NOT NULL,
    captured_revision_id TEXT NOT NULL,
    settings_json TEXT NOT NULL,
    submitted_at_utc TEXT NOT NULL,
    state TEXT NOT NULL
        CHECK (state IN ('queued', 'processing', 'succeeded', 'failed', 'canceled')),
    attempt_count INTEGER NOT NULL DEFAULT 0
        CHECK (attempt_count BETWEEN 0 AND 3),
    progress REAL
        CHECK (progress IS NULL OR progress BETWEEN 0.0 AND 1.0),
    idempotency_key TEXT
        CHECK (
            idempotency_key IS NULL
            OR (
                length(idempotency_key) BETWEEN 1 AND 128
                AND idempotency_key NOT GLOB '*[^ -~]*'
            )
        ),
    idempotency_fingerprint TEXT,
    idempotency_accepted_at_utc TEXT GENERATED ALWAYS AS (
        CASE
            WHEN idempotency_key IS NULL THEN NULL
            ELSE submitted_at_utc
        END
    ) STORED,
    diagnostic_correlation_id TEXT,
    diagnostic_occurred_at_utc TEXT,
    diagnostic_attempt INTEGER
        CHECK (
            diagnostic_attempt IS NULL
            OR diagnostic_attempt BETWEEN 1 AND 3
        ),
    diagnostic_description TEXT,
    artifact_id TEXT UNIQUE,
    UNIQUE (owner_account_id, idempotency_key),
    CHECK (
        (
            idempotency_key IS NULL
            AND idempotency_fingerprint IS NULL
            AND idempotency_accepted_at_utc IS NULL
        )
        OR (
            idempotency_key IS NOT NULL
            AND idempotency_fingerprint IS NOT NULL
            AND idempotency_accepted_at_utc IS NOT NULL
        )
    ),
    CHECK (
        (
            diagnostic_correlation_id IS NULL
            AND diagnostic_occurred_at_utc IS NULL
            AND diagnostic_attempt IS NULL
            AND diagnostic_description IS NULL
        )
        OR (
            diagnostic_correlation_id IS NOT NULL
            AND diagnostic_occurred_at_utc IS NOT NULL
            AND diagnostic_attempt IS NOT NULL
            AND diagnostic_description IS NOT NULL
        )
    ),
    CHECK (
        (state = 'succeeded' AND artifact_id IS NOT NULL)
        OR (state <> 'succeeded' AND artifact_id IS NULL)
    ),
    FOREIGN KEY (
        captured_revision_id,
        project_id,
        owner_account_id
    ) REFERENCES project_revisions (
        revision_id,
        project_id,
        owner_account_id
    )
);

CREATE TABLE production_artifact_deletions (
    storage_object_id TEXT PRIMARY KEY
);

CREATE INDEX personal_projects_library_order
    ON personal_projects (
        owner_account_id,
        modified_at_utc DESC,
        project_id ASC
    );

CREATE INDEX media_sources_collection_order
    ON media_sources (
        owner_account_id,
        filename ASC,
        source_id ASC
    );

CREATE INDEX project_revision_sources_by_source
    ON project_revision_sources (
        source_id,
        owner_account_id
    );

CREATE INDEX project_templates_choices_order
    ON project_templates (
        owner_account_id,
        name ASC,
        template_id ASC
    );

CREATE INDEX template_sources_by_source
    ON template_sources (
        source_id,
        owner_account_id
    );

CREATE INDEX production_jobs_project_history
    ON production_jobs (
        project_id,
        submitted_at_utc DESC,
        job_id ASC
    );

CREATE INDEX production_jobs_account_state
    ON production_jobs (
        owner_account_id,
        state
    );

CREATE TRIGGER media_sources_quota_before_insert
BEFORE INSERT ON media_sources
FOR EACH ROW
WHEN (
    COALESCE(
        (
            SELECT SUM(byte_size)
            FROM media_sources
            WHERE owner_account_id = NEW.owner_account_id
        ),
        0
    ) + NEW.byte_size
) > 314572800
BEGIN
    SELECT RAISE(ABORT, 'source_quota_exceeded');
END;

CREATE TRIGGER project_revisions_no_update
BEFORE UPDATE ON project_revisions
BEGIN
    SELECT RAISE(ABORT, 'immutable_project_revision');
END;

CREATE TRIGGER production_jobs_account_limit_before_insert
BEFORE INSERT ON production_jobs
FOR EACH ROW
WHEN NEW.state IN ('queued', 'processing')
 AND (
    SELECT COUNT(*)
    FROM production_jobs
    WHERE owner_account_id = NEW.owner_account_id
      AND state IN ('queued', 'processing')
 ) >= 20
BEGIN
    SELECT RAISE(ABORT, 'production_job_limit_exceeded');
END;

CREATE TRIGGER production_jobs_state_transition
BEFORE UPDATE OF state ON production_jobs
FOR EACH ROW
WHEN NEW.state <> OLD.state
 AND NOT (
    (
        OLD.state = 'queued'
        AND NEW.state IN ('processing', 'failed', 'canceled')
    )
    OR (
        OLD.state = 'processing'
        AND NEW.state IN ('succeeded', 'failed', 'canceled')
    )
    OR (
        OLD.state = 'processing'
        AND NEW.state = 'queued'
        AND NEW.attempt_count < 3
    )
 )
BEGIN
    SELECT RAISE(ABORT, 'invalid_production_job_transition');
END;

CREATE TRIGGER production_jobs_terminal_immutable
BEFORE UPDATE ON production_jobs
FOR EACH ROW
WHEN OLD.state IN ('succeeded', 'failed', 'canceled')
BEGIN
    SELECT RAISE(ABORT, 'terminal_production_job');
END;
