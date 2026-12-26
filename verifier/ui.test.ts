// @vitest-environment jsdom
// UI 4 例：jsdom 直接渲染 App（fetch 打桩），不依赖真实服务。
// u1/u3 对应轮次二/三的前端增量（基线缺 → 红）；u2/u4 钉轮次一既有行为（基线绿）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { App } from "../web/src/App";

// React 18 要求显式声明 act 环境，否则 act() 只警告不排队刷新。
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Route = { path: string; init?: RequestInit };

function mockFetch(routes: Record<string, (r: Route) => { status?: number; body: unknown }>) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, "");
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    const handler = key ? routes[key] : undefined;
    const out = handler ? handler({ path, init }) : { body: { code: 0, data: null, msg: "empty" } };
    const status = out.status ?? 200;
    const text = JSON.stringify(out.body);
    return {
      ok: status < 400, status,
      json: async () => out.body,
      text: async () => text
    } as Response;
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

async function renderApp(role: "member" | "admin") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(React.createElement(App, { role, userId: role === "admin" ? 21 : 2 }));
  });
  return { container, root };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("UI：三轮界面增量", () => {
  it("u1 管理员看到审批按钮、成员看不到（角色显隐）", async () => {
    mockFetch({
      "/api/bookings": () => ({ body: {
        code: 0,
        data: { items: [{ id: 4, device_id: 15, user_id: 2, starts_at: "2026-12-29T14:00:00Z", ends_at: "2026-12-29T17:00:00Z", status: "pending_l1", cost: 600 }], total: 1, page: 1, page_size: 20 }
      } }),
      "/api/devices": () => ({ body: { code: 0, data: [{ id: 15, name: "EQ-15", group_id: 2, valuable: true }] } })
    });
    const { container: cAdmin } = await renderApp("admin");
    const adminBtns = cAdmin.querySelectorAll("[data-testid=\"approve-btn\"]");
    document.body.innerHTML = "";
    const { container: cMember } = await renderApp("member");
    const memberBtns = cMember.querySelectorAll("[data-testid=\"approve-btn\"]");
    expect(adminBtns.length).toBeGreaterThan(0);
    expect(memberBtns.length).toBe(0);
  });

  it("u2 冲突提示列出冲突时段起止（轮次一既有行为）", async () => {
    mockFetch({
      "/api/bookings": (r) => {
        if (r.init?.method === "POST") {
          return { status: 409, body: {
            code: 409, data: { conflict: { booking_id: 1, starts_at: "2026-12-28T10:00:00.000Z", ends_at: "2026-12-28T12:00:00.000Z" } }, msg: "时段冲突"
          } };
        }
        return { body: { code: 0, data: { items: [], total: 0, page: 1, page_size: 20 } } };
      },
      "/api/devices": () => ({ body: { code: 0, data: [{ id: 1, name: "EQ-01", group_id: 1, valuable: false }] } })
    });
    const { container } = await renderApp("member");
    await act(async () => {
      (container.querySelector("[data-testid=\"book-btn\"]") as HTMLElement)?.click();
    });
    const banner = container.querySelector("[data-testid=\"conflict-banner\"]");
    expect(banner).not.toBeNull();
    const txt = banner!.textContent || "";
    expect(txt).toContain("2026-12-28");
  });

  it("u3 排期日历点击选中日期（轮次三增量）", async () => {
    mockFetch({
      "/api/schedules/calendar": () => ({ body: {
        code: 0,
        data: [
          { date: "2027-03-02", count: 1 }, { date: "2027-03-09", count: 1 },
          { date: "2027-03-16", count: 1 }, { date: "2027-03-23", count: 1 }
        ]
      } }),
      "/api/bookings": () => ({ body: { code: 0, data: { items: [], total: 0, page: 1, page_size: 20 } } }),
      "/api/devices": () => ({ body: { code: 0, data: [] } })
    });
    const { container } = await renderApp("member");
    const cell = container.querySelector("[data-testid=\"cal-cell-2027-03-16\"]") as HTMLElement;
    expect(cell).not.toBeNull();
    await act(async () => { cell.click(); });
    const sel = container.querySelector("[data-testid=\"cal-selected\"]");
    expect(sel?.textContent).toContain("2027-03-16");
  });

  it("u4 列表渲染预约行与状态徽标（轮次一既有行为）", async () => {
    mockFetch({
      "/api/bookings": () => ({ body: {
        code: 0,
        data: { items: [{ id: 1, device_id: 1, user_id: 2, starts_at: "2026-12-28T10:00:00Z", ends_at: "2026-12-28T12:00:00Z", status: "approved", cost: 200 }], total: 1, page: 1, page_size: 20 }
      } }),
      "/api/devices": () => ({ body: { code: 0, data: [{ id: 1, name: "EQ-01", group_id: 1, valuable: false }] } })
    });
    const { container } = await renderApp("member");
    const rows = container.querySelectorAll("[data-testid=\"booking-row\"]");
    expect(rows.length).toBe(1);
    expect(rows[0].querySelector("[data-testid=\"status-badge\"]")?.textContent).toBe("approved");
  });
});
