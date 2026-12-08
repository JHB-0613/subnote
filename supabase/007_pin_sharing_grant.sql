-- sub note 007: 006(핀 공유)의 빠진 권한
-- 사용법: Supabase 대시보드 → SQL Editor → New query → 이 파일 전체를 붙여넣고 Run (006 다음에 한 번만 실행)
--
-- 003_security_hardening.sql이 pins에 등록·수정할 수 있는 칸을 하나하나 정해 두었다(칸 단위 권한).
-- 006에서 만든 is_public 칸은 그 목록에 없어서, 공유 설정을 넣어 저장하면 'permission denied for table pins'가 난다.
grant insert (is_public), update (is_public) on public.pins to authenticated;
