import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";

export default {
  darkMode: ["class"],
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // DESIGN.md 四阶绿 + 语义色
        brand: "#006241", // Starbucks Green — 品牌标题
        accent: "#00754A", // Green Accent — CTA
        house: "#1E3932", // House Green — 深色带
        // 页面画布。DESIGN.md 的暖奶油 #f2f0eb 由用户裁定改为近白（2026-09-02）：
        // 左侧结构树与右侧内容区共用它，靠 border-black/10 分隔而非底色差。
        // 注意它离 card(#ffffff) 很近 ⇒ 白卡片/浮层的边界只能靠 border + shadow 撑，
        // 「在白底上做浅灰填充」的场合一律用 bg-black/5，不要再借用 canvas。
        canvas: "#FBFBF9",
        card: "#ffffff",
        ink: "rgba(0,0,0,0.87)", // 正文
        "ink-soft": "rgba(0,0,0,0.58)", // 次要文本
        danger: "#c82014", // 错误红
        "green-light": "#d4e9e2",
      },
      borderRadius: {
        pill: "50px", // 按钮全圆角
        card: "12px", // 卡片
      },
      letterSpacing: {
        tightish: "-0.01em", // DESIGN.md 通用字距
      },
      boxShadow: {
        card: "0 0 0.5px rgba(0,0,0,0.14), 0 1px 1px rgba(0,0,0,0.24)",
        lift: "0 8px 12px rgba(0,0,0,0.14)",
      },
      fontFamily: {
        // SoDoSans 专有，公开实现用 Inter 替代（DESIGN.md Known Gaps）
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
      },
    },
  },
  plugins: [animate],
} satisfies Config;
