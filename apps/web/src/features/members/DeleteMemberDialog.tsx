import { useState } from "react";
import type { MemberSummary } from "@medory/shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useDeleteMember } from "./useMembers";

interface DeleteMemberDialogProps {
  member: MemberSummary | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDeleted: (memberId: string) => void;
}

export function DeleteMemberDialog({
  member,
  open,
  onOpenChange,
  onDeleted,
}: DeleteMemberDialogProps) {
  const deleteMember = useDeleteMember();
  const [error, setError] = useState<string | null>(null);

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && deleteMember.isPending) return;
    if (!nextOpen) setError(null);
    onOpenChange(nextOpen);
  }

  async function handleDelete() {
    if (!member) return;
    setError(null);

    try {
      await deleteMember.mutateAsync(member.id);
      onDeleted(member.id);
      onOpenChange(false);
    } catch {
      setError("删除失败，请重试");
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        onEscapeKeyDown={(event) => {
          if (deleteMember.isPending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (deleteMember.isPending) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-brand">删除健康档案</DialogTitle>
          <DialogDescription>
            确定要删除“{member?.name}”的健康档案吗？此操作无法撤销。
          </DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-danger">{error}</p>}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={deleteMember.isPending}
            onClick={() => handleOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleteMember.isPending || !member}
            onClick={handleDelete}
          >
            {deleteMember.isPending ? "删除中…" : "确认删除"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
