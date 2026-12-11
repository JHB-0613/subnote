-- sub note 008: 역 시설(출구·가게·화장실 등) 저장 (2026-12-11)
-- 사용법: Supabase 대시보드 → SQL Editor → New query → 이 파일 전체를 붙여넣고 Run (007 다음에 한 번만 실행)
--
-- 시설은 DB가 아니라 앱의 자료 파일(reference/<역>/B1_facilities.json 등)에 있어서 외래키가 없다.
-- 그래서 시설 id(예 'B1-12', 자료 순서라 바뀔 수 있음)와 함께 층·이름·종류·좌표를 같이 적어 두고,
-- 앱은 id가 가리키는 시설의 이름이 다르면 같은 층·같은 이름 중 가장 가까운 시설로 찾는다.
-- 본인 것만 읽기·추가·삭제(수정 없음). 계정을 지우면 cascade로 함께 지워진다(004 delete_my_account).
create table if not exists public.saved_places (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users (id) on delete cascade default auth.uid(),
  station    text not null check (char_length(station) between 1 and 40),
  place_id   text not null check (char_length(place_id) between 1 and 40),
  floor      text not null check (char_length(floor) between 1 and 10),
  name       text not null check (char_length(name) between 1 and 80),
  type       text not null check (char_length(type) between 1 and 40),
  x          double precision not null check (x between -10000 and 10000),
  z          double precision not null check (z between -10000 and 10000),
  created_at timestamptz not null default now()
);
create index if not exists saved_places_user_idx on public.saved_places (user_id, created_at desc);
alter table public.saved_places enable row level security;

drop policy if exists "saved_places: 본인 것만 읽기" on public.saved_places;
create policy "saved_places: 본인 것만 읽기" on public.saved_places
  for select to authenticated using (auth.uid() = user_id);
drop policy if exists "saved_places: 본인 것만 추가" on public.saved_places;
create policy "saved_places: 본인 것만 추가" on public.saved_places
  for insert to authenticated with check (auth.uid() = user_id);
drop policy if exists "saved_places: 본인 것만 삭제" on public.saved_places;
create policy "saved_places: 본인 것만 삭제" on public.saved_places
  for delete to authenticated using (auth.uid() = user_id);

-- 계정당 개수 제한 (pins·memos의 003 제한과 같은 이유, 이 표는 칸 이름이 user_id라 따로)
create or replace function public.enforce_saved_places_limit()
returns trigger language plpgsql set search_path = public as $$
begin
  if (select count(*) from public.saved_places where user_id = new.user_id) >= 500 then
    raise exception '저장할 수 있는 장소 개수(500곳)를 넘었어요.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists saved_places_limit on public.saved_places;
create trigger saved_places_limit before insert on public.saved_places
  for each row execute function public.enforce_saved_places_limit();

-- API 권한: 필요한 만큼만. id·user_id·created_at은 기본값으로만 채워지게 칸 단위로 준다
revoke all on public.saved_places from anon, authenticated;
grant select, delete on public.saved_places to authenticated;
grant insert (station, place_id, floor, name, type, x, z) on public.saved_places to authenticated;
