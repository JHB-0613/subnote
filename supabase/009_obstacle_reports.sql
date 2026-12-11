-- sub note 009: '고장·통제' 핀과 확인·해결 (2026-12-11)
-- 사용법: Supabase 대시보드 → SQL Editor → New query → 이 파일 전체를 붙여넣고 Run (008 다음에 한 번만 실행)
--
-- 고장·통제 핀 = pins에 blocked_kind(무엇이 막혔나)가 있는 공개 핀.
-- 핀을 찍은 사람이 확인 1명, 다른 사람이 '나도 확인'(pin_reports kind 'confirm')을 누르면 2명 → 길찾기에 반영.
-- 마지막 확인(또는 등록)부터 24시간이 지나거나, '해결됐어요'(kind 'resolved')가 2명이거나, 찍은 사람이 해결을 누르면 풀린다.
-- 누가 확인했는지는 다른 사람에게 보이지 않게, 수는 obstacle_status() 함수로만 준다.

-- 1) pins에 '무엇이 막혔나' 칸. 고장·통제 핀은 항상 공개여야 한다(나만 보기로 바꿀 수 없음)
alter table public.pins add column if not exists blocked_kind text;
alter table public.pins drop constraint if exists pins_blocked_kind_check;
alter table public.pins add constraint pins_blocked_kind_check
  check (blocked_kind is null or blocked_kind in ('에스컬레이터', '계단', '엘리베이터', '통로'));
alter table public.pins drop constraint if exists pins_blocked_public_check;
alter table public.pins add constraint pins_blocked_public_check
  check (blocked_kind is null or is_public);
-- 등록할 때만 정하고 고치지 못한다 (update 권한 없음). ⚠️ pins는 칸 단위 권한(003)이라 새 칸은 따로 준다
grant insert (blocked_kind) on public.pins to authenticated;

-- 한 계정이 고장·통제 핀을 마구 찍어 길찾기를 막지 못하게: 24시간에 5개까지 (2026-12-11 보안 검토)
create or replace function public.limit_blocked_pins() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.blocked_kind is not null and
     (select count(*) from public.pins
       where owner_id = new.owner_id and blocked_kind is not null
         and created_at > now() - interval '24 hours') >= 5 then
    raise exception '고장·통제 핀은 하루 5개까지예요.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists pins_blocked_limit on public.pins;
create trigger pins_blocked_limit before insert on public.pins
  for each row execute function public.limit_blocked_pins();

-- 2) 확인·해결 기록: 한 사람이 한 핀에 확인 하나·해결 하나까지
create table if not exists public.pin_reports (
  pin_id     uuid not null references public.pins (id) on delete cascade,
  user_id    uuid not null references auth.users (id) on delete cascade default auth.uid(),
  kind       text not null check (kind in ('confirm', 'resolved')),
  created_at timestamptz not null default now(),
  primary key (pin_id, user_id, kind)
);
alter table public.pin_reports enable row level security;

drop policy if exists "pin_reports: 본인 것만 읽기" on public.pin_reports;
create policy "pin_reports: 본인 것만 읽기" on public.pin_reports
  for select to authenticated using (auth.uid() = user_id);
-- 공개된 고장·통제 핀에만. '나도 확인'은 찍은 사람이 아닌 사람만(찍은 사람은 이미 1명으로 셈)
drop policy if exists "pin_reports: 본인 이름으로 고장 핀에만" on public.pin_reports;
create policy "pin_reports: 본인 이름으로 고장 핀에만" on public.pin_reports
  for insert to authenticated with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.pins p
      where p.id = pin_reports.pin_id and p.blocked_kind is not null and p.is_public
        and (pin_reports.kind = 'resolved' or p.owner_id is distinct from auth.uid())
    )
  );
-- 취소는 '해결됐어요'만. '나도 확인'을 지웠다 다시 넣어 24시간을 계속 늘리지 못하게 (2026-12-11 보안 검토)
drop policy if exists "pin_reports: 본인 것만 취소" on public.pin_reports;
create policy "pin_reports: 본인 것만 취소" on public.pin_reports
  for delete to authenticated using (auth.uid() = user_id and kind = 'resolved');

-- 계정당 기록 300개까지
create or replace function public.limit_pin_reports() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if (select count(*) from public.pin_reports where user_id = new.user_id) >= 300 then
    raise exception '확인·해결 기록 한도를 넘었어요.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists pin_reports_limit on public.pin_reports;
create trigger pin_reports_limit before insert on public.pin_reports
  for each row execute function public.limit_pin_reports();

revoke all on public.pin_reports from anon, authenticated;
grant select, delete on public.pin_reports to authenticated;
grant insert (pin_id, kind) on public.pin_reports to authenticated;

-- 3) 상태 함수: 역의 고장·통제 핀마다 확인 수·해결 수·마지막 확인 시각·반영 여부 (누가 했는지는 주지 않음)
--    24시간이 지났거나 풀린 핀은 돌려주지 않는다 (앱은 지도에서 숨김)
create or replace function public.obstacle_status(p_station text)
returns table (pin_id uuid, confirms integer, resolves integer, last_confirmed_at timestamptz, active boolean)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with s as (
    select p.id,
           (case when p.owner_id is null then 0 else 1 end
             + (select count(*) from public.pin_reports r
                 where r.pin_id = p.id and r.kind = 'confirm' and r.user_id is distinct from p.owner_id))::integer as confirms,
           (select count(*) from public.pin_reports r where r.pin_id = p.id and r.kind = 'resolved')::integer as resolves,
           exists (select 1 from public.pin_reports r where r.pin_id = p.id and r.kind = 'resolved' and r.user_id = p.owner_id) as owner_resolved,
           greatest(p.created_at, coalesce((select max(r.created_at) from public.pin_reports r
                                             where r.pin_id = p.id and r.kind = 'confirm'), p.created_at)) as last_at
    from public.pins p
    where p.station = p_station and p.blocked_kind is not null and p.is_public
  )
  select id, confirms, resolves, last_at, (confirms >= 2)
  from s
  where not owner_resolved and resolves < 2 and last_at > now() - interval '24 hours';
$$;
revoke all on function public.obstacle_status(text) from public;
grant execute on function public.obstacle_status(text) to anon, authenticated;
