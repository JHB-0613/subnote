-- 011: 고장·통제 핀에 '화장실'(고장·청소·폐쇄 등으로 못 쓰는 화장실) 종류 추가 (2026-12-11 사용자 요청)
-- 009 다음에 Supabase SQL Editor에서 한 번 실행한다. 실행 전에는 '화장실' 고장 핀 저장이 실패한다(다른 종류는 그대로).
alter table public.pins drop constraint if exists pins_blocked_kind_check;
alter table public.pins add constraint pins_blocked_kind_check
  check (blocked_kind is null or blocked_kind in ('에스컬레이터', '계단', '엘리베이터', '통로', '화장실'));
