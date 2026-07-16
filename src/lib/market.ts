export type MarketItem = {
  id: string;
  itemName: string;
  urlName: string;
  gameRef?: string;
  thumb?: string;
  tags?: string[];
};

export type MarketOrder = {
  id: string;
  itemId?: string;
  type: "buy" | "sell";
  price: number;
  quantity: number;
  visible: boolean;
  region: string;
  platform: string;
  rank?: number;
  subtype?: string;
  lastUpdate?: string;
  user: {
    name: string;
    status: string;
    reputation?: number;
  };
};

export type PricePoint = {
  date: string;
  average: number;
  weightedAverage: number;
  median: number;
  min: number;
  max: number;
  volume: number;
};

export type AuthSession = {
  token: string;
  userName: string;
};

export type MarketItemDetails = {
  bulkTradable: boolean;
  maxRank?: number;
  maxCharges?: number;
  subtypes: string[];
};

export type AccountOrder = {
  id: string;
  itemId: string;
  type: "buy" | "sell";
  platinum: number;
  quantity: number;
  createdAt: string;
};

type RawItem = {
  id: string;
  slug?: string;
  gameRef?: string;
  item_name?: string;
  url_name?: string;
  thumb?: string;
  tags?: string[];
  i18n?: {
    en?: {
      name?: string;
      thumb?: string;
    };
  };
};

const API_BASE = "/wm/v2";

export async function fetchItems(): Promise<MarketItem[]> {
  const response = await fetch(`${API_BASE}/items`, {
    headers: marketHeaders()
  });

  if (!response.ok) {
    throw new Error(`Warframe Market items request failed (${response.status})`);
  }

  const data = await response.json();
  return (data.data ?? data.payload?.items ?? []).map((item: RawItem) => ({
    id: item.id,
    itemName: item.i18n?.en?.name ?? item.item_name ?? humanizeSlug(item.slug ?? item.url_name ?? ""),
    urlName: item.slug ?? item.url_name ?? "",
    gameRef: item.gameRef,
    thumb: item.i18n?.en?.thumb ?? item.thumb,
    tags: item.tags ?? []
  })).filter((item: MarketItem) => item.urlName);
}

export async function fetchItemOrders(urlName: string): Promise<MarketOrder[]> {
  const response = await fetch(`${API_BASE}/orders/item/${urlName}`, {
    headers: marketHeaders()
  });

  if (!response.ok) {
    throw new Error(`Warframe Market orders request failed (${response.status})`);
  }

  const data = await response.json();
  return (data.data ?? data.payload?.orders ?? []).map(normalizeOrder);
}

export async function fetchRecentOrders(): Promise<MarketOrder[]> {
  const response = await fetch(`${API_BASE}/orders/recent`, { headers: marketHeaders() });
  if (!response.ok) throw new Error(`Warframe Market recent orders request failed (${response.status})`);
  const data = await response.json();
  return (data.data ?? []).map(normalizeOrder);
}

export async function fetchTopSellPrice(urlName: string, rank?: number): Promise<number> {
  const query = rank === undefined ? "" : `?rank=${rank}`;
  const response = await fetch(`${API_BASE}/orders/item/${urlName}/top${query}`, { headers: marketHeaders() });
  if (!response.ok) throw new Error(`Warframe Market top orders request failed (${response.status})`);
  const data = await response.json();
  const sells = Array.isArray(data.data?.sell) ? data.data.sell : [];
  return sells.length ? Math.min(...sells.map((order: Record<string, unknown>) => Number(order.platinum ?? 0)).filter((price: number) => price > 0)) : 0;
}

export async function fetchItemDetails(urlName: string): Promise<MarketItemDetails> {
  const response = await fetch(`${API_BASE}/item/${urlName}`, { headers: marketHeaders() });
  if (!response.ok) throw new Error(`Warframe Market item details request failed (${response.status})`);
  const { data } = await response.json();
  return {
    bulkTradable: Boolean(data?.bulkTradable),
    maxRank: data?.maxRank === undefined ? undefined : Number(data.maxRank),
    maxCharges: data?.maxCharges === undefined ? undefined : Number(data.maxCharges),
    subtypes: Array.isArray(data?.subtypes) ? data.subtypes.map(String) : []
  };
}

export async function fetchItemStatistics(urlName: string): Promise<PricePoint[]> {
  // Statistics are still served by a legacy route on some deployments. Keep
  // this optional so a history outage never takes down live orders or the ledger.
  try {
    const response = await fetch(`/wm/v1/items/${urlName}/statistics`, {
      headers: marketHeaders()
    });

    if (!response.ok) return [];

    const data = await response.json();
    const closed = data.payload?.statistics_closed ?? data.payload?.statistics ?? {};
    const rows = closed["90days"] ?? closed["48hours"] ?? [];

    return rows
      .map((row: Record<string, unknown>) => ({
        date: String(row.datetime ?? row.date ?? ""),
        average: Number(row.avg_price ?? row.average ?? 0),
        weightedAverage: Number(row.wa_price ?? row.weighted_average ?? row.avg_price ?? 0),
        median: Number(row.median ?? row.median_price ?? row.avg_price ?? 0),
        min: Number(row.min_price ?? row.min ?? 0),
        max: Number(row.max_price ?? row.max ?? 0),
        volume: Number(row.volume ?? 0)
      }))
      .filter((row: PricePoint) => row.date && row.average > 0);
  } catch {
    return [];
  }
}

