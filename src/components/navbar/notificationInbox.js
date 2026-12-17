// The API orders notifications newest first. Keep the cursor for any older
// pages already loaded while polling the first page for changes.
export function mergeNotifications(previous, incoming, append = false) {
  if (!previous) return incoming;
  if (append) {
    const existing = new Set(previous.notifications.map((item) => item.id));
    return {
      notifications: [...previous.notifications, ...incoming.notifications.filter((item) => !existing.has(item.id))],
      nextCursor: incoming.nextCursor,
      paged: true,
    };
  }

  if (!previous.paged || !incoming.nextCursor) return incoming;
  const boundary = previous.notifications.findIndex((item) => item.id === incoming.nextCursor);
  if (boundary < 0) return incoming;
  return {
    notifications: [...incoming.notifications, ...previous.notifications.slice(boundary + 1)],
    nextCursor: previous.nextCursor,
    paged: true,
  };
}

export function markNotificationsRead(page, { id, throughId }, readAt) {
  if (!page) return page;
  // A notification arriving during "read all" must stay unread.
  const through = page.notifications.findIndex((item) => item.id === throughId);
  return {
    ...page,
    notifications: page.notifications.map((item, index) =>
      !item.readAt && (item.id === id || (through >= 0 && index >= through))
        ? { ...item, readAt }
        : item
    ),
  };
}

export function localDestination(href) {
  return typeof href === 'string' && href.startsWith('/') &&
    !href.startsWith('//') && !/[\\\s]/.test(href) ? href : null;
}
