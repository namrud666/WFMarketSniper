import { Boxes, CheckSquare, RefreshCw, Search, ShoppingBag } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createMarketOrder, fetchItemDetails, fetchTopSellPrice, MarketItem } from "./lib/market";

type LocalStack = {
  gameRef: string;
  quantity: number;
  rank?: number;
  equipped: boolean;
};

type InventoryRow = {
  key: string;
  item: MarketItem;
  owned: number;
  sellQuantity: number;
  rank?: number;
  equipped: boolean;
  selected: boolean;
  marketPrice?: number;
  price?: number;
  status: string;
  category: InventoryCategory;
  setComplete?: boolean;
  ownedParts?: number;
  totalParts?: number;
};

type PriceCache = Record<string, { marketPrice: number; price: number; checkedAt: number }>;
type EquippedFilter = "all" | "equipped" | "unequipped";
type InventoryCategory = "mods" | "arcanes" | "parts" | "sets" | "other";
type CategoryFilter = "all" | Exclude<InventoryCategory, "other">;
type SetFilter = "all" | "complete" | "incomplete";
type ArcaneRankFilter = "all" | "0" | "1" | "2" | "3" | "4" | "5";

type InventoryViewProps = {
  items: MarketItem[];
  authToken: string;
  onPosted: (item: MarketItem, quantity: number, price: number, rank?: number) => void;
};

const PRICE_CACHE_KEY = "wf-inventory-price-cache-v1";
const PRICE_CACHE_TTL = 6 * 60 * 60 * 1000;

