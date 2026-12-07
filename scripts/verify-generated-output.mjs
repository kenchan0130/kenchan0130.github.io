import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import sharp from "sharp";
import { isPublicPost } from "../src/lib/publication.ts";

const root = process.cwd();
const contentDirectory = path.join(root, "src", "content", "posts");
const distDirectory = path.join(root, "dist");
const postDirectory = path.join(distDirectory, "post");

const publishedSlugs = [];
const unpublishedSlugs = [];
for (const file of (await readdir(contentDirectory))
  .filter((name) => name.endsWith(".mdx"))
  .sort()) {
  const slug = path.basename(file, ".mdx");
  const { data } = matter(await readFile(path.join(contentDirectory, file), "utf8"));
  (isPublicPost(data) ? publishedSlugs : unpublishedSlugs).push(slug);
}

const generatedSlugs = (await readdir(postDirectory))
  .filter((name) => name.endsWith(".html"))
  .map((name) => path.basename(name, ".html"))
  .sort();
const missing = publishedSlugs.filter((slug) => !generatedSlugs.includes(slug));
const unexpected = generatedSlugs.filter((slug) => !publishedSlugs.includes(slug));
const errors = [
  ...missing.map((slug) => `公開記事が生成されていません: ${slug}`),
  ...unexpected.map((slug) => `未公開の記事ページが生成されています: ${slug}`),
];

async function collectHtmlFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectHtmlFiles(target)));
    } else if (entry.name.endsWith(".html")) {
      files.push(target);
    }
  }
  return files;
}

for (const file of await collectHtmlFiles(distDirectory)) {
  const html = await readFile(file, "utf8");
  if (/href="\/post\/[^"]*\.html"/.test(html)) {
    errors.push(`記事へのリンクに.htmlが含まれています: ${path.relative(root, file)}`);
  }
  if (/<p\b[^>]*>\s*<figure\b/.test(html)) {
    errors.push(`p要素内にfigure要素が生成されています: ${path.relative(root, file)}`);
  }
  if (/data-language="d2"/.test(html)) {
    errors.push(
      `D2図が描画されずにコードブロックとして出力されています: ${path.relative(root, file)}`,
    );
  }
  if (path.relative(distDirectory, file).startsWith(`post${path.sep}`)) {
    const tables = html.match(/<table\b/g)?.length ?? 0;
    const wrappedTables =
      html.match(/<div class="table-scroll" tabindex="0"><table\b/g)?.length ?? 0;
    if (tables !== wrappedTables) {
      errors.push(
        `記事の表がスクロール用のラッパーで包まれていません: ${path.relative(root, file)}`,
      );
    }
  }
  for (const [svg] of html.matchAll(/<svg\b(?:[^>"]|"[^"]*")*>/g)) {
    if (!svg.includes(" data-d2-version=")) continue;
    if (!/\srole="img"/.test(svg) || !/\saria-label="[^"]+"/.test(svg)) {
      errors.push(`D2図に代替テキストがありません: ${path.relative(root, file)}`);
    }
  }
}

const feedXml = await readFile(path.join(distDirectory, "feed.xml"), "utf8");
for (const [, url] of feedXml.matchAll(/<(?:link|guid[^>]*)>([^<]+)<\/(?:link|guid)>/g)) {
  const { pathname } = new URL(url);
  if (pathname === "/") continue;
  if (pathname.endsWith("/")) {
    errors.push(`RSSのリンクの末尾にスラッシュがあります: ${url}`);
    continue;
  }
  try {
    await access(path.join(distDirectory, `${pathname}.html`));
  } catch {
    errors.push(`RSSのリンク先のページが生成されていません: ${url}`);
  }
}

const resumeHtml = await readFile(path.join(distDirectory, "profile", "resume.html"), "utf8");
if (!resumeHtml.includes('<meta name="format-detection" content="telephone=no">')) {
  errors.push("Resumeページで電話番号の自動検出が無効になっていません");
}

for (const slug of ["default", ...publishedSlugs]) {
  try {
    await access(path.join(distDirectory, "og", `${slug}.png`));
  } catch {
    errors.push(`OGPが生成されていません: ${slug}`);
  }
}

// OGP画像のレイアウトは`src/lib/og.ts`に合わせる。1200x630の画像に、左右72px・上下64pxの余白を取り、
// 右下の余白の内側に72pxのロゴを置いている。
const ogBackground = [0x0d, 0x11, 0x17];
const ogPadding = { x: 72, y: 64 };
const ogLogoSize = 72;
const expectedLogo = await sharp(path.join("public", "assets", "icons", "logo.png"))
  .resize(ogLogoSize, ogLogoSize)
  .flatten({ background: "#0d1117" })
  .removeAlpha()
  .raw()
  .toBuffer();

for (const slug of ["default", ...publishedSlugs]) {
  const file = path.join(distDirectory, "og", `${slug}.png`);
  let image;
  try {
    image = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch {
    continue;
  }
  const { data, info } = image;
  if (info.width !== 1200 || info.height !== 630) {
    errors.push(
      `OGPの画像の大きさが1200x630ではありません: ${slug}（${info.width}x${info.height}）`,
    );
    continue;
  }
  const difference = (x, y, color) => {
    const offset = (y * info.width + x) * 3;
    return (
      Math.abs(data[offset] - color[0]) +
      Math.abs(data[offset + 1] - color[1]) +
      Math.abs(data[offset + 2] - color[2])
    );
  };

  // 余白に何か描かれていれば、要素が画像の外へはみ出している。
  let overflowPixels = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const inside =
        x >= ogPadding.x &&
        x < info.width - ogPadding.x &&
        y >= ogPadding.y &&
        y < info.height - ogPadding.y;
      if (!inside && difference(x, y, ogBackground) > 12) {
        overflowPixels += 1;
      }
    }
  }
  if (overflowPixels > 0) {
    errors.push(`OGPの余白に描画がはみ出しています: ${slug}（${overflowPixels}px）`);
  }

  // ロゴを縮小した画像と、右下のロゴの位置の画素を比べる。縮小の方法の違いで差がわずかに出るため、平均で判定する。
  const logoLeft = info.width - ogPadding.x - ogLogoSize;
  const logoTop = info.height - ogPadding.y - ogLogoSize;
  let logoDifference = 0;
  for (let y = 0; y < ogLogoSize; y += 1) {
    for (let x = 0; x < ogLogoSize; x += 1) {
      const offset = (y * ogLogoSize + x) * 3;
      logoDifference += difference(logoLeft + x, logoTop + y, [
        expectedLogo[offset],
        expectedLogo[offset + 1],
        expectedLogo[offset + 2],
      ]);
    }
  }
  if (logoDifference / (ogLogoSize * ogLogoSize * 3) > 10) {
    errors.push(`OGPの右下にロゴが表示されていません: ${slug}`);
  }
}

for (const slug of unpublishedSlugs) {
  try {
    await access(path.join(distDirectory, "og", `${slug}.png`));
    errors.push(`未公開記事のOGPが生成されています: ${slug}`);
  } catch {
    // 下書きの公開ファイルが存在しないことを確認している。
  }
}

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Verified ${publishedSlugs.length} generated article pages.`);
}
