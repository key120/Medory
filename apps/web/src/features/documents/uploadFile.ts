import {
  ACCEPTED_MIME_TYPES,
  MAX_FILE_BYTES,
  type AcceptedMimeType,
  type CompleteResponse,
  type ParseStatus,
  type PresignResponse,
} from "@medory/shared";
import { api } from "@/lib/api";
import { sha256Hex } from "@/lib/sha256";

export type UploadPhase = "preparing" | "uploading" | "completing" | "queued" | "duplicate";

export interface UploadResult {
  documentId: string;
  duplicate: boolean;
  duplicateStatus: ParseStatus | null;
}

/**
 * HEIC → JPEG。必须在计算 size/hash 之前完成：presign 提交的值要描述**实际上传的字节**，
 * 否则 complete 的服务端重算校验必然不一致。type 为空的系统导出文件按扩展名兜底识别。
 *
 * heic2any 在模块顶层就 new Worker() 并带上 libheif wasm，所以只在真的遇到 HEIC 时
 * 动态导入 —— 否则每个引用本模块的页面都会白付这份体积与一个常驻 worker。
 */
async function normalizeFile(file: File): Promise<File> {
  const isHeic = file.type === "image/heic" || /\.heic$/i.test(file.name);
  if (!isHeic) return file;
  const { default: heic2any } = await import("heic2any");
  const converted = await heic2any({ blob: file, toType: "image/jpeg", quality: 0.9 });
  const blob = Array.isArray(converted) ? converted[0] : converted;
  return new File([blob], file.name.replace(/\.heic$/i, ".jpg"), { type: "image/jpeg" });
}

/**
 * 直传 R2 并汇报进度。用 XMLHttpRequest 而非 fetch：fetch 没有标准的上传进度事件。
 * 只设 Content-Type —— presigned PUT 的签名恰好覆盖这一个头，多设会导致签名不匹配。
 */
function putWithProgress(url: string, file: File, onProgress: (percent: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", file.type);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`R2_UPLOAD_${xhr.status}`));
    xhr.onerror = () => reject(new Error("R2_UPLOAD_NETWORK"));
    xhr.send(file);
  });
}

/**
 * 单文件上传全流程：转码 → 本地校验 → presign → 直传 → complete。
 * 失败后**不自动重试** presigned PUT（签名可能已过期，且 D1 已有 pending 行）；
 * UI 侧「重试上传」重新走 presign，同 hash 会命中既有 pending 行并重新签名。
 */
export async function uploadFile(
  memberId: string,
  source: File,
  onProgress: (phase: UploadPhase, percent: number) => void
): Promise<UploadResult> {
  onProgress("preparing", 0);
  const file = await normalizeFile(source);

  // 本地先挡：不支持的类型与非法大小不该占用 presign 与 D1 行
  if (!(ACCEPTED_MIME_TYPES as readonly string[]).includes(file.type as AcceptedMimeType)) {
    throw new Error("UNSUPPORTED_FILE_TYPE");
  }
  if (file.size <= 0 || file.size > MAX_FILE_BYTES) throw new Error("FILE_SIZE_INVALID");

  const sha256 = await sha256Hex(file);
  const presign = await api.post<PresignResponse>(`/api/members/${memberId}/documents/presign`, {
    file_name: file.name,
    mime_type: file.type,
    size_bytes: file.size,
    sha256,
  });

  if (presign.duplicate || !presign.upload_url) {
    onProgress("duplicate", 100);
    return {
      documentId: presign.document_id,
      duplicate: true,
      duplicateStatus: presign.duplicate_parse_status,
    };
  }

  onProgress("uploading", 0);
  await putWithProgress(presign.upload_url, file, (percent) => onProgress("uploading", percent));

  onProgress("completing", 100);
  await api.post<CompleteResponse>(`/api/members/${memberId}/documents/${presign.document_id}/complete`);
  onProgress("queued", 100);
  return { documentId: presign.document_id, duplicate: false, duplicateStatus: null };
}
