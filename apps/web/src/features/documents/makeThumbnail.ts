/**
 * 缩略图最长边（CSS px 的约 2×，供高清屏）。卡片显示约 300–400px 宽，取 800 足够清晰又足够小
 * （几十 KB 量级）。缩略图只为「卡片快速展示」，清晰度要求远低于原件预览。
 */
const THUMBNAIL_MAX_EDGE = 800;
const THUMBNAIL_QUALITY = 0.8;

/**
 * 从图片文件生成小 webp 缩略图（Blob）。**尽力而为**：非图片、解码失败、拿不到 canvas 上下文、
 * 浏览器不支持 canvas webp 编码等任何情况一律返回 null，由调用方跳过缩略图上传——绝不阻断原件上传，
 * 取图端点也会在无缩略图时回退原件。
 *
 * 实现取「全解码 → canvas 缩放 → 立即 close bitmap」：不用 createImageBitmap 的 resize 选项，
 * 因为它需要先知道源尺寸、且只给单边时会强制目标尺寸（小图被放大）——换取宽高比正确与更好的可移植性。
 * 内存峰值是一张解码后的源位图，与在页面里显示这张图同量级；上传是逐文件串行的（uploadFile 每文件一次），
 * 同一时刻只解一张 ⇒ 峰值有界。
 */
export async function makeThumbnail(file: File): Promise<Blob | null> {
  if (!file.type.startsWith("image/")) return null;
  if (typeof createImageBitmap !== "function") return null;
  try {
    const bitmap = await createImageBitmap(file);
    const longest = Math.max(bitmap.width, bitmap.height);
    // 只缩不放：原图本就小于上限时保持原尺寸。
    const scale = longest > THUMBNAIL_MAX_EDGE ? THUMBNAIL_MAX_EDGE / longest : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bitmap.close?.();
      return null;
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", THUMBNAIL_QUALITY),
    );
    // 不支持 webp 编码的浏览器：toBlob 可能返回 null 或退化成 image/png。只接受真正的 webp，否则放弃缩略图。
    if (!blob || blob.type !== "image/webp") return null;
    return blob;
  } catch {
    return null;
  }
}
