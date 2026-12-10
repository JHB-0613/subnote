// Subnote 아이콘·로고 내려받기
// 사용법 (subnote-ui 폴더에서):  node scripts/download-assets.mjs
// Node 18 이상 필요 (내장 fetch 사용). 링크는 발급 후 7일 동안만 유효해요.

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const assetsDir = join(root, "assets");
const manifest = JSON.parse(await readFile(join(assetsDir, "asset-manifest.json"), "utf8"));

let ok = 0;
const failed = [];

for (const { file, url } of manifest.assets) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) throw new Error("빈 파일");
    await writeFile(join(assetsDir, file), buf);
    ok += 1;
    console.log(`✓ ${file}`);
  } catch (err) {
    failed.push(file);
    console.log(`✗ ${file}  (${err.message})`);
  }
}

console.log(`\n완료: ${ok}개 성공, ${failed.length}개 실패`);
if (failed.length) {
  console.log(
    "실패한 파일은 링크가 만료됐을 수 있어요. 피그마에서 해당 아이콘 레이어를 선택해\n" +
      "Export → SVG(로고는 PNG 2x)로 내보낸 뒤 같은 이름으로 assets 폴더에 넣어 주세요.\n" +
      "아이콘 용도는 assets/asset-manifest.json 의 usage 항목을 보세요."
  );
  process.exitCode = 1;
}
