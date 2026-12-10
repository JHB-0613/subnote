# Subnote UI 데이터 패키지

피그마 "Subnote 프로토타입" Page 1의 9개 화면을 HTML·CSS로 옮긴 패키지예요.
기능 코드는 들어 있지 않고 **화면 모양(UI)만** 담았어요.

## 폴더 구성

| 경로 | 내용 |
|---|---|
| `css/tokens.css` | 색상·글꼴·모서리·그림자·그라디언트 변수 (디자인 토큰) |
| `css/components.css` | 헤더, 버튼, 카드, 지도 컨트롤, 바텀시트 등 공통 부품 |
| `css/screens.css` | 화면별 스타일 (01~09 순서) |
| `screens/*.html` | 화면별 마크업 9개 |
| `data/tokens.json` | 디자인 토큰을 JSON으로 정리한 파일 |
| `data/screens.json` | 화면 ↔ HTML 파일 ↔ 피그마 프레임 대응표 |
| `assets/asset-manifest.json` | 아이콘·로고 43개 목록, 다운로드 링크, 용도 |
| `scripts/download-assets.mjs` | 아이콘·로고 일괄 다운로드 스크립트 |
| `index.html` | 9개 화면 한 번에 미리보기 |

## 가장 먼저 할 일: 아이콘 내려받기

아이콘과 로고 파일은 피그마 임시 링크로만 받을 수 있어서 패키지에 직접 넣지 못했어요.
**링크는 2026-12-18 전후로 만료**되니 그 전에 한 번 실행해 주세요. (Node 18 이상)

```bash
cd subnote-ui
node scripts/download-assets.mjs
```

`assets/` 폴더에 SVG 42개와 `logo.png`가 생기면 `index.html`을 열어 확인하세요.
링크가 만료됐다면 피그마에서 해당 레이어를 Export(SVG, 로고는 PNG 2x)해서
`asset-manifest.json`에 적힌 파일 이름 그대로 `assets/`에 넣으면 돼요.

## 적용 방법

자세한 단계는 함께 드린 **적용 가이드** 문서를 보세요. 요약하면:

1. `css/`와 `assets/`를 앱 프로젝트에 복사하고 CSS 3개를 `<link>`로 연결
2. 화면 하나씩, 기존 HTML의 **id·이벤트용 class·name 속성은 그대로 두고** 구조와 class만 `screens/*.html`처럼 바꾸기
3. 지도 자리(`.sn-map__canvas`)에는 기존 지도 요소를 넣기
4. 화면마다 피그마 스크린샷과 비교하기

## 참고

- 모든 클래스는 `sn-` 접두사라 기존 CSS와 이름이 겹치지 않아요.
- 화면 폭은 피그마 프레임과 같은 402px 기준이고, 더 좁은 화면에서는 늘었다 줄었다 해요.
- 지도 위 마커와 역 포인트 좌표(`style="left/top"`)는 피그마 위치를 그대로 옮긴 예시예요. 실제 앱에서는 지도 좌표로 계산한 값을 넣으세요.
