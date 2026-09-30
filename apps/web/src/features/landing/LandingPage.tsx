import { useEffect, useRef, useState, type WheelEvent } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { useMe } from "@/features/auth/useAuth";
import { SLIDES } from "./slides";

const WHEEL_COOLDOWN_MS = 600;

export function LandingPage() {
  const { data: me } = useMe();
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);
  const lastWheel = useRef(0);

  const slide = SLIDES[index];

  function advance(dir: 1 | -1) {
    setIndex((i) => Math.min(SLIDES.length - 1, Math.max(0, i + dir)));
  }

  function onWheel(e: WheelEvent) {
    const now = Date.now();
    if (now - lastWheel.current < WHEEL_COOLDOWN_MS) return;
    if (Math.abs(e.deltaY) < 8) return; // 忽略触控板微小抖动与纯横向
    lastWheel.current = now;
    advance(e.deltaY > 0 ? 1 : -1);
  }

  function onKeyDown(e: globalThis.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "PageDown") advance(1);
    if (e.key === "ArrowUp" || e.key === "PageUp") advance(-1);
  }

  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-canvas" onWheel={onWheel}>
      {/* 品牌栏：固定 60px 高（用户指定），内容垂直居中 */}
      <header className="flex h-[60px] shrink-0 items-center justify-between px-6 sm:px-10">
        <span className="text-lg font-bold text-brand">Medory</span>
        <button
          type="button"
          onClick={() => navigate(me ? "/app" : "/login")}
          className="flex h-9 items-center gap-2 rounded-pill bg-accent px-6 text-sm font-medium text-white transition-all hover:bg-accent/90 active:scale-95"
        >
          {me ? "进入产品" : "登录"}
          <ArrowRight className="h-4 w-4" />
        </button>
      </header>

      {/* 舞台：左文案 + 右（更大比例）仿真 */}
      <main className="flex min-h-0 flex-1 items-center justify-center px-6 sm:px-10">
        <div key={slide.id} className="flex w-full max-w-6xl flex-col items-center gap-8 animate-in fade-in duration-300 md:flex-row md:gap-16">
          <div className="max-w-sm text-center md:text-left">
            <p className="text-sm font-medium text-ink-soft">{`0${index + 1} / 0${SLIDES.length}`}</p>
            <h2 className="mt-2 text-2xl font-bold text-brand sm:text-3xl">{slide.title}</h2>
            <p className="mt-3 text-sm leading-6 text-ink-soft">{slide.desc}</p>
          </div>
          <div className="flex flex-1 justify-center">
            <slide.Mock />
          </div>
        </div>
      </main>

      {/* 圆点指示器：纵向贴右侧，与上下滚动方向一致 */}
      <div className="absolute right-5 top-1/2 flex -translate-y-1/2 flex-col items-center gap-2.5 sm:right-8">
        {SLIDES.map((s, i) => (
          <button
            key={s.id}
            type="button"
            aria-label={`跳到第 ${i + 1} 页：${s.title}`}
            onClick={() => setIndex(i)}
            className={
              "h-2.5 w-2.5 rounded-full transition-all " +
              (i === index ? "h-5 w-2.5 bg-accent" : "h-2.5 w-2.5 bg-black/15 hover:bg-black/30")
            }
          />
        ))}
      </div>
    </div>
  );
}
