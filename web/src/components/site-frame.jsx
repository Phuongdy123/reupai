"use client";

import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { EngineProvider } from "./engine-provider";
import { FeedbackProvider } from "./feedback-provider";
import { BillingProvider } from "./billing-provider";
import { ClickBurst } from "./click-burst";
import { ChunkRecovery } from "./chunk-recovery";
import { WorkspaceTheme } from "./workspace-theme";
import { GUEST_WORKSPACE_ROUTES } from "../lib/workspace-routes.mjs";

const AppShell = dynamic(() => import("./app-shell").then((m) => m.AppShell), { ssr: false });
const SupportChatWidget = dynamic(() => import("./support-chat-widget").then((m) => m.SupportChatWidget), { ssr: false });

const PUBLIC_ROUTES = new Set(["/", ...GUEST_WORKSPACE_ROUTES, "/sign-in", "/sign-up", "/pending", "/plans", "/terms", "/privacy", "/local-engine"]);

export function SiteFrame({ children }) {
  const pathname = usePathname();
  const isPublic = PUBLIC_ROUTES.has(pathname) || pathname.startsWith("/auth/") || pathname.startsWith("/giai-phap");
  return <WorkspaceTheme><BillingProvider><FeedbackProvider><ChunkRecovery /><ClickBurst />{isPublic ? children : <EngineProvider><AppShell>{children}</AppShell></EngineProvider>}<SupportChatWidget /></FeedbackProvider></BillingProvider></WorkspaceTheme>;
}
