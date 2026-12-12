"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Input, ErrorMessage } from "@/components/ui";
import { apiPost } from "@/lib/api-client";
import { z } from "zod";

const inviteSchema = z.object({
  email: z.string().email("Invalid email address"),
});

interface InviteFormProps {
  collectionId: string;
  onSuccess?: () => void;
}

export function InviteForm({ collectionId, onSuccess }: InviteFormProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const [emailNotSent, setEmailNotSent] = useState(false);
  const [email, setEmail] = useState("");

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(false), 3000);
    return () => clearTimeout(t);
  }, [success]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setSuccess(false);
    setEmailNotSent(false);
    setLoading(true);

    try {
      const validated = inviteSchema.parse({ email });
      const result = await apiPost<{ emailSent?: boolean }>(
        `/api/collections/${collectionId}/invitations`,
        validated,
      );
      setSuccess(true);
      setEmailNotSent(result.emailSent === false);
      setEmail("");
      router.refresh();
      onSuccess?.();
    } catch (err: any) {
      if (err instanceof z.ZodError) {
        setError(err.issues[0].message);
      } else {
        setError(err?.message || "Failed to send invitation");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6 max-w-2xl">
      {error && <ErrorMessage message={error} />}

      <div role="status" aria-live="polite">
        {success && (
          <div className="bg-success-soft border border-success-soft rounded-control px-4 py-3 text-success-deep">
            Invitation sent successfully!
          </div>
        )}
        {emailNotSent && (
          <div className="mt-2 bg-info-soft border border-info-soft rounded-control px-4 py-3 text-info-deep">
            The invite is saved — the email didn&apos;t go out, so share the link yourself with Copy
            link.
          </div>
        )}
      </div>

      <Input
        label="Invite by email"
        type="email"
        required
        placeholder="curator@example.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        disabled={loading}
      />

      <Button type="submit" disabled={loading}>
        {loading ? "Sending..." : "Send invite"}
      </Button>
    </form>
  );
}
