import { Badge } from "@/components/ui";

interface RoleBadgeProps {
  role: "owner" | "curator";
}

export function RoleBadge({ role }: RoleBadgeProps) {
  const isOwner = role === "owner";
  return (
    <Badge variant={isOwner ? "owner" : "curator"}>{isOwner ? "Owner" : "Curator"}</Badge>
  );
}
