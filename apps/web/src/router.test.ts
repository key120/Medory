import { describe, expect, it } from "vitest";
import { matchRoutes } from "react-router-dom";
import type { ReactElement } from "react";
import { routes } from "./router";
import { RequireAuthRoute } from "./routes/RequireAuthRoute";
import { AppShell } from "./routes/AppShell";
import { MemberView } from "./routes/MemberView";
import { MemberDocumentsView } from "./routes/MemberDocumentsView";
import { ConversationView } from "./routes/ConversationView";
import { LoginPage } from "./features/auth/LoginPage";
import { LandingPage } from "@/features/landing/LandingPage";

/**
 * 读**生产**路由树（不复刻一份配置——复刻只能证明复刻品自洽，正是「真空通过」）。
 * 断言的是渲染链里每一层的组件类型，而不是配置长什么形状：嵌套 / pathless / index
 * 怎么写都可以变，但「深层 URL 的渲染链必须经过 AppShell」是外壳、ChatStreamProvider
 * 与 UploadProvider 能否挂上的充要条件——`64fc710` 把 AppShell 改成 index 路由后
 * 三条深层路由全部绕开了它，而当时全套用例依旧全绿。
 */
function chain(pathname: string): unknown[] {
  const matches = matchRoutes(routes, pathname) ?? [];
  return matches.map((match) => (match.route.element as ReactElement | undefined)?.type);
}

describe("生产路由树的渲染链", () => {
  it("档案页经过 AppShell", () => {
    expect(chain("/app/members/m1")).toEqual([RequireAuthRoute, AppShell, MemberView]);
  });

  it("健康资料页经过 AppShell", () => {
    expect(chain("/app/members/m1/documents")).toEqual([
      RequireAuthRoute,
      AppShell,
      MemberDocumentsView,
    ]);
  });

  it("会话页经过 AppShell", () => {
    expect(chain("/app/members/m1/conversations/c1")).toEqual([
      RequireAuthRoute,
      AppShell,
      ConversationView,
    ]);
  });

  it("/app 自身命中外壳", () => {
    expect(chain("/app")).toEqual([RequireAuthRoute, AppShell]);
  });

  it("/ 是公开落地页，不经过认证守卫", () => {
    expect(chain("/")).toEqual([LandingPage]);
  });

  // RequireAuthRoute 现在是 pathless 路由（path 落在 AppShell 上），它会被任何 URL
  // 尝试匹配；这条钉住它不会把公开路由吞进认证子树。
  it("/login 不经过认证守卫", () => {
    expect(chain("/login")).toEqual([LoginPage]);
  });
});
