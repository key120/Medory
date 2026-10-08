import type { RouteObject } from "react-router-dom";
import { Navigate } from "react-router-dom";
import { RequireAuthRoute } from "./routes/RequireAuthRoute";
import { AppShell } from "./routes/AppShell";
import { MemberView } from "./routes/MemberView";
import { MemberDocumentsView } from "./routes/MemberDocumentsView";
import { ConversationView } from "./routes/ConversationView";
import { LoginPage } from "./features/auth/LoginPage";
import { RegisterPage } from "./features/auth/RegisterPage";
import { LandingPage } from "@/features/landing/LandingPage";

// 与 main.tsx 分离：main.tsx 一导入就 createRoot，测试无法在不渲染整个应用的前提下
// 读到路由树。路由组合本身要可断言（见 router.test.ts），所以配置单独成模块。
export const routes: RouteObject[] = [
  // 落地页占 /；/app 为产品外壳
  { path: "/", element: <LandingPage /> },
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  {
    element: <RequireAuthRoute />,
    children: [
      // AppShell 必须是带 children 的 layout 路由，且自己持有 path："/app"。
      // 两条都不能省：
      // ① 写成 index 路由（`64fc710`）⇒ index 是叶子、包不住兄弟路由，深层 URL 绕开外壳,
      //    侧栏消失，且 ChatStreamProvider / UploadProvider 随之缺失、三个视图里的
      //    useUpload() 直接 throw ⇒ 登录后白屏；
      // ② 写成 pathless layout（只有 children、不写 path）⇒ 深层 URL 正常，但 /app
      //    自身匹配不到它（pathless 路由不作叶子），登录落地的 /app 变空白。
      // 自己带 path 时 /app 被它完整消费 ⇒ 既是 /app 的叶子，又是深层路由的 layout。
      {
        path: "/app",
        element: <AppShell />,
        children: [
          { path: "members/:memberId", element: <MemberView /> },
          // 文档详情不设独立页面：点卡片开 DocumentPreviewDialog
          { path: "members/:memberId/documents", element: <MemberDocumentsView /> },
          {
            path: "members/:memberId/conversations/:conversationId",
            element: <ConversationView />,
          },
        ],
      },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
];
