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

const queryClient = new QueryClient();

const router = createBrowserRouter([
  { path: "/login", element: <LoginPage /> },
  { path: "/register", element: <RegisterPage /> },
  {
    element: <RequireAuthRoute />,
    children: [
      {
        path: "/",
        element: <AppShell />,
        children: [
          { path: "members/:memberId", element: <MemberView /> },
          // 文档详情不设独立页面：点卡片开 DocumentPreviewDialog
          { path: "members/:memberId/documents", element: <MemberDocumentsView /> },
          { path: "members/:memberId/conversations/:conversationId", element: <ConversationView /> },
        ],
      },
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