export function InventoryView({ items, authToken, onPosted }: InventoryViewProps) {
  const [rows, setRows] = useState<InventoryRow[]>([]);
  const [updatedAt, setUpdatedAt] = useState("");
  const [query, setQuery] = useState("");
  const [minimumPrice, setMinimumPrice] = useState(5);
  const [equippedFilter, setEquippedFilter] = useState<EquippedFilter>("unequipped");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [setFilter, setSetFilter] = useState<SetFilter>("all");
  const [arcaneRankFilter, setArcaneRankFilter] = useState<ArcaneRankFilter>("all");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [pricing, setPricing] = useState({ active: false, done: 0, total: 0 });
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const scanId = useRef(0);

  useEffect(() => {
    if (items.length) loadInventory();
    return () => { scanId.current += 1; };
  }, [items.length]);

  const filteredRows = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return rows.filter((row) => {
      if ((row.marketPrice ?? 0) < minimumPrice) return false;
      if (equippedFilter !== "all" && (equippedFilter === "equipped") !== row.equipped) return false;
      if (categoryFilter !== "all" && row.category !== categoryFilter) return false;
      if (row.category === "sets" && setFilter !== "all" && (setFilter === "complete") !== row.setComplete) return false;
      if (row.category === "arcanes" && arcaneRankFilter !== "all" && String(row.rank ?? 0) !== arcaneRankFilter) return false;
      return !normalized || row.item.itemName.toLowerCase().includes(normalized);
    });
  }, [rows, query, minimumPrice, equippedFilter, categoryFilter, setFilter, arcaneRankFilter]);

  const selectedRows = rows.filter((row) => row.selected && row.setComplete !== false && (row.marketPrice ?? 0) >= minimumPrice);
  const selectedCount = selectedRows.length;
  const selectedUnits = selectedRows.reduce((sum, row) => sum + row.sellQuantity, 0);

  async function loadInventory(forcePriceRefresh = false) {
    const currentScanId = ++scanId.current;
    setLoading(true);
    setMessage("");
    try {
      const response = await fetch("/local/inventory");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Could not read AlecaFrame inventory.");

      const marketByGameRef = new Map(items.filter((item) => item.gameRef).map((item) => [item.gameRef, item]));
      const cache = forcePriceRefresh ? {} : readPriceCache();
      const now = Date.now();
      const baseRows: InventoryRow[] = (data.items as LocalStack[])
        .map((stack) => ({ stack, item: marketByGameRef.get(stack.gameRef) }))
        .filter((entry): entry is { stack: LocalStack; item: MarketItem } => Boolean(entry.item))
        .map(({ stack, item }) => {
          const key = `${item.id}:${stack.rank ?? "none"}:${stack.equipped ? "equipped" : "free"}`;
          const cached = cache[key] && now - cache[key].checkedAt < PRICE_CACHE_TTL ? cache[key] : undefined;
          return {
            key,
            item,
            owned: stack.quantity,
            sellQuantity: Math.min(stack.quantity, 9999),
            rank: stack.rank,
            equipped: stack.equipped,
            selected: Boolean(cached && cached.marketPrice >= minimumPrice && !stack.equipped),
            marketPrice: cached?.marketPrice,
            price: cached?.price,
            status: cached ? "Ready" : "Checking price...",
            category: itemCategory(item)
          };
        });
      const nextRows = [...baseRows, ...buildSetRows(items, baseRows, cache, now, minimumPrice)]
        .sort((a, b) => a.item.itemName.localeCompare(b.item.itemName));

      setRows(nextRows);
      setUpdatedAt(data.updatedAt);
      const missing = nextRows.filter((row) => row.marketPrice === undefined);
      setMessage(`${nextRows.length} tradeable stacks matched. Showing only items worth ${minimumPrice}p or more.`);
      if (missing.length) void scanPrices(missing, cache, currentScanId);
    } catch (reason) {
      setRows([]);
      setMessage(reason instanceof Error ? reason.message : "Inventory sync failed.");
    } finally {
      setLoading(false);
    }
  }

  async function scanPrices(targets: InventoryRow[], cache: PriceCache, currentScanId: number) {
    setPricing({ active: true, done: 0, total: targets.length });
    let done = 0;
    for (let index = 0; index < targets.length; index += 3) {
      if (scanId.current !== currentScanId) return;
      const batch = targets.slice(index, index + 3);
      const results = await Promise.all(batch.map(async (row) => {
        try {
          const marketPrice = await fetchTopSellPrice(row.item.urlName, row.rank);
          return { key: row.key, marketPrice, price: marketPrice ? Math.max(1, marketPrice - 1) : 0, error: "" };
        } catch {
          return { key: row.key, marketPrice: 0, price: 0, error: "Price unavailable" };
        }
      }));

      const byKey = new Map(results.map((result) => [result.key, result]));
      const checkedAt = Date.now();
      for (const result of results) cache[result.key] = { marketPrice: result.marketPrice, price: result.price, checkedAt };
      localStorage.setItem(PRICE_CACHE_KEY, JSON.stringify(cache));
      setRows((current) => current.map((row) => {
        const result = byKey.get(row.key);
        if (!result) return row;
        return {
          ...row,
          marketPrice: result.marketPrice,
          price: result.price,
          selected: result.marketPrice >= minimumPrice && !row.equipped && row.setComplete !== false,
          status: result.error || (result.marketPrice >= minimumPrice ? "Ready" : `Below ${minimumPrice}p`)
        };
      }));
      done += results.length;
      setPricing({ active: true, done, total: targets.length });
      if (index + 3 < targets.length) await delay(1100);
    }
    setPricing({ active: false, done, total: targets.length });
    setMessage(`Price scan complete. Only inventory worth ${minimumPrice}p or more is listed.`);
  }

  function updateRow(key: string, change: Partial<InventoryRow>) {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...change } : row)));
  }

  function toggleAll() {
    const visibleKeys = new Set(filteredRows.map((row) => row.key));
    const allVisibleSelected = filteredRows.length > 0 && filteredRows.every((row) => row.selected);
    setRows((current) => current.map((row) => visibleKeys.has(row.key) ? { ...row, selected: row.setComplete === false ? false : !allVisibleSelected } : row));
  }

  async function sellSelected() {
    const targets = rows.filter((row) => row.selected && row.setComplete !== false && row.sellQuantity > 0 && (row.marketPrice ?? 0) >= minimumPrice);
    if (!authToken) {
      setMessage("Connect your Warframe Market account in the Market tab first.");
      return;
    }
    if (!targets.length) {
      setMessage(`Select at least one item worth ${minimumPrice} platinum or more.`);
      return;
    }

    const equippedCount = targets.filter((row) => row.equipped).length;
    const confirmed = window.confirm(
      `Post ${targets.length} visible sell orders${equippedCount ? `, including ${equippedCount} equipped mod stacks` : ""}? Prices are 1 platinum below the scanned market price.`
    );
    if (!confirmed) return;

    setPosting(true);
    setProgress({ done: 0, total: targets.length });
    let posted = 0;
    let skipped = 0;

    for (const target of targets) {
      try {
        if (!target.price) throw new Error("Skipped: no usable price");
        updateRow(target.key, { status: "Posting..." });
        const details = await fetchItemDetails(target.item.urlName);
        await delay(400);
        if (details.subtypes.length) throw new Error("Skipped: subtype must be chosen manually");
        if (details.maxCharges !== undefined) throw new Error("Skipped: charge count is unknown");
        await createMarketOrder(authToken, {
          itemId: target.item.id,
          type: "sell",
          platinum: target.price,
          quantity: Math.min(9999, target.sellQuantity),
          ...(details.bulkTradable ? { perTrade: 1 } : {}),
          ...(details.maxRank !== undefined ? { rank: target.rank ?? 0 } : {})
        });
        await delay(400);
        updateRow(target.key, { selected: false, status: "Posted" });
        onPosted(target.item, target.sellQuantity, target.price, target.rank);
        posted += 1;
      } catch (reason) {
        updateRow(target.key, { status: reason instanceof Error ? reason.message : "Failed" });
        skipped += 1;
      }
      setProgress((current) => ({ ...current, done: current.done + 1 }));
    }

    setPosting(false);
    setMessage(`Bulk sell finished: ${posted} posted, ${skipped} skipped or failed.`);
  }

  return (
    <section className="inventory-view">
      <header className="inventory-header">
        <div>
          <p className="eyebrow">AlecaFrame local sync</p>
          <h2>Account inventory</h2>
          <span>{updatedAt ? `Synced ${new Date(updatedAt).toLocaleString()}` : "Waiting for inventory"}</span>
        </div>
        <div className="top-actions">
          <button className="icon-button" onClick={() => loadInventory(true)} disabled={loading || posting || pricing.active} title="Refresh inventory and prices">
            <RefreshCw size={18} className={loading || pricing.active ? "spin" : ""} />
          </button>
          <button className="primary-button" onClick={sellSelected} disabled={posting || !selectedCount}>
            <ShoppingBag size={17} />
            {posting ? `${progress.done}/${progress.total}` : `Sell selected (${selectedCount})`}
          </button>
        </div>
      </header>

      <div className="inventory-summary">
        <div><Boxes size={18} /><strong>{filteredRows.length}</strong><span>worth {minimumPrice}p+</span></div>
        <div><CheckSquare size={18} /><strong>{selectedCount}</strong><span>selected</span></div>
        <div><ShoppingBag size={18} /><strong>{selectedUnits}</strong><span>units to list</span></div>
      </div>

      <div className="inventory-toolbar">
        <label className="search-box inventory-search">
          <Search size={17} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search your inventory" />
        </label>
        <div className="segmented inventory-filter">
          {(["unequipped", "equipped", "all"] as EquippedFilter[]).map((filter) => (
            <button key={filter} className={equippedFilter === filter ? "active" : ""} onClick={() => setEquippedFilter(filter)}>{filter}</button>
          ))}
        </div>
        <select className="category-filter" value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value as CategoryFilter)}>
          <option value="all">All items</option>
          <option value="mods">Mods</option>
          <option value="arcanes">Arcanes</option>
          <option value="parts">Parts</option>
          <option value="sets">Sets</option>
        </select>
        <select className="category-filter" value={setFilter} onChange={(event) => setSetFilter(event.target.value as SetFilter)} disabled={categoryFilter !== "sets"}>
          <option value="all">All sets</option>
          <option value="complete">Complete sets</option>
          <option value="incomplete">Incomplete sets</option>
        </select>
        <select className="category-filter" value={arcaneRankFilter} onChange={(event) => setArcaneRankFilter(event.target.value as ArcaneRankFilter)} disabled={categoryFilter !== "arcanes"}>
          <option value="all">All ranks</option>
          {[0, 1, 2, 3, 4, 5].map((rank) => <option key={rank} value={rank}>Rank {rank}</option>)}
        </select>
        <label className="minimum-price">Min <input type="number" min="5" value={minimumPrice} onChange={(event) => setMinimumPrice(Math.max(5, Number(event.target.value)))} /> p</label>
        <button className="ghost-button" onClick={toggleAll}>Select visible</button>
      </div>

      {pricing.active && <div className="price-progress"><span style={{ width: `${pricing.total ? (pricing.done / pricing.total) * 100 : 0}%` }} /></div>}
      {message && <div className="order-message inventory-message">{pricing.active ? `${message} Pricing ${pricing.done}/${pricing.total}...` : message}</div>}

      <div className="inventory-table-wrap">
        <table className="inventory-table">
          <thead><tr><th></th><th>Item</th><th>Loadout</th><th>Owned</th><th>Sell qty</th><th>Market</th><th>List at</th><th>Status</th></tr></thead>
          <tbody>
            {filteredRows.map((row) => (
              <tr key={row.key}>
                <td><input type="checkbox" checked={row.selected} disabled={row.setComplete === false} onChange={(event) => updateRow(row.key, { selected: event.target.checked })} /></td>
                <td>
                  <strong>{row.item.itemName}</strong>
                  {row.category === "arcanes" ? <span>Arcane Rank {row.rank ?? 0}</span> : row.rank !== undefined && <span>Rank {row.rank}</span>}
                  {row.category === "sets" && <span>{row.setComplete ? `Complete set x${row.owned}` : `Incomplete: ${row.ownedParts}/${row.totalParts} parts`}</span>}
                </td>
                <td><span className={`equip-pill ${row.equipped ? "equipped" : ""}`}>{row.equipped ? "Equipped" : "Free"}</span></td>
                <td>{row.owned}</td>
                <td><input type="number" min="1" max={Math.min(row.owned, 9999)} value={row.sellQuantity || ""} disabled={row.setComplete === false} onChange={(event) => updateRow(row.key, { sellQuantity: Math.max(1, Number(event.target.value)) })} /></td>
                <td>{row.marketPrice ? `${row.marketPrice}p` : "--"}</td>
                <td>{row.price ? `${row.price}p` : "--"}</td>
                <td><span className={row.status === "Posted" ? "inventory-status posted" : "inventory-status"}>{row.status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {!filteredRows.length && <div className="empty-chart">{pricing.active ? "Checking live prices. Qualifying items will appear here." : "No items match these filters."}</div>}
      </div>
    </section>
  );
}

function readPriceCache(): PriceCache {
  try { return JSON.parse(localStorage.getItem(PRICE_CACHE_KEY) ?? "{}"); } catch { return {}; }
}

function itemCategory(item: MarketItem): InventoryCategory {
  const tags = item.tags ?? [];
  if (tags.includes("set")) return "sets";
  if (tags.includes("mod")) return "mods";
  if (tags.some((tag) => tag === "arcane" || tag === "arcane_enhancement")) return "arcanes";
  if (tags.some((tag) => ["component", "blueprint", "prime", "weapon", "warframe", "archwing", "sentinel"].includes(tag))) return "parts";
  return "other";
}

function buildSetRows(items: MarketItem[], baseRows: InventoryRow[], cache: PriceCache, now: number, minimumPrice: number): InventoryRow[] {
  const quantities = new Map<string, number>();
  for (const row of baseRows) quantities.set(row.item.urlName, (quantities.get(row.item.urlName) ?? 0) + row.owned);

  return items
    .filter((item) => item.tags?.includes("set") && item.urlName.endsWith("_set"))
    .map((setItem): InventoryRow | null => {
      const prefix = setItem.urlName.slice(0, -4);
      const parts = items.filter((item) =>
        item.id !== setItem.id &&
        item.urlName.startsWith(`${prefix}_`) &&
        !item.tags?.includes("set") &&
        itemCategory(item) === "parts"
      );
      const ownedParts = parts.filter((part) => (quantities.get(part.urlName) ?? 0) > 0);
      if (!ownedParts.length || !parts.length) return null;
      const completeCount = Math.min(...parts.map((part) => quantities.get(part.urlName) ?? 0));
      const key = `${setItem.id}:set:free`;
      const cached = cache[key] && now - cache[key].checkedAt < PRICE_CACHE_TTL ? cache[key] : undefined;
      return {
        key,
        item: setItem,
        owned: completeCount,
        sellQuantity: completeCount,
        equipped: false,
        selected: Boolean(cached && cached.marketPrice >= minimumPrice && completeCount > 0),
        marketPrice: cached?.marketPrice,
        price: cached?.price,
        status: completeCount > 0 ? (cached ? "Ready" : "Checking price...") : "Incomplete set",
        category: "sets" as const,
        setComplete: completeCount > 0,
        ownedParts: ownedParts.length,
        totalParts: parts.length
      };
    })
    .filter((row): row is InventoryRow => row !== null);
}

function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
