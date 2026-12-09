export const CHANNEL_ACTIVITY_EVENT = "reupai:channel-activity";

export const CHANNEL_PLATFORMS = {
  youtube: { label: "YouTube", activity: "Video đã gửi", color: "#ff6275" },
  facebook: { label: "Facebook Page", activity: "Bài đã gửi", color: "#78a8ff" },
  tiktok: { label: "TikTok", activity: "Bản nháp đã gửi", color: "#60e4d7" },
};

export function channelActivityKey(provider, id) {
  return `${provider}:${id}`;
}

function calendarKey(value) {
  return [value.getFullYear(), value.getMonth() + 1, value.getDate()].join("-");
}

export function summarizeChannelActivity({ history, connected, range, now }) {
  const dates = [];
  const bucketIndex = new Map();
  for (let offset = range - 1; offset >= 0; offset--) {
    const date = new Date(now);
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - offset);
    const key = calendarKey(date);
    bucketIndex.set(key, dates.length);
    dates.push({ key, date });
  }

  const channels = new Map();
  for (const entry of [...history, ...connected]) {
    if (!Object.hasOwn(CHANNEL_PLATFORMS, entry?.provider) || !entry.id) continue;
    const id = String(entry.id);
    const key = channelActivityKey(entry.provider, id);
    let channel = channels.get(key);
    if (!channel) {
      channel = { id, key, provider: entry.provider, name: "", state: "", counts: dates.map(() => 0), jobs: new Set() };
      channels.set(key, channel);
    }
    channel.name = entry.name || entry.title || channel.name;
    if (entry.state) channel.state = entry.state;
    const sends = Array.isArray(entry.activity) ? entry.activity : [];
    for (const activity of sends) {
      const at = Number(activity?.at);
      if (!Number.isFinite(at) || at > now || !activity?.id || channel.jobs.has(activity.id)) continue;
      const index = bucketIndex.get(calendarKey(new Date(at)));
      if (index === undefined) continue;
      channel.jobs.add(activity.id);
      channel.counts[index] += 1;
    }
  }
  const rows = Object.entries(CHANNEL_PLATFORMS).map(([provider, definition]) => {
    const items = Array.from(channels.values()).filter((channel) => channel.provider === provider)
      .map(({ jobs, ...channel }) => ({
        ...channel,
        total: channel.counts.reduce((total, count) => total + count, 0),
      }))
      .sort((a, b) => Number(Boolean(b.state)) - Number(Boolean(a.state)) || b.total - a.total || a.name.localeCompare(b.name, "vi"));
    return { ...definition, provider, items, total: items.reduce((total, channel) => total + channel.total, 0) };
  });
  return { dates, rows };
}

export function readChannelActivity(accountId) {
  if (!accountId) return [];
  try {
    const value = JSON.parse(localStorage.getItem(`reupai:channels:v1:${accountId}`));
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}

export function recordChannelActivity(accountId, provider, identity, jobId) {
  if (!accountId || !Object.hasOwn(CHANNEL_PLATFORMS, provider) || !identity?.id) return;
  const channels = readChannelActivity(accountId);
  const id = String(identity.id);
  const index = channels.findIndex(channel => channel?.provider === provider && String(channel.id) === id);
  const previous = channels[index];
  const activity = Array.isArray(previous?.activity) ? [...previous.activity] : [];
  if (jobId && !activity.some(job => job?.id === jobId)) activity.push({ id: jobId, at: Date.now() });
  const channel = { provider, id, name: identity.name || identity.title || previous?.name, activity: activity.slice(-2000) };
  if (index < 0) channels.push(channel);
  else channels[index] = channel;
  try {
    localStorage.setItem(`reupai:channels:v1:${accountId}`, JSON.stringify(channels));
    window.dispatchEvent(new Event(CHANNEL_ACTIVITY_EVENT));
  } catch { /* Posting remains available when browser storage is disabled. */ }
}
