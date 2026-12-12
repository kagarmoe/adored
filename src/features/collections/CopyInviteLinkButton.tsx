"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui";

interface CopyInviteLinkButtonProps {
  token: string;
}

export function CopyInviteLinkButton({ token }: CopyInviteLinkButtonProps) {
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  async function handleClick() {
    const url = `${window.location.origin}/invitations/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopyFailed(false);
      setCopied(true);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button type="button" size="sm" variant="secondary" onClick={handleClick}>
        {copied ? "Copied" : "Copy link"}
      </Button>
      <div role="status" aria-live="polite" className="sr-only">
        {copied && "Invite link copied"}
        {copyFailed && "Couldn't copy — try again."}
      </div>
    </div>
  );
}
