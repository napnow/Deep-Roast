import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// 新界面需与线上（master 旧界面）功能对齐：这些入口被误删时测试会失败
test("redesign studio keeps feature parity with the classic workspace", () => {
  const studio = readFileSync("src/components/Redesign/RedesignStudio.tsx", "utf8");
  assert.match(studio, /<CustomRatioEditor/);
  assert.match(studio, /<CustomPixelEditor/);
  assert.match(studio, /isGptImageModel\(activeModel\)/);
  assert.match(studio, /copyText\(preview\.prompt\)/);
  assert.match(studio, /downloadImage\(preview, signal\)/);
  assert.match(studio, /downloadImage\(image, signal\)/);
  assert.match(studio, /deleteFromPreview\(preview\)/);
  assert.match(studio, /原图加载失败/);
  assert.match(studio, /网络连接中断/);
  assert.match(studio, /尚未配置生图模型/);
  assert.doesNotMatch(studio, /href=\{(image|preview)\.imageUrl\} download/);
  assert.match(studio, /resolveMobileComposerDrag/);
  assert.match(studio, /rd-composer__handle/);
  assert.match(studio, /rd-composer__compact/);
  assert.match(studio, /is-composer-collapsed/);
  assert.match(studio, /onImageModelChange=\{setEditSelectedModel\}/);
  assert.match(studio, /model:\s*editActiveModel/);
  assert.match(studio, /deleteBusyRef/);

  const shellCss = readFileSync("src/app/redesign-shell.css", "utf8");
  assert.match(
    shellCss,
    /\.rd-composer\.is-sheet \.rd-composer__expandable\{display:flex;flex-direction:column;flex:1 1 auto;min-height:0\}/,
  );
  assert.match(shellCss, /\.rd-go:not\(:has\(\.rd-go__cost\)\)\{padding:0 18px;justify-content:center/);
  assert.match(shellCss, /\.rd-go\.is-stop\{padding:0 16px 0 14px;justify-content:center/);
  assert.match(shellCss, /\.rd-lb-prompt\{[^}]*overflow-y:auto/);
  assert.match(shellCss, /\.rd-bp\.is-clamped\{[^}]*-webkit-line-clamp:3/);
  assert.match(shellCss, /\.rd-card\.is-row\.is-portrait\.is-solo\{height:var\(--rd-row-portrait-solo-h\)\}/);
  assert.match(studio, /className="rd-go is-stop"/);
  assert.match(studio, /className="rd-go rd-go--compact is-stop"/);
  assert.match(studio, /<Lightbox/);
  const lightbox = readFileSync("src/components/ui/Lightbox.tsx", "utf8");
  assert.match(lightbox, /className="rd-lightbox-dialog"/);
  assert.match(studio, /className="rd-lb-prompt"/);
  assert.match(studio, /className="rd-bp-toggle"/);
  const groupRoute = readFileSync(
    "src/app/api/image-history/version-group/[groupId]/route.ts",
  );
  assert.match(groupRoute.toString(), /privateNoStore\(/);
});

test("studio, img2img panel, and infinite canvas allow Gemini and Nano Banana 3 image editing", () => {
  const studio = readFileSync("src/components/Redesign/RedesignStudio.tsx", "utf8");
  const img2img = readFileSync("src/components/ImageGen/Img2ImgPanel.tsx", "utf8");
  const canvasPage = readFileSync("src/app/studio/canvas/page.tsx", "utf8");
  const canvasPanel = readFileSync("src/components/ImageGen/CanvasPromptPanel.tsx", "utf8");
  const infiniteCanvas = readFileSync("src/components/ImageGen/InfiniteImageCanvas.tsx", "utf8");

  assert.doesNotMatch(studio, /nonGeminiModelIds/);
  assert.match(studio, /sourceModel/);
  assert.match(img2img, /mapImageSizeToModelOption/);
  assert.doesNotMatch(canvasPage, /nonGemini/);
  assert.match(canvasPage, /extraReferenceImages/);
  assert.doesNotMatch(canvasPanel, /!isGeminiImageModel/);
  assert.match(canvasPanel, /normalizeImageSizeSelection\(\s*mapImageSizeToModelOption\(current\.size, value\)/);
  assert.doesNotMatch(infiniteCanvas, /nonGeminiModels/);

  const editRoute = readFileSync("src/app/api/image-edit/route.ts", "utf8");
  const editBatchRoute = readFileSync("src/app/api/image-edit/batch/route.ts", "utf8");
  assert.match(editRoute, /IMAGE_GENERATION_CANCELLED/);
  assert.match(editBatchRoute, /IMAGE_GENERATION_CANCELLED/);
});

test("composer toolbar keeps Gemini model pills compact and avoids disabled-border width shift", () => {
  const studio = readFileSync("src/components/Redesign/RedesignStudio.tsx", "utf8");
  const shellCss = readFileSync("src/app/redesign-shell.css", "utf8");

  assert.match(studio, /getImageModelLabel\(activeModel\)/);
  assert.match(
    shellCss,
    /\.rd-go\{[^}]*border:1px solid transparent/,
    ".rd-go must reserve its 1px border in enabled state so :disabled never shifts toolbar width",
  );
  assert.match(shellCss, /\.rd-popwrap\.is-model\{[^}]*max-width:184px/);
  assert.match(shellCss, /\.rd-popwrap\.is-model \.rd-tok b\{max-width:120px\}/);
});
