import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// DESIGN.md：所有按钮 50px 全圆角(rounded-pill) + active:scale-95 签名按下态；
// CTA 用 Green Accent(#00754A)，破坏性操作用 danger(#c82014)。
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-pill text-sm font-semibold tracking-tightish transition-all duration-200 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        // Primary Filled — Green Accent CTA
        default: "bg-accent text-white hover:bg-accent/90",
        // 破坏性操作
        destructive: "bg-danger text-white hover:bg-danger/90",
        // Primary Outlined — 透明底 + 绿描边，hover 反色
        outline:
          "border border-accent bg-transparent text-accent hover:bg-accent hover:text-white",
        // 次级 — 浅薄荷底
        secondary: "bg-green-light text-house hover:bg-green-light/80",
        // 幽灵 — 暖底 hover
        ghost: "text-ink hover:bg-black/5",
        // 文本链接
        link: "text-accent underline-offset-4 hover:underline",
      },
      size: {
        default: "h-10 px-5 py-2",
        sm: "h-9 px-4",
        lg: "h-11 px-8",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  }
);
Button.displayName = "Button";

export { Button, buttonVariants };
