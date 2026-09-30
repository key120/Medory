import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createBrowserRouter, RouterProvider, Navigate } from "react-router-dom";
import "./styles.css";
import { RequireAuthRoute } from "./routes/RequireAuthRoute";
import { AppShell } from "./routes/AppShell";
import { MemberView } from "./routes/MemberView";
import { MemberDocumentsView } from "./routes/MemberDocumentsView";
import { ConversationView } from "./routes/ConversationView";
import { LoginPage } from "./features/auth/LoginPage";
import { RegisterPage } from "./features/auth/RegisterPage";
import { LandingPage } from "@/features/landing/LandingPage";

const queryClient = new QueryClient();

const router = createBrowserRouter([
  // 落地页占 /；/app 为产品外壳
  { path: "/", element: <LandingPage /> },
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  {
    path: "/app",
    element: <RequireAuthRoute />,
    children: [
      // index 路由让 /app 本身命中外壳（layout + index 合一，子路由 URL 前缀由 /app 提供）
      { element: <AppShell />, index: true },
      { path: "members/:memberId", element: <MemberView /> },
      // 文档详情不设独立页面：点卡片开 DocumentPreviewDialog
      { path: "members/:memberId/documents", element: <MemberDocumentsView /> },
      { path: "members/:memberId/conversations/:conversationId", element: <ConversationView /> },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </React.StrictMode>
);
