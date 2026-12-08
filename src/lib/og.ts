import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import satori from "satori";
import { html } from "satori-html";
import sharp from "sharp";
import { CACHE_DIR } from "../config/build.ts";

let fontPromise: Promise<ArrayBuffer> | undefined;
let logoPromise: Promise<string> | undefined;

async function getFont(): Promise<ArrayBuffer> {
  fontPromise ??= readFile(
    path.join(process.cwd(), "scripts", "assets", "NotoSansCJKjp-Regular.otf"),
  ).then((buffer) => buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  return fontPromise;
}

async function getLogo(): Promise<string> {
  logoPromise ??= readFile(path.join(process.cwd(), "public", "assets", "icons", "logo.png")).then(
    (buffer) => `data:image/png;base64,${buffer.toString("base64")}`,
  );
  return logoPromise;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export interface OgOptions {
  title: string;
  category?: string;
  date?: string;
}

// Xのカードは画像の下部にタイトルを重ねて表示するため、下の余白を広く取り、フッターがその下に隠れないようにする。
export async function createOgImage({ title, category = "Blog", date = "" }: OgOptions) {
  const fontData = await getFont();
  const fonts = [
    { name: "Noto Sans JP", data: fontData, weight: 400 as const, style: "normal" as const },
  ];
  const logo = await getLogo();
  const markup = html(`
    <div style="box-sizing:border-box;height:100%;width:100%;display:flex;flex-direction:column;justify-content:space-between;background:#0d1117;color:#f0f6fc;padding:64px 72px 120px;font-family:Noto Sans JP">
      <div style="display:flex;align-items:center;gap:16px;color:#79c0ff;font-size:26px">
        <span style="display:flex;border:1px solid #3d444d;border-radius:999px;padding:7px 18px">${escapeHtml(category)}</span>
        <span style="display:flex;color:#9198a1">${escapeHtml(date)}</span>
      </div>
      <div style="display:flex;font-size:58px;font-weight:400;line-height:1.35;letter-spacing:-2px;max-width:1040px">${escapeHtml(title)}</div>
      <div style="display:flex;align-items:center;justify-content:space-between;border-top:1px solid #3d444d;padding-top:28px">
        <span style="display:flex;font-size:27px;color:#c9d1d9">kenchan0130 blog</span>
        <img src="${logo}" style="width:72px;height:72px" />
      </div>
    </div>
  `);
  // フォントにない文字は、satoriがloadAdditionalAssetで代わりのフォントを求めたうえで描画を省く。
  // 文字が欠けた画像を公開しないよう、求められた文字を集めてビルドを失敗させる。
  const missingSegments: string[] = [];
  const svg = await satori(markup as never, {
    width: 1200,
    height: 630,
    fonts,
    loadAdditionalAsset: async (_languageCode: string, segment: string) => {
      missingSegments.push(segment);
      return [];
    },
  });
  if (missingSegments.length > 0) {
    throw new Error(
      `OGP画像のフォントにない文字があります: ${[...new Set(missingSegments)].join(", ")}（${title}）`,
    );
  }
  // 背景が単色で文字とロゴだけの画像のため、256色のパレットにしても見た目は変わらず、ファイルは約半分になる。
  return sharp(Buffer.from(svg))
    .removeAlpha()
    .png({ compressionLevel: 9, palette: true })
    .toBuffer();
}

// OGP画像の生成はsatoriがCJKフォントを解析するため1枚0.5秒以上かかる。ビルドのたびに作り直さないよう、
// 生成した画像をAstroのcacheDirに残して再利用する。CIではactions/cacheでこのディレクトリを持ち越す。
// ファイル名に、記事ごとの入力と、描画結果に影響する素材と依存のバージョンのハッシュを含める。
// そのため、どれかが変われば別のファイル名になり、古い画像を返すことはない。
const cacheDirectory = path.join(process.cwd(), CACHE_DIR, "og");
const cacheVersion = 1;
const rendererPackages = ["satori", "satori-html", "sharp"];
let rendererHashPromise: Promise<string> | undefined;

async function getRendererHash(): Promise<string> {
  rendererHashPromise ??= (async () => {
    const hash = createHash("sha256");
    for (const file of [
      path.join("scripts", "assets", "NotoSansCJKjp-Regular.otf"),
      path.join("public", "assets", "icons", "logo.png"),
      path.join("src", "lib", "og.ts"),
    ]) {
      hash.update(await readFile(path.join(process.cwd(), file)));
    }
    for (const name of rendererPackages) {
      const manifest = await readFile(
        path.join(process.cwd(), "node_modules", name, "package.json"),
        "utf8",
      );
      hash.update(`${name}@${JSON.parse(manifest).version}`);
    }
    return hash.digest("hex");
  })();
  return rendererHashPromise;
}

export async function getOgImage(slug: string, options: OgOptions): Promise<Buffer> {
  const hash = createHash("sha256")
    .update(
      JSON.stringify({ version: cacheVersion, renderer: await getRendererHash(), ...options }),
    )
    .digest("hex")
    .slice(0, 16);
  const cacheFile = `${slug}.${hash}.png`;
  const cachePath = path.join(cacheDirectory, cacheFile);
  try {
    return await readFile(cachePath);
  } catch {
    // キャッシュがなければ生成する。
  }
  const image = await createOgImage(options);
  await mkdir(cacheDirectory, { recursive: true });
  // 同じ記事の古い画像を消し、キャッシュが記事の数より増えないようにする。
  for (const file of await readdir(cacheDirectory)) {
    if (file.startsWith(`${slug}.`) && file !== cacheFile) {
      await rm(path.join(cacheDirectory, file), { force: true });
    }
  }
  // 書き込みの途中で中断されても壊れた画像がキャッシュに残らないよう、一時ファイルから置き換える。
  const temporaryPath = `${cachePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, image);
  await rename(temporaryPath, cachePath);
  return image;
}
