"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/AuthProvider";
import { useConfirm } from "@/components/ConfirmProvider";
import { useToast } from "@/components/Toast";
import type {
  AdminUser,
  ImageRecord,
  CreditTransaction,
  Conversation,
  Message,
  CleanupResult,
} from "@/types";
import AdminUserList from "@/components/Admin/AdminUserList";
import AdminDashboard from "@/components/Admin/AdminDashboard";
import AdminDirectory from "@/components/Admin/AdminDirectory";
import { loadAdminUserDetails } from "@/components/Admin/admin-user-details";
import { apiJson } from "@/lib/client-api";
import AdminImagesTab from "@/components/Admin/AdminImagesTab";
import AdminGalleryTab from "@/components/Admin/AdminGalleryTab";
import AdminCreditsTab from "@/components/Admin/AdminCreditsTab";
import AdminConversationsTab from "@/components/Admin/AdminConversationsTab";
import AdminImageDetailModal from "@/components/Admin/AdminImageDetailModal";
import ResetPasswordModal from "@/components/Admin/ResetPasswordModal";
import AdminApiKeysTab from "@/components/Admin/AdminApiKeysTab";
import AdminSiteContentPage from "@/components/Admin/AdminSiteContentPage";
import AdminAiCapabilitiesPage from "@/components/Admin/AdminAiCapabilitiesPage";
import MobileAdminUserSheet from "@/components/Admin/MobileAdminUserSheet";
import AdminCleanupUsersModal from "@/components/Admin/AdminCleanupUsersModal";
import AdminCleanupImagesModal from "@/components/Admin/AdminCleanupImagesModal";
import { AppIcon } from "@/components/ui/icons";
import { softNavigate } from "@/lib/nav-transition";

