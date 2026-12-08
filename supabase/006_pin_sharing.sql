-- sub note 006: 핀 공유 켜기/끄기
-- 사용법: Supabase 대시보드 → SQL Editor → New query → 이 파일 전체를 붙여넣고 Run (한 번만 실행)
--
-- is_public = true  : 누구나 보는 핀 (지금까지의 모든 핀, 기본값)
-- is_public = false : 등록한 사람만 보는 핀 ('나만 보기')
-- 읽기 규칙을 RLS로 바꾸므로 앱 코드가 조작돼도 남의 '나만 보기' 핀은 서버가 내주지 않는다.

alter table public.pins add column if not exists is_public boolean not null default true;

drop policy if exists "pins: 누구나 읽기" on public.pins;
drop policy if exists "pins: 공개 핀은 누구나, 나만 보기 핀은 본인만 읽기" on public.pins;
create policy "pins: 공개 핀은 누구나, 나만 보기 핀은 본인만 읽기" on public.pins
  for select using (is_public or auth.uid() = owner_id);
