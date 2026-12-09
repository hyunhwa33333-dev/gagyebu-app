-- 가계부 앱 표 만들기 (Supabase 화면 → SQL Editor 에 붙여 넣고 Run)
-- 새 표 2개를 "만들기만" 합니다. 기존 데이터를 지우거나 바꾸지 않습니다.

-- 1) 내역 표
create table if not exists public.transactions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  date       date not null,
  kind       text not null default '지출' check (kind in ('지출', '수입')),
  item       text not null check (char_length(item) between 1 and 100),
  amount     bigint not null check (amount >= 0),
  category   text not null default '기타',
  method     text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists transactions_user_date_idx on public.transactions (user_id, date desc);

-- 2) 월별 예산 표 (month 는 '2026-12' 같은 글자)
create table if not exists public.budgets (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  month   text not null check (month ~ '^\d{4}-\d{2}$'),
  amount  bigint not null check (amount >= 0),
  primary key (user_id, month)
);

-- 권한(GRANT): 로그인한 사람만 읽고 쓸 수 있게. 로그인 안 한 사람(anon)은 아무것도 못 함.
revoke all on public.transactions, public.budgets from anon;
grant select, insert, update, delete on public.transactions, public.budgets to authenticated;

-- 행 규칙(RLS): 자기 것(user_id 가 본인)만 보이고 고칠 수 있게.
alter table public.transactions enable row level security;
alter table public.budgets      enable row level security;

drop policy if exists "내 내역만" on public.transactions;
create policy "내 내역만" on public.transactions
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "내 예산만" on public.budgets;
create policy "내 예산만" on public.budgets
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
