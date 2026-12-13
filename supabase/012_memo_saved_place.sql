-- sub note 012: 메모에 '저장한 시설' 연결 (2026-12-13 사용자 요청)
-- 사용법: Supabase 대시보드 → SQL Editor → New query → 이 파일 전체를 붙여넣고 Run (011 다음에 한 번만 실행)
--
-- 메모는 지금까지 관련 핀(pin_id) 하나만 고를 수 있었다. 이제 내가 저장한 역 시설(saved_places, 008)도 고를 수 있다.
-- 저장한 시설에서 빼면(행 삭제) 메모의 연결만 비워진다(on delete set null, pin_id와 같은 방식).
-- 실행 전에는 앱이 이 칸을 보내지 않으므로 메모 저장은 예전처럼 된다(시설을 고른 저장만 실패하고 안내가 나온다).
alter table public.memos
  add column if not exists saved_place_id uuid references public.saved_places (id) on delete set null;
create index if not exists memos_saved_place_idx on public.memos (saved_place_id);

-- 남의 저장한 시설 id를 넣지 못하게: 내 saved_places 행만 (RLS로 내 행만 보이므로 security definer 없이 확인된다)
create or replace function public.check_memo_saved_place()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.saved_place_id is not null and not exists (
    select 1 from public.saved_places where id = new.saved_place_id and user_id = new.owner_id
  ) then
    raise exception '내가 저장한 시설만 메모에 연결할 수 있어요.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists memos_saved_place_check on public.memos;
create trigger memos_saved_place_check before insert or update of saved_place_id on public.memos
  for each row execute function public.check_memo_saved_place();

-- ⚠️ memos는 칸 단위 권한(003)이라 새 칸도 insert·update 권한을 같이 줘야 한다
grant insert (title, body, photo_url, pin_id, saved_place_id) on public.memos to authenticated;
grant update (title, body, photo_url, pin_id, saved_place_id) on public.memos to authenticated;
