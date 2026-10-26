/**
 * 缩略图最长边（CSS px 的约 1.5×，供高清屏）。卡片显示约 300–400px 宽，600 足够清晰又足够小。
 * 缩略图只为「卡片快速展示」，清晰度要求远低于原件预览。
 *
 * 600 而非 800 的理由（真实浏览器实测 36 张生产图）：
 * Safari 的 JPEG 编码器比 Chrome 慢 2–2.5 倍（同参数同图），800px/q0.65 在 Safari 上要 95KB、
 * Chrome 44KB；600px/q0.65 则两端分别 59KB / 29KB，**都比 WebP 时代的 800px 产物（约 43KB）
 * 更小或持平**，不必为了迁就 Safari 牺牲清晰度。
 */
export const THUMBNAIL_MAX_EDGE = 600;
/** JPEG 编码质量。0.65 是「肉眼无明显损失」与体积的平衡点。 */
const THUMBNAIL_QUALITY = 0.65;
/**
 * 缩略图 MIME。
 *
 * **必须是 JPEG 而不是 WebP**：Safari / WebKit 全系**没有 canvas WebP 编码器**——
 * `canvas.toBlob(cb, "image/webp")` 不报错，而是**静默退化成 image/png**。
 * 旧实现用 `blob.type !== "image/webp"` 做严格判据，于是 iOS 设备上整条缩略图链路
 * 返回 null、卡片只能回退拉 4MB 原件（2026-10-24 线上实测：8 张 iPhone 照片全部无缩略图，
 * 而同期 Chrome 上传的 25 张全部正常，且产物与 Chrome 逐字节一致）。
 * WebKit 能**解码** WebP，只是不能**编码**，所以「用 WebP 存」这条路在 Safari 端走不通。
 * JPEG 是 canvas 编码器的跨浏览器公约数（Safari/Chrome/WebKit 全部实测通过）。
 */
const THUMBNAIL_MIME = "image/jpeg";

/**
 * 从图片文件生成小 JPEG 缩略图（Blob）。**尽力而为**：非图片、解码失败、拿不到 canvas 上下文、
 * 浏览器不支持 JPEG 编码等任何情况一律返回 null，由调用方跳过缩略图上传——绝不阻断原件上传，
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
    // JPEG 没有 alpha 通道：透明区域会被编码成黑色。先铺一层白底，PNG 透明区才不会变黑。
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close?.();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, THUMBNAIL_MIME, THUMBNAIL_QUALITY),
    );
    // 不支持该编码的浏览器：toBlob 可能返回 null 或退化成别的格式。只接受真正的 JPEG，否则放弃缩略图。
    if (!blob || blob.type !== THUMBNAIL_MIME) return null;
    return blob;
  } catch {
    return null;
  }
}
