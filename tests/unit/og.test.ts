import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { createOgImage } from "../../src/lib/og.ts";

// src/lib/og.tsのレイアウトに合わせる。1200x630の画像に、左右72px、上64px、下120pxの余白を取り、
// 右下の余白の内側に72pxのロゴを置いている。下の余白は、Xのカードでタイトルが重なる範囲を空けるためのもの。
const width = 1200;
const height = 630;
const padding = { x: 72, top: 64, bottom: 120 };
const logoSize = 72;
const background = [0x0d, 0x11, 0x17];

async function readPixels(image: Buffer) {
  const { data, info } = await sharp(image)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const difference = (x: number, y: number, color: number[]) => {
    const offset = (y * info.width + x) * 3;
    return (
      Math.abs((data[offset] ?? 0) - (color[0] ?? 0)) +
      Math.abs((data[offset + 1] ?? 0) - (color[1] ?? 0)) +
      Math.abs((data[offset + 2] ?? 0) - (color[2] ?? 0))
    );
  };
  return { info, difference };
}

test("長いタイトルでも余白に描画がはみ出さず、右下にロゴが表示される", async () => {
  const image = await createOgImage({
    title:
      "Microsoft IntuneでWindowsのレジストリに値を配布・設定したいときに知っておきたい方法の違い",
    category: "system-administration",
    date: "2026-12-08",
  });
  const { info, difference } = await readPixels(image);
  assert.equal(info.width, width);
  assert.equal(info.height, height);

  let overflowPixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inside =
        x >= padding.x && x < width - padding.x && y >= padding.top && y < height - padding.bottom;
      if (!inside && difference(x, y, background) > 12) {
        overflowPixels += 1;
      }
    }
  }
  assert.equal(overflowPixels, 0, "余白に描画がはみ出しています");

  // 縮小の方法の違いで画素にわずかな差が出るため、ロゴを縮小した画像との差の平均で判定する。
  const expectedLogo = await sharp(path.join("public", "assets", "icons", "logo.png"))
    .resize(logoSize, logoSize)
    .flatten({ background: "#0d1117" })
    .removeAlpha()
    .raw()
    .toBuffer();
  const logoLeft = width - padding.x - logoSize;
  const logoTop = height - padding.bottom - logoSize;
  let logoDifference = 0;
  for (let y = 0; y < logoSize; y += 1) {
    for (let x = 0; x < logoSize; x += 1) {
      const offset = (y * logoSize + x) * 3;
      logoDifference += difference(logoLeft + x, logoTop + y, [
        expectedLogo[offset] ?? 0,
        expectedLogo[offset + 1] ?? 0,
        expectedLogo[offset + 2] ?? 0,
      ]);
    }
  }
  assert.ok(logoDifference / (logoSize * logoSize * 3) <= 10, "右下にロゴが表示されていません");
});

test("フォントにない文字を含むタイトルはエラーになる", async () => {
  await assert.rejects(
    createOgImage({ title: "絵文字😀を含むタイトル" }),
    /フォントにない文字があります: 😀/,
  );
});
