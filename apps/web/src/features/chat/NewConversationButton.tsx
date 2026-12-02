import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { MessageSquarePlus } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { useCreateConversation } from "@/features/chat/useConversations";

/**
 * 「新建会话」入口：建会话 → 跳到该会话路由；失败就地播报，且**绝不导航**。
 *
 * 三处调用点共用（成员档案页、健康资料页、会话页顶部身份条）。此前两个成员页各自
 * 抄了一份同样的 `mutateAsync` + `navigate` + `createError`，会话页再抄第三份就更难
 * 收敛——这两个页面本来就在按钮文案与样式上漂移过一轮（`8bbed5e` 才对齐）。收成
 * 一个组件后「同一个动作长得一样、行为一样」由结构保证，不再靠人工核对。
 *
 * `variant` 默认 `outline`：只有成员档案页把它当主 CTA、显式传 `variant="default"`，
 * 另两处（健康资料页、会话页身份条）必须走默认保持线框。`8bbed5e` 的三处一致因此
 * 从「结构唯一」退成「默认值 + 各调用点的 className token 断言」共同钉住——改任何
 * 一处的 variant 都会先让对应 view 的测试红。
 *
 * 渲染成 Fragment 而不是包一层 div：三处调用点各自有自己的 flex 行与 gap，多包一层
 * 会吞掉 gap，并让「错误文案与按钮同排」失效。
 *
 * memberId 只能来自调用方的 URL 参数——成员身份的唯一可信来源是 URL，不从别处推。
 */
export function NewConversationButton({
  memberId,
  variant = "outline",
}: {
  memberId: string | undefined;
  variant?: ButtonProps["variant"];
}) {
  const navigate = useNavigate();
  const createConversation = useCreateConversation(memberId);
  const [failed, setFailed] = useState(false);

  async function handleClick() {
    if (!memberId) return;
    setFailed(false);
    try {
      const conversation = await createConversation.mutateAsync();
      navigate(`/app/members/${memberId}/conversations/${conversation.id}`);
    } catch {
      setFailed(true);
    }
  }

  return (
    <>
      {failed && (
        <p role="alert" className="text-sm text-danger">
          新建会话失败，请重试
        </p>
      )}
      <Button
        variant={variant}
        size="sm"
        onClick={handleClick}
        disabled={createConversation.isPending}
      >
        {/* 不加 mr-* 或 h-4 w-4：Button base 已有 gap-2 与 [&_svg]:size-4 */}
        <MessageSquarePlus aria-hidden />
        新建会话
      </Button>
    </>
  );
}
