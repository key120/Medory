import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { useLogin, useRegister, useMe } from "./useAuth";

export function RegisterPage() {
  const { data: me } = useMe();
  const register = useRegister();
  const login = useLogin();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);

  if (me) return <Navigate to="/app" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("密码至少 8 位");
      return;
    }
    try {
      await register.mutateAsync({ email, password });
      // 注册与登录分离：成功后立即登录建会话
      await login.mutateAsync({ email, password });
      navigate("/app");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setError("该邮箱已注册");
      else setError("注册失败，请重试");
    }
  }

  const pending = register.isPending || login.isPending;

  return (
    <div className="grid min-h-screen place-items-center bg-canvas px-4">
      <div className="w-full max-w-sm rounded-card bg-card p-8 shadow-soft">
        <h1 className="mb-1 text-2xl font-bold text-brand">创建账号</h1>
        <p className="mb-6 text-sm text-ink-soft">开始管理家庭健康档案</p>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="email">邮箱</Label>
            <Input id="email" type="email" autoComplete="email" required value={email}
              onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="password">密码（至少 8 位）</Label>
            <Input id="password" type="password" autoComplete="new-password" required value={password}
              onChange={(e) => setPassword(e.target.value)} />
          </div>
          {error && <p className="text-sm text-danger">{error}</p>}
          <Button type="submit" disabled={pending}
            className="w-full rounded-pill bg-accent text-white hover:bg-accent/90 active:scale-95">
            {pending ? "创建中…" : "注册并登录"}
          </Button>
        </form>
        <p className="mt-4 text-center text-sm text-ink-soft">
          已有账号？<Link to="/login" className="text-accent underline">登录</Link>
        </p>
      </div>
    </div>
  );
}
