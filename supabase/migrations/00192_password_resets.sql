-- Self-serve password reset (Kyle 12/3): "Forgot password?" on the login page
-- emails a one-time link from a company Gmail (Supabase's own mailer is
-- unconfigured: no SMTP, 2/hour, localhost site URL). Tokens are stored
-- hashed, expire in 30 minutes, single use.
create table if not exists password_resets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  email text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  requested_ip text,
  created_at timestamptz not null default now()
);
create index if not exists idx_password_resets_email on password_resets (email, created_at desc);
alter table password_resets enable row level security;
