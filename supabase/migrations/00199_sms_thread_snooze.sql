-- Texts workspace (Kyle 12/5): per-user thread snooze — hides a conversation
-- until a time, then it comes back to the top of "Needs reply".
create table if not exists sms_thread_snooze (
  user_email text not null,
  peer_phone text not null,
  until_at timestamptz not null,
  created_at timestamptz not null default now(),
  primary key (user_email, peer_phone)
);
alter table sms_thread_snooze enable row level security;