export async function signIn(email: string, password: string, deviceId: string): Promise<AuthSession> {
  const response = await fetch("/wm/v1/auth/signin", {
    method: "POST",
    headers: {
      ...marketHeaders(),
      "Content-Type": "application/json",
      "Authorization": ""
    },
    body: JSON.stringify({
      auth_type: "header",
      email,
      password,
      "device-id": deviceId
    })
  });

  if (!response.ok) {
    throw new Error(await marketError(response, "Sign in failed. Check your Warframe Market email and password."));
  }

  const authorization = response.headers.get("authorization") ?? "";
  const token = authorization.replace(/^(JWT|Bearer)\s+/i, "").trim();
  const data = await response.json();

  if (!token) {
    throw new Error("Warframe Market did not return an authorization token.");
  }

  return {
    token,
    userName: String(data.payload?.user?.ingame_name ?? data.payload?.user?.ingameName ?? "Connected")
  };
}

export async function createMarketOrder(
  token: string,
  order: {
    itemId: string;
    type: "buy" | "sell";
    platinum: number;
    quantity: number;
    perTrade?: number;
    rank?: number;
    charges?: number;
    subtype?: string;
  }
): Promise<{ id: string }> {
  const response = await fetch(`${API_BASE}/order`, {
    method: "POST",
    headers: {
      ...marketHeaders(),
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`
    },
    body: JSON.stringify({ ...order, visible: true })
  });

  if (!response.ok) {
    throw new Error(await marketError(response, "Warframe Market rejected the order."));
  }

  const data = await response.json();
  if (!data.data?.id) throw new Error("Warframe Market did not confirm the new order.");
  return { id: String(data.data.id) };
}

export async function fetchMyOrders(token: string): Promise<AccountOrder[]> {
  const response = await fetch(`${API_BASE}/orders/my`, {
    headers: { ...marketHeaders(), "Authorization": `Bearer ${token}` }
  });
  if (!response.ok) throw new Error(await marketError(response, "Could not load your Warframe Market orders."));
  const data = await response.json();
  return (data.data ?? []).map((order: Record<string, unknown>) => ({
    id: String(order.id ?? ""),
    itemId: String(order.itemId ?? ""),
    type: order.type === "buy" ? "buy" : "sell",
    platinum: Number(order.platinum ?? 0),
    quantity: Number(order.quantity ?? 1),
    createdAt: String(order.createdAt ?? order.updatedAt ?? "")
  })).filter((order: AccountOrder) => order.id);
}

export async function deleteMarketOrder(token: string, orderId: string): Promise<void> {
  const response = await fetch(`${API_BASE}/order/${orderId}`, {
    method: "DELETE",
    headers: { ...marketHeaders(), "Authorization": `Bearer ${token}` }
  });
  if (!response.ok) throw new Error(await marketError(response, "Warframe Market could not remove the order."));
}

export function marketItemUrl(urlName: string): string {
  return `https://warframe.market/items/${urlName}`;
}

export function marketOrderUrl(urlName: string, side: "buy" | "sell"): string {
  return `${marketItemUrl(urlName)}?type=${side}`;
}

function marketHeaders() {
  return {
    "Accept": "application/json",
    "platform": "pc",
    "language": "en",
    "crossplay": "true"
  };
}

async function marketError(response: Response, fallback: string): Promise<string> {
  try {
    const data = await response.json();
    const requestErrors = data.error?.request;
    const inputErrors = data.error?.inputs;
    const details = [
      ...(Array.isArray(requestErrors) ? requestErrors : []),
      ...(inputErrors ? Object.entries(inputErrors).map(([field, message]) => `${field}: ${message}`) : [])
    ];
    return details.length ? details.join(" | ") : fallback;
  } catch {
    return fallback;
  }
}

function normalizeOrder(order: Record<string, any>): MarketOrder {
  return {
    id: String(order.id ?? crypto.randomUUID()),
    itemId: order.itemId ? String(order.itemId) : undefined,
    type: (order.type ?? order.order_type) === "buy" ? "buy" : "sell",
    price: Number(order.platinum ?? 0),
    quantity: Number(order.quantity ?? 1),
    visible: Boolean(order.visible ?? true),
    region: String(order.region ?? "en"),
    platform: String(order.platform ?? order.user?.platform ?? "pc"),
    rank: order.rank === undefined && order.mod_rank === undefined
      ? undefined
      : Number(order.rank ?? order.mod_rank),
    subtype: order.subtype ? String(order.subtype) : undefined,
    lastUpdate: order.updatedAt ?? order.last_update ? String(order.updatedAt ?? order.last_update) : undefined,
    user: {
      name: String(order.user?.ingameName ?? order.user?.ingame_name ?? order.user?.name ?? "Unknown"),
      status: String(order.user?.status ?? "offline").toLowerCase(),
      reputation: order.user?.reputation === undefined ? undefined : Number(order.user.reputation)
    }
  };
}

function humanizeSlug(slug: string): string {
  return slug
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
