import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import { ACCEPTED_MIME_TYPES, MAX_FILE_BYTES, MAX_FILES_PER_BATCH } from "@medory/shared";
import { cn } from "@/lib/utils";
import { expandPdfFiles } from "./expandPdf";

interface UploadDropzoneProps {
  onFiles: (files: File[]) => void;
  disabled?: boolean;
}

const MAX_FILE_MB = Math.round(MAX_FILE_BYTES / (1024 * 1024));

/** 本地预筛：把明显不合格的文件挡在 presign 之前，逐个给出可读理由。 */
function screenFiles(files: File[]): { accepted: File[]; errors: string[] } {
  const accepted: File[] = [];
  const errors: string[] = [];
  for (const file of files) {
    if (!(ACCEPTED_MIME_TYPES as readonly string[]).includes(file.type)) {
      errors.push(`${file.name}：不支持的文件类型`);
      continue;
    }
    if (file.size <= 0 || file.size > MAX_FILE_BYTES) {
      errors.push(`${file.name}：超过 ${MAX_FILE_MB}MB 或为空文件`);
      continue;
    }
    accepted.push(file);
  }
  return { accepted, errors };
}

export function UploadDropzone({ onFiles, disabled = false }: UploadDropzoneProps) {
  const [dragging, setDragging] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [converting, setConverting] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function submit(list: FileList | File[] | null) {
    if (disabled || converting || !list) return; // 转换在途时不接受新提交（含拖放，input disabled 挡不住它）
    const files = Array.from(list);
    if (files.length === 0) return;

    if (files.length > MAX_FILES_PER_BATCH) {
      setErrors([`一次最多上传 ${MAX_FILES_PER_BATCH} 份，请分批选择`]);
      return;
    }
    const { accepted, errors: rejected } = screenFiles(files);
    if (inputRef.current) inputRef.current.value = ""; // 允许再次选择同一文件
    if (accepted.length === 0) {
      setErrors(rejected);
      return;
    }

    // 图片型 PDF 在此逐页转图片（懒加载 pdfjs）；文字版 PDF 与图片原样通过。
    setConverting(true);
    const { files: expanded, failures } = await expandPdfFiles(accepted);
    setConverting(false);
    setErrors([...rejected, ...failures.map((f) => `${f.fileName}：${f.reason}`)]);
    if (expanded.length > 0) onFiles(expanded);
  }

  return (
    <div>
      <label
        data-testid="upload-dropzone"
        onDragOver={(event) => {
          event.preventDefault();
          if (!disabled) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          submit(event.dataTransfer?.files ?? null);
        }}
        className={cn(
          // 尺寸类在两态间保持一致：拖入只换边框/底色，绝不改尺寸，否则整块会跳动
          "flex min-h-40 cursor-pointer flex-col items-center justify-center gap-3 rounded-card border-2 border-dashed px-6 py-8 transition-colors",
          dragging ? "border-accent bg-green-light/50" : "border-black/15 bg-card hover:border-accent/60",
          (disabled || converting) && "cursor-not-allowed opacity-60"
        )}
      >
        {/* sr-only input：原生 label 关联使点击与键盘 Enter/Space 都能打开选择器 */}
        <input
          ref={inputRef}
          className="sr-only"
          type="file"
          multiple
          accept={ACCEPTED_MIME_TYPES.join(",")}
          aria-label="选择医疗资料文件"
          disabled={disabled || converting}
          onChange={(event) => submit(event.target.files)}
        />
        <Upload className="h-7 w-7 text-brand" aria-hidden />
        <div className="text-center">
          <p className="font-semibold text-ink">拖入医疗资料，或点击选择</p>
          <p className="mt-1 text-sm text-ink-soft">
            图片、HEIC 或 PDF，单份不超过 {MAX_FILE_MB}MB，一次最多 {MAX_FILES_PER_BATCH} 份
          </p>
          {converting && <p className="mt-2 text-sm text-ink-soft">正在转换 PDF…</p>}
        </div>
      </label>

      {errors.length > 0 && (
        <ul role="alert" className="mt-3 space-y-1 text-sm text-danger">
          {errors.map((message) => (
            <li key={message}>{message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
