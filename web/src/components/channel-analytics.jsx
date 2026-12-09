"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "../lib/supabase/client";
import { CHANNEL_ACTIVITY_EVENT, channelActivityKey, readChannelActivity, summarizeChannelActivity } from "../lib/channel-activity";
import { PlatformLogoIcon } from "./social-platforms";

const number = new Intl.NumberFormat("vi-VN");
const shortDate = new Intl.DateTimeFormat("vi-VN", { day: "numeric", month: "numeric" });
const fullDate = new Intl.DateTimeFormat("vi-VN", { weekday: "long", day: "numeric", month: "numeric" });

function connectedChannels(account, youtube, social) {
  if (!account) return [];
  const channels = [];
  if (youtube?.account_id === account && youtube.channel?.id && (youtube.connected || youtube.needs_reauthorization)) {
    channels.push({
      ...youtube.channel,
      provider: "youtube",
      state: youtube.connected ? "Đang kết nối" : "Cần kết nối lại",
    });
  }
  const facebook = social?.facebook;
  if (facebook?.connected && facebook.target?.accountId === account && facebook.target.id) {
    const pages = new Map((facebook.pages || []).filter((page) => page?.id).map(({ id, name }) => [String(id), name]));
    const activeId = String(facebook.target.id);
    pages.set(activeId, facebook.target.name || pages.get(activeId));
    for (const [id, name] of pages) {
      channels.push({
        provider: "facebook",
        id,
        name,
        state: id === activeId ? "Trang đang dùng" : "Đã liên kết",
      });
    }
  }
  const tiktok = social?.tiktok;
  if (tiktok?.connected && tiktok.target?.accountId === account && tiktok.target.id) {
    const { id, name, title } = tiktok.target;
    channels.push({ provider: "tiktok", id, name: name || title, state: "Đang kết nối" });
  }
  return channels;
}

