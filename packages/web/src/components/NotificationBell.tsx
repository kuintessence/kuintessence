import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Bell } from "lucide-react";
import { useTranslation } from "react-i18next";
import { api } from "../lib/api-client";
import { Button } from "./ui/button";

export function NotificationBell({ account }: { account: string }) {
  const { t } = useTranslation();
  const unread = useQuery({
    queryKey: ["notifications", account, "unread"],
    queryFn: () => api.get<{ count: number }>("/notifications/unread-count"),
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 30_000,
  });
  const count = unread.data?.count;
  const label = count ? t("notifications.unreadCount", { count }) : t("notifications.title");
  return (
    <Button variant="ghost" size="icon" className="relative" asChild>
      <Link to="/settings" hash="personal/notifications" title={label} aria-label={label}>
        <Bell aria-hidden />
        {count ? (
          <span
            aria-hidden
            className="absolute -right-0.5 top-0 min-w-4 rounded-full bg-brand px-1 text-center text-[11px] leading-4 tabular-nums text-brand-foreground"
          >
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </Link>
    </Button>
  );
}
