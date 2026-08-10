import { useEffect, useState } from "react";
import type { HealthResponse } from "@medory/shared";

type State =
  | { kind: "loading" }
  | { kind: "ok"; data: HealthResponse }
  | { kind: "error"; message: string };

export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    fetch("/api/health")
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as HealthResponse;
      })
      .then((data) => setState({ kind: "ok", data }))
      .catch((err) => setState({ kind: "error", message: String(err) }));
  }, []);

  return (
    <div className="health-shell">
      <div className="health-card">
        <h1 className="health-brand">Medory</h1>
        {state.kind === "loading" && (
          <p className="health-status">正在检查服务健康状态…</p>
        )}
        {state.kind === "ok" && (
          <>
            <p className="health-status">
              服务状态：<span className="health-ok">正常</span>
            </p>
            <p className="health-meta">数据库时间：{state.data.db_time}</p>
            <p className="health-meta">服务器时间：{state.data.now}</p>
          </>
        )}
        {state.kind === "error" && (
          <p className="health-status">
            服务状态：<span className="health-fail">异常</span>
            <br />
            <span className="health-meta">{state.message}</span>
          </p>
        )}
      </div>
    </div>
  );
}
