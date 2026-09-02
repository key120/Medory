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
        // 名字不能叫 `card`：colors 里已有 `card: #ffffff`，Tailwind 会为它生成
        // 同名的「阴影颜色」工具类 .shadow-card{--tw-shadow-color:#ffffff}，在
        // CSS 里排在尺寸类之后 ⇒ 把阴影整体染成白色、等于没有阴影。改名 soft
        // 才让下面这两层真正渲染出来（历史上 shadow-card 一直是隐形的）。
        //
        // 两档抬升，各自两层低 alpha（DESIGN.md 的阴影哲学：叠加低透明度，
        // 绝不用单层重阴影）。第一层是接触阴影，定义卡片边缘；第二层是环境
        // 阴影，给出浮起感。canvas 改成近白 #FBFBF9 后白卡片没有底色差可依靠，
        // 边界完全由这两层撑起。
        soft: "0 1px 2px rgba(0,0,0,0.06), 0 4px 12px rgba(0,0,0,0.08)",
        // hover / 抽屉等主动抬升态，必须明显强于 soft 才有跃变感。
        lift: "0 2px 6px rgba(0,0,0,0.08), 0 12px 24px rgba(0,0,0,0.12)",
      },
      fontFamily: {
        // SoDoSans 专有，公开实现用 Inter 替代（DESIGN.md Known Gaps）
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
      },
    },
  },
  plugins: [animate],
} satisfies Config;