export default function AdminPage() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const confirm = useConfirm();
  const { toast } = useToast();

  const [users, setUsers] = useState<AdminUser[]>([]);
  const [selectedUser, setSelectedUser] = useState<AdminUser | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [images, setImages] = useState<ImageRecord[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailRefreshVersion, setDetailRefreshVersion] = useState(0);
  const [statsError, setStatsError] = useState("");
  const [usersError, setUsersError] = useState("");
  const [imageDetail, setImageDetail] = useState<ImageRecord | null>(null);
  const [creditTx, setCreditTx] = useState<CreditTransaction[]>([]);
  const [adjustAmount, setAdjustAmount] = useState(0);
  const [adjustNote, setAdjustNote] = useState("");
  const [adjustLoading, setAdjustLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<
    "images" | "gallery" | "credits" | "conversations" | "apiKeys"
  >("images");
  const [convList, setConvList] = useState<Conversation[]>([]);
  const [expandedConv, setExpandedConv] = useState<string | null>(null);
  const [convMessages, setConvMessages] = useState<Message[]>([]);
  /** 对话消息请求序号（防快速切换时旧响应覆盖） */
  const convSeqRef = useRef(0);
  const [globalStats, setGlobalStats] = useState<{
    totalCheckinAmount: number;
    totalConsumeAmount: number;
    totalUsers: number;
    totalImages: number;
    bannedUsers: number;
  } | null>(null);
  const [userActionLoading, setUserActionLoading] = useState(false);
  /** 右侧主面板：总览 或 用户详情（选用户时自动切到 detail） */
  const [mainView, setMainView] = useState<"overview" | "users" | "detail" | "site" | "ai">("overview");
  /** 手动刷新状态与最近刷新时间 */
  const [refreshing, setRefreshing] = useState(false);
  const [lastRefreshed, setLastRefreshed] = useState<string | null>(null);
  const [mobileUserSheetOpen, setMobileUserSheetOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleanupImagesOpen, setCleanupImagesOpen] = useState(false);

  useEffect(() => {
    if (!loading && user && user.role !== "admin") {
      softNavigate(router, "/", "replace");
    }
  }, [user, loading, router]);

  useEffect(() => {
    apiJson<AdminUser[]>("/api/admin/users")
      .then((data) => {
        if (!Array.isArray(data)) throw new Error("用户列表格式不正确");
        setUsers(data);
      })
      .catch(() => setUsersError("用户列表加载失败，请刷新重试。"))
      .finally(() => setLoadingUsers(false));
  }, []);

  useEffect(() => {
    if (loadingUsers || usersError) return;
    let cancelled = false;
    apiJson<{ stats: { totalCheckinAmount: number; totalConsumeAmount: number } }>("/api/admin/credits")
      .then((data) => {
        if (!cancelled && data?.stats) {
          setGlobalStats({
            totalCheckinAmount: data.stats.totalCheckinAmount || 0,
            totalConsumeAmount: data.stats.totalConsumeAmount || 0,
            totalUsers: users.length,
            totalImages: users.reduce(
              (sum, u) => sum + (u.imageCount || 0),
              0,
            ),
            bannedUsers: users.filter((u) => u.status === "banned").length,
          });
          setStatsError("");
        } else if (!cancelled) {
          setStatsError("运营数据格式异常，请刷新重试。");
        }
      })
      .catch(() => { if (!cancelled) setStatsError("运营数据加载失败，请刷新重试。"); });
    return () => { cancelled = true; };
  }, [users, loadingUsers, usersError]);

  async function refreshUsers() {
    const d = await apiJson<AdminUser[]>("/api/admin/users");
    if (!Array.isArray(d)) throw new Error("用户列表格式不正确");
    setUsers(d);
    return d;
  }

  async function handleCleanupCompleted(result: CleanupResult) {
    const selectedId = selectedUser?.id;
    const selectedUsername = selectedUser?.username;
    if (selectedUsername && result.users.includes(selectedUsername)) {
      setSelectedUser(null);
      setImageDetail(null);
      setMainView("overview");
    }

    try {
      const refreshedUsers = await refreshUsers();
      if (selectedId && !refreshedUsers.some((item) => item.id === selectedId)) {
        setSelectedUser(null);
        setImageDetail(null);
        setMainView("overview");
      }
    } catch {
      // The cleanup already succeeded; the modal reports a refresh failure.
    }
  }

  async function handleImageCleanupCompleted() {
    const selectedId = selectedUser?.id;
    const refreshedUsers = await refreshUsers();
    if (selectedId) {
      const updated = refreshedUsers.find((item) => item.id === selectedId);
      if (updated) setSelectedUser(updated);
    }
  }

  async function handleToggleCleanupProtected(target: AdminUser) {
    if (target.role === "admin" || userActionLoading) return;
    setUserActionLoading(true);
    try {
      const res = await fetch(`/api/admin/users/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cleanupProtected: !target.cleanupProtected }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error || "永久保号设置失败", "error");
        return;
      }
      const refreshedUsers = await refreshUsers();
      const updated = refreshedUsers.find((item) => item.id === target.id);
      if (updated && selectedUser?.id === target.id) setSelectedUser(updated);
    } catch {
      toast("网络错误", "error");
    } finally {
      setUserActionLoading(false);
    }
  }

  /** 手动刷新：用户列表 + 运营统计 + 当前选中用户的详情 */
  async function handleRefresh() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const [userData, statsData] = await Promise.all([
        apiJson<AdminUser[]>("/api/admin/users"),
        apiJson<{ stats: { totalCheckinAmount: number; totalConsumeAmount: number } }>("/api/admin/credits"),
      ]);
      if (!Array.isArray(userData) || !statsData?.stats) throw new Error("运营数据格式不正确");
      setUsersError("");
      setStatsError("");
      if (Array.isArray(userData)) {
        setUsers(userData);
        if (statsData?.stats) {
          setGlobalStats({
            totalCheckinAmount: statsData.stats.totalCheckinAmount || 0,
            totalConsumeAmount: statsData.stats.totalConsumeAmount || 0,
            totalUsers: userData.length,
            totalImages: userData.reduce(
              (sum, u) => sum + (u.imageCount || 0),
              0,
            ),
            bannedUsers: userData.filter((u) => u.status === "banned").length,
          });
        }
      }
      if (selectedUser) {
        setLoadingDetail(true);
        setDetailError("");
        setDetailRefreshVersion((version) => version + 1);
      }
      setLastRefreshed(
        new Date().toLocaleTimeString("zh-CN", { hour12: false }),
      );
    } catch {
      setStatsError("刷新失败，请检查网络后重试；已显示的数据可能不是最新的。");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleToggleBan() {
    if (!selectedUser || selectedUser.role === "admin" || userActionLoading)
      return;
    const next = selectedUser.status === "banned" ? "active" : "banned";
    const label = next === "banned" ? "封禁" : "解封";
    if (
      !(await confirm({
        title: `${label}用户`,
        message: `确认${label}用户「${selectedUser.username}」？`,
        confirmText: `确认${label}`,
        danger: next === "banned",
      }))
    )
      return;
    setUserActionLoading(true);
    try {
      const res = await fetch(`/api/admin/users/${selectedUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error || `${label}失败`, "error");
      } else {
        const list = await refreshUsers();
        const updated = list.find((u) => u.id === selectedUser.id);
        if (updated) setSelectedUser(updated);
        else setSelectedUser({ ...selectedUser, status: next });
      }
    } catch {
      toast("网络错误", "error");
    }
    setUserActionLoading(false);
  }

  async function handleDeleteUser() {
    if (!selectedUser || selectedUser.role === "admin" || userActionLoading)
      return;
    if (
      !(await confirm({
        title: "永久删除用户",
        message: `确认永久删除用户「${selectedUser.username}」？对话、图片与积分流水将一并删除，不可恢复。`,
      }))
    ) {
      return;
    }
    setUserActionLoading(true);
    try {
      const res = await fetch(`/api/admin/users/${selectedUser.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        toast(data.error || "删除失败", "error");
      } else {
        setSelectedUser(null);
        setMainView("overview");
        await refreshUsers();
      }
    } catch {
      toast("网络错误", "error");
    }
    setUserActionLoading(false);
  }

  useEffect(() => {
    if (!selectedUser) {
      return;
    }

    const controller = new AbortController();
    loadAdminUserDetails(selectedUser.id, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setImages(data.images);
        setCreditTx(data.transactions);
        setConvList(data.conversations);
        setDetailError("");
      })
      .catch(() => { if (!controller.signal.aborted) setDetailError("用户详情加载失败，请刷新重试。"); })
      .finally(() => { if (!controller.signal.aborted) setLoadingDetail(false); });
    return () => controller.abort();
  }, [selectedUser, detailRefreshVersion]);

  /** 展开对话：加载消息 */
  async function handleToggleConv(conversationId: string) {
    if (expandedConv === conversationId) {
      convSeqRef.current++;
      setExpandedConv(null);
      setConvMessages([]);
      return;
    }
    const seq = ++convSeqRef.current;
    setExpandedConv(conversationId);
    setConvMessages([]);
    try {
      const data = await fetch(
        `/api/admin/users/${selectedUser!.id}/messages?conversationId=${conversationId}`,
      ).then((r) => r.json());
      // 仅当仍是最新请求时应用，避免快速切换时旧响应覆盖
      if (seq === convSeqRef.current && Array.isArray(data)) {
        setConvMessages(data);
      }
    } catch {
      if (seq === convSeqRef.current) setConvMessages([]);
    }
  }

  async function handleCreditsAdjust() {
    if (!selectedUser || !adjustAmount || adjustLoading) return;
    setAdjustLoading(true);
    try {
      const res = await fetch("/api/admin/credits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: selectedUser.id,
          amount: adjustAmount,
          note: adjustNote,
        }),
      });
      if (!res.ok) {
        const err = await res.json();
        toast(err.error || "调配失败", "error");
      } else {
        const data = await res.json();
        setAdjustAmount(0);
        setAdjustNote("");
        const credRes = await fetch(
          `/api/admin/credits?userId=${selectedUser.id}`,
        ).then((r) => r.json());
        if (credRes?.transactions) setCreditTx(credRes.transactions);
        setSelectedUser({ ...selectedUser, credits: data.balance });
        fetch("/api/admin/users")
          .then((r) => r.json())
          .then((d) => {
            if (Array.isArray(d)) setUsers(d);
          });
      }
    } catch {
      toast("网络错误", "error");
    }
    setAdjustLoading(false);
  }

  if (loading || !user) {
    return (
      <div
        className="min-h-screen flex items-center justify-center"
        style={{ background: "var(--bg-canvas)", color: "var(--text-muted)" }}
      >
        <p className="text-sm tracking-wide">加载管理台…</p>
      </div>
    );
  }

  const initial =
    selectedUser?.username?.slice(0, 1)?.toUpperCase() || "·";

  return (
    <div className="admin-shell">
      <AdminUserList
        users={users}
        selectedUser={selectedUser}
        overviewActive={mainView === "overview"}
        siteActive={mainView === "site"}
        aiActive={mainView === "ai"}
        usersActive={mainView === "users" || mainView === "detail"}
        onShowUsers={() => setMainView("users")}
        loadingUsers={loadingUsers}
        onShowOverview={() => setMainView("overview")}
        onShowSite={() => setMainView("site")}
        onShowAi={() => setMainView("ai")}
        onSelect={(u) => {
          convSeqRef.current++;
          setDetailError("");
          setDetailRefreshVersion((version) => version + 1);
          setLoadingDetail(true);
          setActiveTab("images");
          setExpandedConv(null);
          setConvMessages([]);
          setSelectedUser(u);
          setImageDetail(null);
          setMainView("detail");
        }}
        onOpenMobileUsers={() => setMobileUserSheetOpen(true)}
        onBack={() => softNavigate(router, "/")}
        onOpenCleanup={() => setCleanupOpen(true)}
        onOpenImageCleanup={() => setCleanupImagesOpen(true)}
        onToggleCleanupProtected={handleToggleCleanupProtected}
      />

      <MobileAdminUserSheet
        open={mobileUserSheetOpen}
        users={users}
        selectedUser={selectedUser}
        loading={loadingUsers}
        onClose={() => setMobileUserSheetOpen(false)}
        onOpenCleanup={() => {
          setMobileUserSheetOpen(false);
          setCleanupOpen(true);
        }}
        onOpenImageCleanup={() => {
          setMobileUserSheetOpen(false);
          setCleanupImagesOpen(true);
        }}
        onToggleCleanupProtected={handleToggleCleanupProtected}
        onSelect={(u) => {
          convSeqRef.current++;
          setDetailError("");
          setDetailRefreshVersion((version) => version + 1);
          setLoadingDetail(true);
          setActiveTab("images");
          setExpandedConv(null);
          setConvMessages([]);
          setSelectedUser(u);
          setImageDetail(null);
          setMainView("detail");
          setMobileUserSheetOpen(false);
        }}
      />

      <div className="admin-main">
        <div className="admin-ctop">
          <div className="admin-ctop__crumb">
            <span>管理台</span>
            <i>/</i>
            {mainView === "detail" && selectedUser ? (
              <>
                <button
                  type="button"
                  className="admin-ctop__link"
                  onClick={() => setMainView("users")}
                >
                  用户管理
                </button>
                <i>/</i>
                <b>{selectedUser.username}</b>
              </>
            ) : (
              <b>
                {mainView === "site"
                  ? "站点与内容"
                  : mainView === "ai"
                    ? "AI 能力"
                    : mainView === "users"
                      ? "用户管理"
                      : "运营总览"}
              </b>
            )}
          </div>
          <span className="admin-ctop__grow" />
          {lastRefreshed && (
            <span className="admin-ctop__meta hidden sm:inline">
              更新于 {lastRefreshed}
            </span>
          )}
          <button
            type="button"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5"
          >
            <AppIcon
              name="refresh"
              size={12}
              className={refreshing ? "animate-spin" : undefined}
            />
            {refreshing ? "刷新中…" : "刷新"}
          </button>
          <button
            type="button"
            className="admin-ctop__icon-btn"
            onClick={() => {
              const nextDark = !document.documentElement.classList.contains("dark");
              document.documentElement.classList.toggle("dark", nextDark);
              window.localStorage.setItem("theme", nextDark ? "dark" : "light");
              const meta = document.querySelector('meta[name="theme-color"]');
              if (meta) meta.setAttribute("content", nextDark ? "#141210" : "#f8f7f4");
            }}
            title="切换深浅色主题"
            aria-label="切换深浅色主题"
          >
            <AppIcon name="sun" size={14} className="admin-theme-icon admin-theme-icon--sun" />
            <AppIcon name="moon" size={14} className="admin-theme-icon admin-theme-icon--moon" />
          </button>
          <button type="button" onClick={() => softNavigate(router, "/")}>
            ← 返回创作
          </button>
        </div>
        {mainView === "site" ? (
          <AdminSiteContentPage />
        ) : mainView === "ai" ? (
          <AdminAiCapabilitiesPage />
        ) : mainView === "users" ? (
          <AdminDirectory users={users} loading={loadingUsers} error={usersError} onSelect={(u) => { convSeqRef.current++; setDetailError(""); setDetailRefreshVersion((version) => version + 1); setLoadingDetail(true); setActiveTab("images"); setExpandedConv(null); setConvMessages([]); setSelectedUser(u); setImageDetail(null); setMainView("detail"); }} onOpenCleanup={() => setCleanupOpen(true)} onOpenImageCleanup={() => setCleanupImagesOpen(true)} onToggleCleanupProtected={handleToggleCleanupProtected} />
        ) : mainView === "overview" || !selectedUser ? (
          <AdminDashboard
            globalStats={globalStats}
            error={usersError || statsError}
            refreshing={refreshing}
            lastRefreshed={lastRefreshed}
            onRefresh={handleRefresh}
            onUsers={() => setMainView("users")}
            onAi={() => setMainView("ai")}
            onSite={() => setMainView("site")}
          />
        ) : (
          <div className="admin-workspace-page space-y-5 animate-fade-up">
            {/* User dossier header */}
            <section className="admin-card overflow-hidden">
              <div
                className="h-1.5 w-full"
                style={{
                  background:
                    selectedUser.status === "banned"
                      ? "linear-gradient(90deg, var(--danger), transparent)"
                      : "linear-gradient(90deg, var(--accent-soft), var(--accent), transparent)",
                }}
              />
              <div className="admin-card-body !pt-4">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <span
                      className="h-12 w-12 rounded-[var(--radius)] flex items-center justify-center font-display text-xl font-semibold shrink-0"
                      style={{
                        background:
                          selectedUser.status === "banned"
                            ? "var(--danger-surface)"
                            : "var(--accent-surface)",
                        color:
                          selectedUser.status === "banned"
                            ? "var(--danger)"
                            : "var(--accent)",
                        border: `1px solid ${
                          selectedUser.status === "banned"
                            ? "color-mix(in srgb, var(--danger) 35%, transparent)"
                            : "color-mix(in srgb, var(--accent) 35%, transparent)"
                        }`,
                      }}
                      aria-hidden
                    >
                      {initial}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setMainView("users")}
                          className="admin-btn admin-btn--ghost !px-2 !py-0.5 text-[11px]"
                        >
                          ← 用户管理
                        </button>
                        {selectedUser.status === "banned" && (
                          <span
                            className="text-[9px] px-1.5 py-0.5 rounded font-bold tracking-wide"
                            style={{
                              background: "var(--danger-surface)",
                              color: "var(--danger)",
                            }}
                          >
                            已封禁
                          </span>
                        )}
                        {selectedUser.role === "admin" && (
                          <span
                            className="text-[9px] px-1.5 py-0.5 rounded font-bold tracking-wide"
                            style={{
                              background: "var(--accent-surface)",
                              color: "var(--accent)",
                            }}
                          >
                            ADMIN
                          </span>
                        )}
                      </div>
                      <h1 className="admin-title text-[1.55rem] mt-1.5 truncate">
                        {selectedUser.username}
                      </h1>
                      <p
                        className="text-[11.5px] mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 tabular-nums text-[var(--text-muted)]"
                      >
                        <span>
                          注册{" "}
                          {selectedUser.createdAt
                            ? new Date(selectedUser.createdAt).toLocaleString(
                                "zh-CN",
                              )
                            : "-"}
                        </span>
                        <span>·</span>
                        <span>
                          {selectedUser.role === "admin"
                            ? "管理员"
                            : "普通用户"}
                        </span>
                        <span>·</span>
                        <span className="font-semibold text-[var(--accent)]">
                          {selectedUser.credits ?? 0} 积分
                        </span>
                        <span>·</span>
                        <span>{selectedUser.conversationCount} 对话</span>
                        <span>·</span>
                        <span>{selectedUser.imageCount} 图</span>
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setResetOpen(true)}
                      className="admin-btn admin-btn--ghost"
                    >
                      重置密码
                    </button>
                    {selectedUser.role !== "admin" && (
                      <>
                        <button
                          type="button"
                          disabled={userActionLoading}
                          onClick={handleToggleBan}
                          className={`admin-btn ${
                            selectedUser.status === "banned"
                              ? "admin-btn--accent"
                              : "admin-btn--danger"
                          }`}
                        >
                          {selectedUser.status === "banned" ? "解封" : "封禁"}
                        </button>
                        <button
                          type="button"
                          disabled={userActionLoading}
                          onClick={handleDeleteUser}
                          className="admin-btn admin-btn--danger"
                        >
                          删除用户
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* Segmented tabs */}
            <div
              className="inline-flex gap-0.5 rounded-[var(--radius)] p-1"
              style={{
                background: "var(--bg-surface)",
                border: "1px solid var(--border)",
                boxShadow: "var(--shadow-sm)",
              }}
              role="tablist"
            >
              {              (
                [
                  {
                    key: "images" as const,
                    label: "图片",
                    count: images.length,
                  },
                  {
                    key: "gallery" as const,
                    label: "画廊",
                    count: null,
                  },
                  {
                    key: "conversations" as const,
                    label: "对话",
                    count: convList.length,
                  },
                  {
                    key: "credits" as const,
                    label: "积分",
                    count: creditTx.length,
                  },
                  {
                    key: "apiKeys" as const,
                    label: "API Key",
                    count: null,
                  },
                ] as const
              ).map((tab) => {
                const active = activeTab === tab.key;
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.key)}
                    className="px-3.5 py-1.5 rounded-[var(--radius-sm)] text-xs font-semibold transition-all duration-150"
                    style={
                      active
                        ? {
                            background: "var(--accent-surface)",
                            color: "var(--accent)",
                            boxShadow: "var(--shadow-sm)",
                          }
                        : { color: "var(--text-muted)" }
                    }
                  >
                    {tab.label}
                    <span
                      className="ml-1.5 tabular-nums text-[10px] opacity-70"
                    >
                      {loadingDetail ? "…" : tab.count ?? ""}
                    </span>
                  </button>
                );
              })}
            </div>

            {loadingDetail ? (
              <p className="text-sm py-8 text-[var(--text-muted)]">
                加载用户档案…
              </p>
            ) : detailError ? (
              <p role="alert" className="admin-overview-loading">{detailError}</p>
            ) : (
              <>
                {activeTab === "images" && (
                  <AdminImagesTab images={images} onSelect={setImageDetail} />
                )}
                {activeTab === "gallery" && <AdminGalleryTab />}
                {activeTab === "conversations" && (
                  <AdminConversationsTab
                    conversations={convList}
                    expandedConv={expandedConv}
                    convMessages={convMessages}
                    onToggle={handleToggleConv}
                  />
                )}
                {activeTab === "credits" && (
                  <AdminCreditsTab
                    creditTx={creditTx}
                    adjustAmount={adjustAmount}
                    adjustNote={adjustNote}
                    adjustLoading={adjustLoading}
                    onAmountChange={setAdjustAmount}
                    onNoteChange={setAdjustNote}
                    onAdjust={handleCreditsAdjust}
                  />
                )}
                {activeTab === "apiKeys" && (
                  <AdminApiKeysTab userId={selectedUser.id} />
                )}
                {imageDetail && (
                  <AdminImageDetailModal
                    image={imageDetail}
                    onClose={() => setImageDetail(null)}
                  />
                )}
              </>
            )}
          </div>
        )}
      </div>

      <ResetPasswordModal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        user={
          selectedUser
            ? { id: selectedUser.id, username: selectedUser.username }
            : null
        }
      />

      <AdminCleanupUsersModal
        key={cleanupOpen ? "cleanup-users-open" : "cleanup-users-closed"}
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        onCompleted={handleCleanupCompleted}
      />

      <AdminCleanupImagesModal
        key={cleanupImagesOpen ? "cleanup-images-open" : "cleanup-images-closed"}
        open={cleanupImagesOpen}
        onClose={() => setCleanupImagesOpen(false)}
        onCompleted={handleImageCleanupCompleted}
      />
    </div>
  );
}
