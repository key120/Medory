import { Navigate, Outlet } from "react-router-dom";
import { useMe } from "@/features/auth/useAuth";

export function RequireAuthRoute() {
  const { data, isLoading } = useMe();
  if (isLoading) {
    return <div className="grid min-h-screen place-items-center text-ink-soft">加载中…</div>;
  }
  if (!data) return <Navigate to="/login" replace />;
  return <Outlet />;
}
