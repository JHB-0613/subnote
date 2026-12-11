-- sub note 010: 역 시설 '정보가 달라요' 신고 (2026-12-11)
-- 사용법: Supabase 대시보드 → SQL Editor → New query → 이 파일 전체를 붙여넣고 Run (009 다음에 한 번만 실행)
--
-- 시설 창(출구·가게·화장실 등)에서 로그인한 사람이 '정보가 달라요'를 보내면 여기에 쌓인다.
-- 앱에서는 아무도 남의 신고를 읽을 수 없다(본인 것만). 운영자는 대시보드 Table Editor에서 모두 보고 status를 바꾼다.
-- 시설은 앱 자료 파일에 있어서(외래키 없음) 시설 id와 함께 층·이름·종류를 같이 적는다(id는 자료 순서라 바뀔 수 있음).
create table if not exists public.place_reports (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade default auth.uid(),
  station     text not null check (char_length(station) between 1 and 40),
  place_id    text not null check (char_length(place_id) between 1 and 40),
  floor       text not null check (char_length(floor) between 1 and 10),
  place_name  text not null check (char_length(place_name) between 1 and 80),
  place_type  text not null check (char_length(place_type) between 1 and 40),
  reason      text not null check (reason in ('위치', '이름', '업종·영업', '없어짐', '기타')),
  memo        text not null default '' check (char_length(memo) <= 300),
  status      text not null default '접수' check (status in ('접수', '확인 중', '고침', '안 고침')),   -- 운영자만 바꿈(대시보드)
  created_at  timestamptz not null default now()
);
create index if not exists place_reports_created_idx on public.place_reports (created_at desc);
create index if not exists place_reports_user_idx on public.place_reports (user_id, created_at desc);
-- 처리 중인(접수·확인 중) 같은 시설·같은 종류 신고는 한 사람이 한 번만 (보안 검토 2026-12-11). 앱은 23505를 '이미 보냈어요'로
create unique index if not exists place_reports_open_dup_idx
  on public.place_reports (user_id, station, place_id, reason)
  where status in ('접수', '확인 중');
alter table public.place_reports enable row level security;

drop policy if exists "place_reports: 본인 것만 읽기" on public.place_reports;
create policy "place_reports: 본인 것만 읽기" on public.place_reports
  for select to authenticated using (auth.uid() = user_id);
drop policy if exists "place_reports: 본인 이름으로만 신고" on public.place_reports;
create policy "place_reports: 본인 이름으로만 신고" on public.place_reports
  for insert to authenticated with check (auth.uid() = user_id);

-- 장난·도배 방지: 계정당 24시간에 10건, 전체 200건까지 (같은 계정 동시 요청은 줄 세움)
create or replace function public.limit_place_reports() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  perform pg_advisory_xact_lock(hashtext('place_reports:' || new.user_id::text));
  if (select count(*) from public.place_reports
       where user_id = new.user_id and created_at > now() - interval '24 hours') >= 10 then
    raise exception '신고는 하루 10건까지 보낼 수 있어요.' using errcode = 'P0001';
  end if;
  if (select count(*) from public.place_reports where user_id = new.user_id) >= 200 then
    raise exception '보낼 수 있는 신고 한도를 넘었어요.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists place_reports_limit on public.place_reports;
create trigger place_reports_limit before insert on public.place_reports
  for each row execute function public.limit_place_reports();

-- API 권한: 읽기(본인 것) + 넣을 칸만. status·user_id·created_at은 앱이 정하지 못한다. 수정·삭제 없음
revoke all on public.place_reports from anon, authenticated;
grant select on public.place_reports to authenticated;
grant insert (station, place_id, floor, place_name, place_type, reason, memo) on public.place_reports to authenticated;