function ChannelTimeline({ dates, rows }) {
  const [channelKey, setChannelKey] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const [hoveredKey, setHoveredKey] = useState("");
  const dayButtons = useRef([]);
  const entries = rows.flatMap((row) => row.items);
  const selectedChannel = entries.find((entry) => entry.key === channelKey);
  const plottedRows = selectedChannel ? rows.filter((row) => row.provider === selectedChannel.provider) : rows;
  const plottedDays = dates.map((day, index) => {
    const values = plottedRows.map((row) => {
      const items = selectedChannel ? [selectedChannel] : row.items;
      return { provider: row.provider, label: row.label, color: row.color, count: items.reduce((sum, channel) => sum + channel.counts[index], 0) };
    });
    return { ...day, values, total: values.reduce((sum, value) => sum + value.count, 0) };
  });
  const total = plottedDays.reduce((sum, day) => sum + day.total, 0);
  const max = Math.max(1, ...plottedDays.map((day) => day.total));
  const selectedDay = plottedDays.find((day) => day.key === selectedKey) || plottedDays.findLast((day) => day.total) || plottedDays.at(-1);
  const activeDay = plottedDays.find((day) => day.key === hoveredKey) || selectedDay;

  function focusDay(event, index) {
    const target = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: plottedDays.length - 1 }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = Math.max(0, Math.min(plottedDays.length - 1, target));
    setSelectedKey(plottedDays[next].key);
    setHoveredKey("");
    dayButtons.current[next]?.focus();
  }

  return (
    <div className="channel-timeline">
      <div className="channel-timeline-head">
        <div><h3>Lượt gửi theo ngày</h3><span>{number.format(total)} lượt trong kỳ</span></div>
        <label>Kênh
          <select value={selectedChannel?.key || ""} onChange={(event) => { setChannelKey(event.target.value); setSelectedKey(""); setHoveredKey(""); }}>
            <option value="">Tất cả kênh</option>
            {rows.filter((row) => row.items.length).map((row) => (
              <optgroup key={row.provider} label={row.label}>
                {row.items.map((item) => <option key={item.key} value={item.key}>{item.name || row.label}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
      </div>
      <div className="channel-timeline-legend" aria-label="Nền tảng trong biểu đồ">
        {plottedRows.map((row) => <span key={row.provider}><i aria-hidden="true" style={{ backgroundColor: row.color }} />{row.label}</span>)}
      </div>
      <div className="channel-timeline-chart">
        <div className="channel-timeline-axis" aria-hidden="true"><span>{number.format(max)}</span><span>0</span></div>
        <div className="channel-timeline-scroll">
          <div className="channel-timeline-days" role="group" aria-label="Chọn ngày để xem lượt gửi" style={{ "--timeline-days": dates.length }}>
            {plottedDays.map((day, index) => (
              <button
                key={day.key}
                ref={(button) => { dayButtons.current[index] = button; }}
                type="button"
                className="channel-timeline-day"
                aria-label={`${fullDate.format(day.date)}, ${number.format(day.total)} lượt gửi`}
                aria-pressed={day.key === selectedDay.key}
                tabIndex={day.key === selectedDay.key ? 0 : -1}
                onClick={() => { setSelectedKey(day.key); setHoveredKey(""); }}
                onKeyDown={(event) => focusDay(event, index)}
                onPointerEnter={() => setHoveredKey(day.key)}
                onPointerLeave={() => setHoveredKey("")}
              >
                <span className="channel-timeline-track" aria-hidden="true">
                  {day.total > 0 && <span className="channel-timeline-stack" style={{ height: `${day.total / max * 100}%` }}>
                    {day.values.filter((value) => value.count).map((value) => <i key={value.provider} style={{ flexGrow: value.count, backgroundColor: value.color }} />)}
                  </span>}
                </span>
                <span className="channel-timeline-date" aria-hidden="true">
                  {(index % Math.ceil(dates.length / 5) === 0 || index === dates.length - 1) && shortDate.format(day.date)}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="channel-timeline-day-detail">
        <strong>{fullDate.format(activeDay.date)}</strong>
        {activeDay.total ? activeDay.values.map((value) => (
          <span key={value.provider}>{value.label} <b>{number.format(value.count)}</b></span>
        )) : <span>Chưa ghi nhận lượt gửi trong ngày.</span>}
      </div>
    </div>
  );
}

export function ChannelAnalytics({ youtube, social }) {
  const [account, setAccount] = useState(null);
  const [activity, setActivity] = useState({ account: null, channels: [], now: 0 });
  const [days, setDays] = useState(30);

  useEffect(() => {
    const { data } = createClient().auth.onAuthStateChange((_event, session) => setAccount(session?.user?.id || null));
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    const update = () => setActivity({ account, channels: readChannelActivity(account), now: Date.now() });
    update();
    window.addEventListener(CHANNEL_ACTIVITY_EVENT, update);
    window.addEventListener("storage", update);
    window.addEventListener("focus", update);
    const timer = window.setInterval(update, 60000);
    return () => {
      window.removeEventListener(CHANNEL_ACTIVITY_EVENT, update);
      window.removeEventListener("storage", update);
      window.removeEventListener("focus", update);
      window.clearInterval(timer);
    };
  }, [account]);
  const connected = useMemo(() => connectedChannels(account, youtube, social), [account, youtube, social]);
  const summary = useMemo(() => summarizeChannelActivity({
    history: activity.account === account ? activity.channels : [],
    connected,
    range: days,
    now: activity.now,
  }), [account, activity, connected, days]);

  return (
    <section className="channel-analytics" aria-labelledby="channel-analytics-title">
      <header>
        <div><h2 id="channel-analytics-title">Hoạt động các kênh</h2><p>Lượt gửi qua ReupAI ghi nhận trên trình duyệt này.</p></div>
        <label>Khoảng thời gian <select value={days} onChange={(event) => setDays(Number(event.target.value))}>
          <option value={7}>7 ngày</option><option value={30}>30 ngày</option>
        </select></label>
      </header>
      <div className="channel-analytics-grid">
        {summary.rows.map((row) => (
          <article key={row.provider} className="channel-analytics-card" style={{ "--channel-color": row.color }}>
            <div className="channel-analytics-total">
              <h3><PlatformLogoIcon platform={row.provider} size={17} />{row.label}</h3>
              <strong>{number.format(row.total)}</strong>
            </div>
            <p>{row.activity}</p>
            {row.items.length ? <ul>{row.items.map((item) => (
              <li key={channelActivityKey(row.provider, item.id)}>
                <div><strong>{item.name || row.label}</strong><small>{item.state || "Đã từng gửi qua ReupAI"}</small></div>
                <b>{number.format(item.total)}</b>
              </li>
            ))}</ul> : <small>Chưa có kênh ghi nhận.</small>}
          </article>
        ))}
      </div>
      {activity.now > 0 && <ChannelTimeline key={account} {...summary} />}
    </section>
  );
}
