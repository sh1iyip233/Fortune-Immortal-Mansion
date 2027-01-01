import * as React from "react";
import { Eye, EyeOff } from "lucide-react";

import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";

function PasswordInput({
  className,
  containerClassName,
  leadingIcon,
  disabled,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "type"> & {
  containerClassName?: string;
  leadingIcon?: React.ReactNode;
}) {
  const [visible, setVisible] = React.useState(false);

  return (
    <div className={cn("relative", containerClassName)}>
      {leadingIcon ? (
        <span className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 flex -translate-y-1/2 items-center">
          {leadingIcon}
        </span>
      ) : null}
      <Input
        {...props}
        type={visible ? "text" : "password"}
        disabled={disabled}
        className={cn(Boolean(leadingIcon) && "pl-9", "pr-10", className)}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? "隐藏密码" : "显示密码"}
        title={visible ? "隐藏密码" : "显示密码"}
        className="text-muted-foreground hover:text-foreground focus-visible:ring-ring absolute top-1/2 right-2 flex size-7 -translate-y-1/2 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50"
      >
        {visible ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}

export { PasswordInput };
