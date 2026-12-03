-- 닉네임(이름) 중복 금지 (2026-12-03). schema.sql·002·003·004를 실행한 프로젝트에 추가로 한 번 실행
-- SQL Editor → New query → 전체 붙여넣고 Run
--
-- 같은 이름 = 대소문자·앞뒤 공백을 무시하고 같으면 같은 이름 ('Tester' = 'tester ').
-- ⚠️ 이미 같은 이름을 쓰는 계정이 있으면 2)의 고유 규칙이 만들어지지 않는다.
--    먼저 아래 조회만 따로 실행해 보고, 결과가 있으면 그 계정들의 이름을 바꾼 뒤(마이페이지 '이름 수정' 또는
--    Table Editor → profiles) 이 파일 전체를 실행한다.
--
--   select lower(btrim(nickname)) as 이름, count(*) as 계정수, array_agg(id) as 계정
--   from public.profiles group by 1 having count(*) > 1;

-- 1) 저장하는 이름의 앞뒤 공백을 없앤다 (규칙과 화면 표시를 맞추려고). 이미 있는 값도 정리
update public.profiles set nickname = btrim(nickname) where nickname <> btrim(nickname);

-- 2) 고유 규칙: 서버가 마지막으로 막는다 (동시에 가입해도 하나만 성공)
create unique index if not exists profiles_nickname_unique
  on public.profiles (lower(btrim(nickname)));

-- 3) 이 이름을 쓸 수 있는지 미리 확인 (가입 전·이름 수정 전에 앱이 부른다).
--    로그인한 사람은 자기 이름은 '사용 가능'으로 본다. 프로필(닉네임)은 원래 누구나 읽을 수 있어 새로 드러나는 정보는 없다
create or replace function public.nickname_available(name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select char_length(btrim(coalesce(name, ''))) between 1 and 20
     and not exists (
       select 1 from public.profiles p
       where lower(btrim(p.nickname)) = lower(btrim(name))
         and p.id is distinct from auth.uid()
     );
$$;

revoke all on function public.nickname_available(text) from public;
grant execute on function public.nickname_available(text) to anon, authenticated;
