import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  BarChart3,
  Boxes,
  Copy,
  Crosshair,
  ExternalLink,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { useEffect, useMemo, useState } from "react";
import {
  fetchItemOrders,
  fetchItems,
  fetchItemDetails,
  fetchItemStatistics,
  fetchRecentOrders,
  fetchMyOrders,
  createMarketOrder,
  deleteMarketOrder,
  marketItemUrl,
  signIn,
  MarketItem,
  MarketItemDetails,
  MarketOrder,
  PricePoint
} from "./lib/market";
import { InventoryView } from "./InventoryView";

type SnipeRule = {
  id: string;
  itemName: string;
  urlName: string;
  maxBuy: number;
  targetSell: number;
  quantity: number;
  rank?: number;
  createdAt: string;
};

type TradeLog = {
  id: string;
  side: "buy" | "sell";
  itemName: string;
  urlName: string;
  price: number;
  quantity: number;
  rank?: number;
  status: "draft" | "posted" | "filled" | "cancelled";
  createdAt: string;
};

type DraftForm = {
  side: "buy" | "sell";
  price: number;
  quantity: number;
  perTrade: number;
  rank: number;
  charges: number;
  subtype: string;
};

type HuntDeal = {
  key: string;
  item: MarketItem;
  seller: string;
  buyPrice: number;
  resellPrice: number;
  profit: number;
  roi: number;
  quantity: number;
  rank?: number;
  subtype?: string;
  kind: "Instant buyer" | "Undercut gap";
};

type HuntSeed = {
  item: MarketItem;
  score: number;
};

const STATUS_ORDER = ["draft", "posted", "filled", "cancelled"] as const;
const HUNT_MIN_PROFIT = 15;
const HUNT_MIN_ROI = 0.15;
const HUNT_DEEP_SCAN_LIMIT = 200;
const HUNT_RESULT_LIMIT = 100;

const sampleItems: MarketItem[] = [
  { id: "sample-1", itemName: "Wisp Prime Set", urlName: "wisp_prime_set" },
  { id: "sample-2", itemName: "Gauss Prime Set", urlName: "gauss_prime_set" },
  { id: "sample-3", itemName: "Glaive Prime Set", urlName: "glaive_prime_set" }
];

export function App() {
  const [activeView, setActiveView] = useState<"market" | "hunt" | "inventory">("market");
  const [items, setItems] = useState<MarketItem[]>([]);
  const [selected, setSelected] = useState<MarketItem | null>(null);
  const [query, setQuery] = useState("");
  const [orders, setOrders] = useState<MarketOrder[]>([]);
  const [stats, setStats] = useState<PricePoint[]>([]);
  const [rules, setRules] = useLocalStorage<SnipeRule[]>("wf-sniper-rules", []);
  const [trades, setTrades] = useLocalStorage<TradeLog[]>("wf-sniper-trades", []);
  const [loadingItems, setLoadingItems] = useState(true);
  const [loadingMarket, setLoadingMarket] = useState(false);
  const [error, setError] = useState("");
  const [orderMessage, setOrderMessage] = useState("");
  const [authToken, setAuthToken] = useState(() => sessionStorage.getItem("wf-market-token") ?? "");
  const [authUser, setAuthUser] = useState(() => sessionStorage.getItem("wf-market-user") ?? "");
  const [loginForm, setLoginForm] = useState({ email: "", password: "" });
  const [authBusy, setAuthBusy] = useState(false);
  const [posting, setPosting] = useState(false);
  const [removingOffer, setRemovingOffer] = useState(false);
  const [removeSide, setRemoveSide] = useState<"sell" | "buy">("sell");
  const [ruleForm, setRuleForm] = useState({ maxBuy: 0, targetSell: 0, quantity: 1 });
  const [draftForm, setDraftForm] = useState<DraftForm>({
    side: "buy",
    price: 0,
    quantity: 1,
    perTrade: 1,
    rank: 0,
    charges: 0,
    subtype: ""
  });
  const [itemDetails, setItemDetails] = useState<MarketItemDetails | null>(null);
  const [marketRank, setMarketRank] = useState(0);
  const [hunting, setHunting] = useState(false);
  const [huntDeals, setHuntDeals] = useState<HuntDeal[]>([]);
  const [huntMessage, setHuntMessage] = useState("");

  useEffect(() => {
    let ignore = false;

    fetchItems()
      .then((nextItems) => {
        if (ignore) return;
        setItems(nextItems);
        const firstPrimeSet = nextItems.find((item) => item.itemName.toLowerCase().includes("prime set"));
        setSelected(firstPrimeSet ?? nextItems[0] ?? null);
        setError("");
      })
      .catch((reason) => {
        if (ignore) return;
        setItems(sampleItems);
        setSelected(sampleItems[0]);
        setError(reason instanceof Error ? reason.message : "Could not reach Warframe Market");
      })
      .finally(() => {
        if (!ignore) setLoadingItems(false);
      });

    return () => {
      ignore = true;
    };
  }, []);

  useEffect(() => {
    if (!selected) return;
    refreshSelected(selected);
  }, [selected?.urlName]);

  const filteredItems = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    const source = items.length ? items : sampleItems;
    if (!normalized) return source.slice(0, 24);

    return source
      .filter((item) => item.itemName.toLowerCase().includes(normalized))
      .slice(0, 40);
  }, [items, query]);

  const selectedIsArcane = isArcaneMarketItem(selected);
  const rankedOrders = useMemo(
    () => selectedIsArcane ? orders.filter((order) => (order.rank ?? 0) === marketRank) : orders,
    [orders, selectedIsArcane, marketRank]
  );

  const liveSellers = useMemo(
    () =>
      rankedOrders
        .filter((order) => order.visible && order.type === "sell" && isLiveStatus(order.user.status))
        .sort((a, b) => a.price - b.price),
    [rankedOrders]
  );

  const liveBuyers = useMemo(
    () =>
      rankedOrders
        .filter((order) => order.visible && order.type === "buy" && isLiveStatus(order.user.status))
        .sort((a, b) => b.price - a.price),
    [rankedOrders]
  );

  const signal = useMemo(() => {
    const sellPrices = liveSellers.map((order) => order.price);
    const buyPrices = liveBuyers.map((order) => order.price);
    const bestSell = sellPrices[0] ?? 0;
    const bestBuy = buyPrices[0] ?? 0;
    const medianSell = percentile(sellPrices, 0.5);
    const p25Sell = percentile(sellPrices, 0.25);
    const spread = bestSell && bestBuy ? bestSell - bestBuy : 0;
    const suggestedBuy = Math.max(1, Math.floor((p25Sell || bestSell || medianSell) * 0.82));
    const latestMedian = !selectedIsArcane && stats.length ? stats[stats.length - 1].median : 0;
    const suggestedSell = Math.ceil(medianSell || latestMedian || bestSell || 1);

    return {
      bestSell,
      bestBuy,
      spread,
      medianSell,
      suggestedBuy,
      suggestedSell,
      sellerCount: liveSellers.length,
      buyerCount: liveBuyers.length
    };
  }, [liveSellers, liveBuyers, stats, selectedIsArcane]);

  const opportunities = useMemo(() => {
    return rules
      .map((rule) => {
        const matchingSeller = selected?.urlName === rule.urlName &&
          (!selectedIsArcane || (rule.rank ?? 0) === marketRank)
          ? liveSellers.find((order) => order.price <= rule.maxBuy)
          : undefined;
        const expectedProfit = matchingSeller ? Math.max(0, rule.targetSell - matchingSeller.price) * rule.quantity : 0;
        const margin = matchingSeller && rule.targetSell ? expectedProfit / (matchingSeller.price * rule.quantity) : 0;
        return { rule, matchingSeller, expectedProfit, margin };
      })
      .sort((a, b) => b.expectedProfit - a.expectedProfit);
  }, [rules, liveSellers, selected, selectedIsArcane, marketRank]);

  const historyChart = useMemo(() => {
    return trades
      .slice()
      .reverse()
      .slice(-18)
      .map((trade) => ({
        label: new Date(trade.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
        buy: trade.side === "buy" ? trade.price * trade.quantity : 0,
        sell: trade.side === "sell" ? trade.price * trade.quantity : 0,
        status: trade.status
      }));
  }, [trades]);

  function refreshSelected(item = selected) {
    if (!item) return;
    setLoadingMarket(true);
    setError("");
    Promise.all([fetchItemOrders(item.urlName), fetchItemStatistics(item.urlName), fetchItemDetails(item.urlName)])
      .then(([nextOrders, nextStats, nextDetails]) => {
        setOrders(nextOrders);
        setStats(nextStats);
        setItemDetails(nextDetails);
        setDraftForm((current) => ({
          ...current,
          perTrade: 1,
          rank: isArcaneMarketItem(item) ? marketRank : 0,
          charges: nextDetails.maxCharges ?? 0,
          subtype: nextDetails.subtypes[0] ?? ""
        }));
      })
      .catch((reason) => {
        setOrders([]);
        setStats([]);
        setItemDetails(null);
        setError(reason instanceof Error ? reason.message : "Could not load market data");
      })
      .finally(() => setLoadingMarket(false));
  }

  function addRule() {
    if (!selected) return;
    const maxBuy = Number(ruleForm.maxBuy || signal.suggestedBuy);
    const targetSell = Number(ruleForm.targetSell || signal.suggestedSell);
    const quantity = Math.max(1, Number(ruleForm.quantity || 1));

    setRules([
      {
        id: crypto.randomUUID(),
        itemName: selected.itemName,
        urlName: selected.urlName,
        maxBuy,
        targetSell,
        quantity,
        ...(itemDetails?.maxRank !== undefined ? { rank: draftForm.rank } : {}),
        createdAt: new Date().toISOString()
      },
      ...rules
    ]);
  }

  function addTrade(side: "buy" | "sell", status: TradeLog["status"] = "draft") {
    if (!selected) return null;
    const fallbackPrice = side === "buy" ? signal.suggestedBuy : signal.suggestedSell;
    const trade: TradeLog = {
      id: crypto.randomUUID(),
      side,
      itemName: selected.itemName,
      urlName: selected.urlName,
      price: Math.max(1, Number(draftForm.price || fallbackPrice)),
      quantity: Math.max(1, Number(draftForm.quantity || 1)),
      ...(itemDetails?.maxRank !== undefined ? { rank: draftForm.rank } : {}),
      status,
      createdAt: new Date().toISOString()
    };
    setTrades([trade, ...trades]);
    return trade;
  }

  function saveDraft() {
    const trade = addTrade(draftForm.side, "draft");
    if (trade) {
      setOrderMessage(`${trade.side === "buy" ? "Buy" : "Sell"} draft saved: ${trade.itemName}, ${trade.price}p x${trade.quantity}.`);
    }
  }

  async function connectAccount() {
    if (!loginForm.email.trim() || !loginForm.password) {
      setOrderMessage("Enter your Warframe Market email and password first.");
      return;
    }

    setAuthBusy(true);
    setOrderMessage("");
    try {
      let deviceId = localStorage.getItem("wf-market-device-id");
      if (!deviceId) {
        deviceId = crypto.randomUUID();
        localStorage.setItem("wf-market-device-id", deviceId);
      }
      const session = await signIn(loginForm.email.trim(), loginForm.password, deviceId);
      sessionStorage.setItem("wf-market-token", session.token);
      sessionStorage.setItem("wf-market-user", session.userName);
      setAuthToken(session.token);
      setAuthUser(session.userName);
      setLoginForm({ email: "", password: "" });
      setOrderMessage(`Connected as ${session.userName}. One-click posting is ready.`);
    } catch (reason) {
      setOrderMessage(reason instanceof Error ? reason.message : "Could not connect the account.");
    } finally {
      setAuthBusy(false);
    }
  }

  function disconnectAccount() {
    sessionStorage.removeItem("wf-market-token");
    sessionStorage.removeItem("wf-market-user");
    setAuthToken("");
    setAuthUser("");
    setOrderMessage("Warframe Market account disconnected from this session.");
  }

  async function removeLatestOffer() {
    if (!authToken || removingOffer) return;
    setRemovingOffer(true);
    setOrderMessage("");
    try {
      const accountOrders = await fetchMyOrders(authToken);
      const latest = accountOrders
        .slice()
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0];
      if (!latest) {
        setOrderMessage("Your Warframe Market account has no active offers to remove.");
        return;
      }

      const item = items.find((candidate) => candidate.id === latest.itemId);
      const itemName = item?.itemName ?? "Unknown item";
      const confirmed = window.confirm(
        `Remove your latest ${latest.type} offer?\n\n${itemName} - ${latest.platinum}p x${latest.quantity}`
      );
      if (!confirmed) return;

      await deleteMarketOrder(authToken, latest.id);
      let marked = false;
      setTrades(trades.map((trade) => {
        if (!marked && trade.status === "posted" && (!item || trade.urlName === item.urlName)) {
          marked = true;
          return { ...trade, status: "cancelled" };
        }
        return trade;
      }));
      setOrderMessage(`Removed latest offer: ${itemName}, ${latest.platinum}p x${latest.quantity}.`);
      if (item?.urlName === selected?.urlName) refreshSelected();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not remove the latest offer.";
      if (/unauthorized|token|auth/i.test(message)) disconnectAccount();
      setOrderMessage(message);
    } finally {
      setRemovingOffer(false);
    }
  }

  async function removeListedOrders() {
    if (!authToken || removingOffer) return;
    setRemovingOffer(true);
    setOrderMessage("");
    try {
      const matchingOrders = (await fetchMyOrders(authToken))
        .filter((order) => order.type === removeSide)
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      if (!matchingOrders.length) {
        setOrderMessage(`Your account has no active ${removeSide} orders to remove.`);
        return;
      }

      const confirmed = window.confirm(
        `Remove all ${matchingOrders.length} active ${removeSide} orders from Warframe Market?\n\nThis cannot be undone.`
      );
      if (!confirmed) return;

      let removed = 0;
      let failed = 0;
      for (const order of matchingOrders) {
        try {
          await deleteMarketOrder(authToken, order.id);
          removed += 1;
        } catch {
          failed += 1;
        }
        setOrderMessage(`Removing ${removeSide} orders: ${removed + failed}/${matchingOrders.length}...`);
        if (removed + failed < matchingOrders.length) await pause(400);
      }

      setTrades(trades.map((trade) =>
        trade.side === removeSide && trade.status === "posted" ? { ...trade, status: "cancelled" } : trade
      ));
      setOrderMessage(`Removed ${removed} ${removeSide} orders${failed ? `; ${failed} failed` : ""}.`);
      refreshSelected();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : `Could not remove ${removeSide} orders.`;
      if (/unauthorized|token|auth/i.test(message)) disconnectAccount();
      setOrderMessage(message);
    } finally {
      setRemovingOffer(false);
    }
  }

  async function postOrder() {
    if (!selected || !authToken) {
      setOrderMessage("Connect your Warframe Market account before posting.");
      return;
    }

    const fallbackPrice = draftForm.side === "buy" ? signal.suggestedBuy : signal.suggestedSell;
    const price = Math.max(1, Number(draftForm.price || fallbackPrice));
    const quantity = Math.max(1, Number(draftForm.quantity || 1));
    setPosting(true);
    setOrderMessage("");

    try {
      await createMarketOrder(authToken, {
        itemId: selected.id,
        type: draftForm.side,
        platinum: price,
        quantity,
        ...(itemDetails?.bulkTradable ? { perTrade: Math.max(1, draftForm.perTrade) } : {}),
        ...(itemDetails?.maxRank !== undefined ? { rank: draftForm.rank } : {}),
        ...(itemDetails?.maxCharges !== undefined ? { charges: draftForm.charges } : {}),
        ...(itemDetails?.subtypes.length ? { subtype: draftForm.subtype } : {})
      });
      const trade = addTrade(draftForm.side, "posted");
      setOrderMessage(
        `${trade?.side === "buy" ? "Buy" : "Sell"} order posted successfully: ${selected.itemName}, ${price}p x${quantity}.`
      );
      refreshSelected();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Could not post the order.";
      if (/unauthorized|token|auth/i.test(message)) disconnectAccount();
      setOrderMessage(message);
    } finally {
      setPosting(false);
    }
  }

  function updateTradeStatus(id: string, status: TradeLog["status"]) {
    setTrades(trades.map((trade) => (trade.id === id ? { ...trade, status } : trade)));
  }

  function logInventorySale(item: MarketItem, quantity: number, price: number, rank?: number) {
    setTrades([
      {
        id: crypto.randomUUID(),
        side: "sell",
        itemName: item.itemName,
        urlName: item.urlName,
        price,
        quantity,
        ...(rank !== undefined ? { rank } : {}),
        status: "posted",
        createdAt: new Date().toISOString()
      },
      ...trades
    ]);
  }

  function loadSuggestedDraft(side: "buy" | "sell") {
    setDraftForm({
      side,
      price: side === "buy" ? signal.suggestedBuy : signal.suggestedSell,
      quantity: 1,
      perTrade: 1,
      rank: selectedIsArcane ? marketRank : 0,
      charges: itemDetails?.maxCharges ?? 0,
      subtype: itemDetails?.subtypes[0] ?? ""
    });
  }

  function selectArcaneRank(rank: number) {
    setMarketRank(rank);
    setDraftForm((current) => ({ ...current, rank }));
  }

  async function runHunt() {
    if (hunting) return;
    setHunting(true);
    setHuntDeals([]);
    setHuntMessage("Scanning recent online orders...");

    try {
      const recentOrders = await fetchRecentOrders();
      const itemById = new Map(items.map((item) => [item.id, item]));
      const grouped = new Map<string, MarketOrder[]>();

      for (const order of recentOrders) {
        if (!order.itemId || !order.visible || order.price <= 0 || !isLiveStatus(order.user.status)) continue;
        const key = [order.itemId, order.rank ?? "base", order.subtype ?? "default"].join(":");
        grouped.set(key, [...(grouped.get(key) ?? []), order]);
      }

      const candidateByItem = new Map<string, HuntSeed>();
      for (const group of grouped.values()) {
        const item = itemById.get(group[0]?.itemId ?? "");
        if (!item) continue;
        const sells = group.filter((order) => order.type === "sell").sort((a, b) => a.price - b.price);
        const buys = group.filter((order) => order.type === "buy").sort((a, b) => b.price - a.price);
        const cheapest = sells[0];
        if (!cheapest) continue;
        const bestBuyer = buys.find((order) => order.user.name !== cheapest.user.name);
        const nextSeller = sells.find((order, index) => index > 0 && order.user.name !== cheapest.user.name);
        const observedTarget = Math.max(bestBuyer?.price ?? 0, nextSeller ? nextSeller.price - 1 : 0);
        const observedProfit = Math.max(0, observedTarget - cheapest.price);
        const score = observedProfit * 1000 + cheapest.price;
        const current = candidateByItem.get(item.id);
        if (!current || score > current.score) candidateByItem.set(item.id, { item, score });
      }

      const promising = Array.from(candidateByItem.values())
        .sort((a, b) => b.score - a.score)
        .slice(0, HUNT_DEEP_SCAN_LIMIT);
      const verified: HuntDeal[] = [];

      for (let index = 0; index < promising.length; index += 1) {
        const candidate = promising[index];
        setHuntMessage(`Deep scanning ${index + 1}/${promising.length} items - ${verified.length} deals verified...`);
        try {
          const fullBook = await fetchItemOrders(candidate.item.urlName);
          const variants = new Map<string, MarketOrder[]>();
          for (const order of fullBook) {
            const variantKey = [order.rank ?? "base", order.subtype ?? "default"].join(":");
            variants.set(variantKey, [...(variants.get(variantKey) ?? []), order]);
          }
          for (const [variantKey, variantOrders] of variants) {
            const example = variantOrders[0];
            const deal = findHuntDeal(
              candidate.item,
              `${candidate.item.id}:${variantKey}`,
              variantOrders,
              example?.rank,
              example?.subtype
            );
            if (deal) verified.push(deal);
          }
          setHuntDeals(rankHuntDeals(verified.slice()).slice(0, HUNT_RESULT_LIMIT));
          if (index < promising.length - 1) await pause(400);
        } catch {
          // A single stale or unavailable item should not stop the full hunt.
        }
      }

      const ranked = rankHuntDeals(verified)
        .slice(0, HUNT_RESULT_LIMIT);
      setHuntDeals(ranked);
      setHuntMessage(ranked.length
        ? `${ranked.length} verified deals found after scanning ${promising.length} active-market items.`
        : `No verified deals currently exceed 15p profit with at least 15% ROI.`);
    } catch (reason) {
      setHuntDeals([]);
      setHuntMessage(reason instanceof Error ? reason.message : "The market hunt could not be completed.");
    } finally {
      setHunting(false);
    }
  }

  async function copyHuntWhisper(deal: HuntDeal) {
    const rankLabel = deal.rank === undefined ? "" : ` (${isArcaneMarketItem(deal.item) ? "Arcane Rank" : "Rank"} ${deal.rank})`;
    const variant = [rankLabel, deal.subtype ? ` (${deal.subtype})` : ""].join("");
    const whisper = `/w ${deal.seller} Hi! I want to buy: "${deal.item.itemName}${variant}" for ${deal.buyPrice} platinum. (warframe.market)`;
    try {
      await navigator.clipboard.writeText(whisper);
      setHuntMessage(`Whisper copied for ${deal.seller}. Paste it in Warframe chat.`);
    } catch {
      setHuntMessage(whisper);
    }
  }

  function openHuntItem(deal: HuntDeal) {
    setMarketRank(deal.rank ?? 0);
    setSelected(deal.item);
    setDraftForm((current) => ({
      ...current,
      side: "sell",
      price: deal.resellPrice,
      quantity: deal.quantity,
      rank: deal.rank ?? 0,
      subtype: deal.subtype ?? ""
    }));
    setHuntMessage(`${deal.item.itemName} loaded with a ${deal.resellPrice}p resale draft.`);
    setActiveView("market");
  }

  function openHuntView() {
    setActiveView("hunt");
    if (!hunting && !huntDeals.length) void runHunt();
  }

  const selectedUrl = selected ? marketItemUrl(selected.urlName) : "";

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand-row">
          <div className="mark">
            <ShieldCheck size={20} />
          </div>
          <div>
            <h1>Market Sniper</h1>
            <span>PC / EN</span>
          </div>
        </div>

        <div className="view-tabs">
          <button className={activeView === "market" ? "active" : ""} onClick={() => setActiveView("market")}>
            <BarChart3 size={16} /> Market
          </button>
          <button className={activeView === "hunt" ? "active" : ""} onClick={openHuntView}>
            <Crosshair size={16} /> Hunt
          </button>
          <button className={activeView === "inventory" ? "active" : ""} onClick={() => setActiveView("inventory")}>
            <Boxes size={16} /> Inventory
          </button>
        </div>

        {activeView === "market" && <>
        <label className="search-box">
          <Search size={17} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={loadingItems ? "Loading items..." : "Search prime sets, mods, parts"}
          />
        </label>

        <div className="item-list">
          {filteredItems.map((item) => (
            <button
              className={item.urlName === selected?.urlName ? "item-button active" : "item-button"}
              key={item.id}
              onClick={() => {
                setMarketRank(0);
                setSelected(item);
              }}
            >
              <span>{item.itemName}</span>
              <ExternalLink size={14} />
            </button>
          ))}
        </div>
        </>}
      </aside>

      <section className="workspace">
        {activeView === "inventory" ? (
          <InventoryView items={items} authToken={authToken} onPosted={logInventorySale} />
        ) : activeView === "hunt" ? (
          <HuntView
            deals={huntDeals}
            message={huntMessage}
            hunting={hunting}
            onScan={runHunt}
            onCopy={copyHuntWhisper}
            onLoad={openHuntItem}
          />
        ) : (
        <>
        <header className="topbar">
          <div>
            <p className="eyebrow">Warframe.market live board</p>
            <h2>{selected ? `${selected.itemName}${selectedIsArcane ? ` - Rank ${marketRank}` : ""}` : "Select an item"}</h2>
          </div>
          <div className="top-actions">
            <button className="hunt-button" onClick={openHuntView}>
              <Crosshair size={17} className={hunting ? "spin" : ""} />
              {hunting ? "Hunting..." : "Hunt"}
            </button>
            <button className="icon-button" onClick={() => refreshSelected()} title="Refresh market data">
              <RefreshCw size={18} className={loadingMarket ? "spin" : ""} />
            </button>
            <a className="text-button" href={selectedUrl} target="_blank" rel="noreferrer">
              <ExternalLink size={17} />
              Open
            </a>
          </div>
        </header>

        {error && <div className="notice">{error}</div>}

        <section className="account-strip">
          {authToken ? (
            <>
              <div className="account-state">
                <ShieldCheck size={17} />
                <span>Connected as <strong>{authUser}</strong></span>
              </div>
              <div className="account-actions">
                <select className="remove-side-select" value={removeSide} onChange={(event) => setRemoveSide(event.target.value as "sell" | "buy")} disabled={removingOffer}>
                  <option value="sell">Sell orders</option>
                  <option value="buy">Buy orders</option>
                </select>
                <button className="danger-button" onClick={removeListedOrders} disabled={removingOffer}>
                  <Trash2 size={16} />
                  Remove listed
                </button>
                <button className="danger-button" onClick={removeLatestOffer} disabled={removingOffer}>
                  <Trash2 size={16} />
                  {removingOffer ? "Removing..." : "Remove latest offer"}
                </button>
                <button className="ghost-button" onClick={disconnectAccount}>
                  <LogOut size={16} />
                  Disconnect
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="account-login">
                <input
                  type="email"
                  autoComplete="username"
                  placeholder="Warframe Market email"
                  value={loginForm.email}
                  onChange={(event) => setLoginForm({ ...loginForm, email: event.target.value })}
                />
                <input
                  type="password"
                  autoComplete="current-password"
                  placeholder="Password"
                  value={loginForm.password}
                  onChange={(event) => setLoginForm({ ...loginForm, password: event.target.value })}
                  onKeyDown={(event) => event.key === "Enter" && connectAccount()}
                />
                <button className="primary-button compact" onClick={connectAccount} disabled={authBusy}>
                  <LogIn size={16} />
                  {authBusy ? "Connecting..." : "Connect account"}
                </button>
              </div>
              <span className="credential-note">Session only. Password is never saved.</span>
            </>
          )}
        </section>

        {selectedIsArcane && (
          <section className="arcane-rank-strip">
            <span>Arcane rank</span>
            <div className="segmented arcane-rank-filter" aria-label="Arcane rank filter">
              {[0, 1, 2, 3, 4, 5].map((rank) => (
                <button key={rank} className={marketRank === rank ? "active" : ""} onClick={() => selectArcaneRank(rank)}>
                  Rank {rank}
                </button>
              ))}
            </div>
            <strong>{liveSellers.length} sellers / {liveBuyers.length} buyers</strong>
          </section>
        )}

        <section className="metric-grid">
          <Metric label="Lowest seller" value={formatPlat(signal.bestSell)} tone="green" />
          <Metric label="Highest buyer" value={formatPlat(signal.bestBuy)} tone="amber" />
          <Metric label="Median sell" value={formatPlat(signal.medianSell)} tone="blue" />
          <Metric label="Spread" value={formatPlat(signal.spread)} tone={signal.spread > 0 ? "red" : "muted"} />
        </section>

        <section className="content-grid">
          <div className="panel signal-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Signal</p>
                <h3>Snipe rule</h3>
              </div>
              <Activity size={19} />
            </div>

            <div className="signal-strip">
              <div>
                <span>Buy cap</span>
                <strong>{formatPlat(signal.suggestedBuy)}</strong>
              </div>
              <div>
                <span>Resell</span>
                <strong>{formatPlat(signal.suggestedSell)}</strong>
              </div>
              <div>
                <span>Live book</span>
                <strong>
                  {signal.sellerCount}/{signal.buyerCount}
                </strong>
              </div>
            </div>

            <div className="form-grid three">
              <label>
                Max buy
                <input
                  type="number"
                  min="1"
                  value={ruleForm.maxBuy || ""}
                  placeholder={String(signal.suggestedBuy || "")}
                  onChange={(event) => setRuleForm({ ...ruleForm, maxBuy: Number(event.target.value) })}
                />
              </label>
              <label>
                Target sell
                <input
                  type="number"
                  min="1"
                  value={ruleForm.targetSell || ""}
                  placeholder={String(signal.suggestedSell || "")}
                  onChange={(event) => setRuleForm({ ...ruleForm, targetSell: Number(event.target.value) })}
                />
              </label>
              <label>
                Qty
                <input
                  type="number"
                  min="1"
                  value={ruleForm.quantity}
                  onChange={(event) => setRuleForm({ ...ruleForm, quantity: Number(event.target.value) })}
                />
              </label>
            </div>
            <button className="primary-button" onClick={addRule} disabled={!selected}>
              <Plus size={17} />
              Add watch
            </button>

            <div className="rule-list">
              {opportunities.map(({ rule, matchingSeller, expectedProfit, margin }) => (
                <article className="rule-row" key={rule.id}>
                  <div>
                    <strong>{rule.itemName}</strong>
                    <span>
                      {rule.rank !== undefined ? `Rank ${rule.rank} / ` : ""}&lt;= {rule.maxBuy}p / sell {rule.targetSell}p / x{rule.quantity}
                    </span>
                  </div>
                  <div className={matchingSeller ? "pill hot" : "pill"}>
                    {matchingSeller ? `+${expectedProfit}p ${Math.round(margin * 100)}%` : "Watching"}
                  </div>
                  <button
                    className="ghost-icon"
                    onClick={() => setRules(rules.filter((existing) => existing.id !== rule.id))}
                    title="Delete watch"
                  >
                    <Trash2 size={15} />
                  </button>
                </article>
              ))}
              {!rules.length && <div className="empty-line">No watches yet.</div>}
            </div>
          </div>

          <div className="panel chart-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">{selectedIsArcane ? "All-rank closed orders" : "90 day closed orders"}</p>
                <h3>{selectedIsArcane ? "Price history - all ranks" : "Price history"}</h3>
              </div>
              <BarChart3 size={19} />
            </div>
            <div className="chart-box">
              {stats.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={stats.slice(-45)} margin={{ top: 8, right: 8, bottom: 0, left: -20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#2b302e" />
                    <XAxis dataKey="date" tickFormatter={shortDate} minTickGap={30} stroke="#7f8c86" />
                    <YAxis stroke="#7f8c86" />
                    <Tooltip contentStyle={{ background: "#151817", border: "1px solid #303734" }} />
                    <Legend />
                    <Line dot={false} strokeWidth={2} dataKey="median" stroke="#f5c451" />
                    <Line dot={false} strokeWidth={2} dataKey="weightedAverage" name="weighted avg" stroke="#43c59e" />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="empty-chart">No chart data.</div>
              )}
            </div>
          </div>

          <div className="panel order-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Public orders</p>
                <h3>Order book</h3>
              </div>
            </div>
            <div className="split-list">
              <OrderColumn title={selectedIsArcane ? `Sellers - Rank ${marketRank}` : "Sellers"} orders={liveSellers.slice(0, 8)} accent="sell" />
              <OrderColumn title={selectedIsArcane ? `Buyers - Rank ${marketRank}` : "Buyers"} orders={liveBuyers.slice(0, 8)} accent="buy" />
            </div>
          </div>

          <div className="panel log-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">My ledger</p>
                <h3>Buy and sell orders</h3>
              </div>
            </div>

            <div className="draft-row">
              <div className="segmented">
                <button className={draftForm.side === "buy" ? "active" : ""} onClick={() => loadSuggestedDraft("buy")}>
                  <ArrowDownToLine size={16} />
                  Buy
                </button>
                <button className={draftForm.side === "sell" ? "active" : ""} onClick={() => loadSuggestedDraft("sell")}>
                  <ArrowUpFromLine size={16} />
                  Sell
                </button>
              </div>
              <input
                type="number"
                min="1"
                value={draftForm.price || ""}
                placeholder="Price"
                onChange={(event) => setDraftForm({ ...draftForm, price: Number(event.target.value) })}
              />
              <input
                type="number"
                min="1"
                value={draftForm.quantity}
                onChange={(event) => setDraftForm({ ...draftForm, quantity: Number(event.target.value) })}
              />
              <button className="primary-button compact" onClick={saveDraft} disabled={!selected}>
                <Plus size={16} />
                Save draft
              </button>
              <button className="text-button compact" onClick={postOrder} disabled={!selected || !authToken || posting}>
                <ArrowUpFromLine size={16} />
                {posting ? "Posting..." : "Post now"}
              </button>
            </div>

            {itemDetails && (itemDetails.bulkTradable || itemDetails.maxRank !== undefined || itemDetails.maxCharges !== undefined || Boolean(itemDetails.subtypes.length)) && (
              <div className="order-options">
                {itemDetails.bulkTradable && (
                  <label>
                    Per trade
                    <input type="number" min="1" max="6" value={draftForm.perTrade} onChange={(event) => setDraftForm({ ...draftForm, perTrade: Number(event.target.value) })} />
                  </label>
                )}
                {itemDetails.maxRank !== undefined && (
                  <label>
                    Rank
                    <input type="number" min="0" max={itemDetails.maxRank} value={draftForm.rank} onChange={(event) => {
                      const rank = Number(event.target.value);
                      setDraftForm({ ...draftForm, rank });
                      if (selectedIsArcane) setMarketRank(rank);
                    }} />
                  </label>
                )}
                {itemDetails.maxCharges !== undefined && (
                  <label>
                    Charges
                    <input type="number" min="0" max={itemDetails.maxCharges} value={draftForm.charges} onChange={(event) => setDraftForm({ ...draftForm, charges: Number(event.target.value) })} />
                  </label>
                )}
                {Boolean(itemDetails.subtypes.length) && (
                  <label>
                    Type
                    <select value={draftForm.subtype} onChange={(event) => setDraftForm({ ...draftForm, subtype: event.target.value })}>
                      {itemDetails.subtypes.map((subtype) => <option key={subtype}>{subtype}</option>)}
                    </select>
                  </label>
                )}
              </div>
            )}

            {orderMessage && <div className="order-message">{orderMessage}</div>}

            <div className="order-help">
              Connect your verified Warframe Market account once per browser session. Post now creates the visible account order directly and only marks it posted after the API confirms it.
            </div>

            <div className="chart-box small">
              {historyChart.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={historyChart} margin={{ top: 8, right: 4, bottom: 0, left: -20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#2b302e" />
                    <XAxis dataKey="label" stroke="#7f8c86" />
                    <YAxis stroke="#7f8c86" />
                    <Tooltip contentStyle={{ background: "#151817", border: "1px solid #303734" }} />
                    <Bar dataKey="buy" stackId="a" fill="#43c59e" />
                    <Bar dataKey="sell" stackId="a" fill="#f08a5d" />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="empty-chart">No ledger entries.</div>
              )}
            </div>

            <div className="trade-list">
              {trades.slice(0, 10).map((trade) => (
                <article className="trade-row" key={trade.id}>
                  <div className={`side-badge ${trade.side}`}>{trade.side}</div>
                  <div>
                    <strong>{trade.itemName}</strong>
                    <span>
                      {trade.rank !== undefined ? `Rank ${trade.rank} / ` : ""}{trade.price}p x{trade.quantity} / {new Date(trade.createdAt).toLocaleDateString()}
                    </span>
                  </div>
                  <select value={trade.status} onChange={(event) => updateTradeStatus(trade.id, event.target.value as TradeLog["status"])}>
                    {STATUS_ORDER.map((status) => (
                      <option key={status}>{status}</option>
                    ))}
                  </select>
                  <a className="ghost-icon" href={marketItemUrl(trade.urlName)} target="_blank" rel="noreferrer" title="Open item">
                    <ExternalLink size={15} />
                  </a>
                  <button
                    className="ghost-icon"
                    onClick={() => setTrades(trades.filter((existing) => existing.id !== trade.id))}
                    title="Delete entry"
                  >
                    <Trash2 size={15} />
                  </button>
                </article>
              ))}
            </div>
          </div>

          <div className="panel depth-panel">
            <div className="panel-heading">
              <div>
                <p className="eyebrow">Market depth</p>
                <h3>Sell wall</h3>
              </div>
            </div>
            <div className="chart-box">
              {liveSellers.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={priceBuckets(liveSellers)} margin={{ top: 8, right: 6, bottom: 0, left: -20 }}>
                    <defs>
                      <linearGradient id="sellWall" x1="0" x2="0" y1="0" y2="1">
                        <stop offset="5%" stopColor="#43c59e" stopOpacity={0.7} />
                        <stop offset="95%" stopColor="#43c59e" stopOpacity={0.05} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#2b302e" />
                    <XAxis dataKey="price" stroke="#7f8c86" />
                    <YAxis stroke="#7f8c86" />
                    <Tooltip contentStyle={{ background: "#151817", border: "1px solid #303734" }} />
                    <Area type="monotone" dataKey="quantity" stroke="#43c59e" fill="url(#sellWall)" />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="empty-chart">No live sellers.</div>
              )}
            </div>
          </div>
        </section>
        </>
        )}
      </section>
    </main>
  );
}

function HuntView({
  deals,
  message,
  hunting,
  onScan,
  onCopy,
  onLoad
}: {
  deals: HuntDeal[];
  message: string;
  hunting: boolean;
  onScan: () => void;
  onCopy: (deal: HuntDeal) => void;
  onLoad: (deal: HuntDeal) => void;
}) {
  const bestProfit = deals.reduce((best, deal) => Math.max(best, deal.profit), 0);
  const instantDeals = deals.filter((deal) => deal.kind === "Instant buyer").length;

  return (
    <section className="hunt-view">
      <header className="hunt-view-header">
        <div>
          <p className="eyebrow">Warframe.market deal scanner</p>
          <h2>Hunt</h2>
        </div>
        <button className="hunt-button" onClick={onScan} disabled={hunting}>
          <Crosshair size={17} className={hunting ? "spin" : ""} />
          {hunting ? "Scanning..." : "Scan market"}
        </button>
      </header>

      <div className="hunt-summary">
        <Metric label="Verified deals" value={String(deals.length)} tone="green" />
        <Metric label="Best unit profit" value={formatPlat(bestProfit)} tone="amber" />
        <Metric label="Instant buyers" value={String(instantDeals)} tone="blue" />
      </div>

      <section className="hunt-panel standalone">
        <div className="hunt-heading">
          <div>
            <p className="eyebrow">Profit above 15p</p>
            <h3>Sniped items</h3>
          </div>
          <div className="hunt-actions">
            <span>{message || "Ready to scan."}</span>
            <button className="text-button compact" onClick={onScan} disabled={hunting}>
              <RefreshCw size={15} className={hunting ? "spin" : ""} />
              Scan again
            </button>
          </div>
        </div>

        {deals.length ? (
          <div className="hunt-table-wrap">
            <table className="hunt-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Seller</th>
                  <th>Buy</th>
                  <th>Resell</th>
                  <th>Profit</th>
                  <th>Signal</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {deals.map((deal) => (
                  <tr key={deal.key}>
                    <td>
                      <strong>{deal.item.itemName}</strong>
                      {(deal.rank !== undefined || deal.subtype) && <span>{deal.rank !== undefined ? `${isArcaneMarketItem(deal.item) ? "Arcane Rank" : "Rank"} ${deal.rank}` : ""}{deal.rank !== undefined && deal.subtype ? " / " : ""}{deal.subtype}</span>}
                    </td>
                    <td>{deal.seller}</td>
                    <td>{deal.buyPrice}p</td>
                    <td>{deal.resellPrice}p</td>
                    <td className="hunt-profit">+{deal.profit}p <span>{Math.round(deal.roi * 100)}%</span></td>
                    <td><span className={`hunt-kind ${deal.kind === "Instant buyer" ? "instant" : ""}`}>{deal.kind}</span></td>
                    <td>
                      <div className="hunt-row-actions">
                        <button className="icon-button" onClick={() => onCopy(deal)} title="Copy seller whisper"><Copy size={15} /></button>
                        <button className="text-button compact" onClick={() => onLoad(deal)}>Load item</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="hunt-empty">{hunting ? "Searching active listings..." : message || "No scan results yet."}</div>
        )}
      </section>
    </section>
  );
}

function Metric({ label, value, tone }: { label: string; value: string; tone: string }) {
  return (
    <div className={`metric ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function OrderColumn({ title, orders, accent }: { title: string; orders: MarketOrder[]; accent: "buy" | "sell" }) {
  return (
    <div className="order-column">
      <h4>{title}</h4>
      {orders.map((order, index) => (
        <div className="book-row" key={order.id}>
          <span className={`rank-dot ${accent}`}>{index + 1}</span>
          <strong>{order.price}p</strong>
          <span>x{order.quantity}</span>
          <span className="user-name">{order.user.name}</span>
        </div>
      ))}
      {!orders.length && <div className="empty-line">None online.</div>}
    </div>
  );
}

function useLocalStorage<T>(key: string, fallback: T) {
  const [value, setValue] = useState<T>(() => {
    const stored = localStorage.getItem(key);
    if (!stored) return fallback;
    try {
      return JSON.parse(stored) as T;
    } catch {
      return fallback;
    }
  });

  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(value));
  }, [key, value]);

  return [value, setValue] as const;
}

function percentile(values: number[], position: number) {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * position)));
  return sorted[index];
}

function formatPlat(value: number) {
  return value ? `${Math.round(value)}p` : "--";
}

function isLiveStatus(status: string) {
  return ["online", "ingame", "in_game", "online_ingame"].includes(status.toLowerCase());
}

function isArcaneMarketItem(item?: MarketItem | null) {
  return Boolean(item?.tags?.some((tag) => tag === "arcane" || tag === "arcane_enhancement"));
}

function shortDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function priceBuckets(orders: MarketOrder[]) {
  const buckets = new Map<number, number>();
  for (const order of orders.slice(0, 40)) {
    buckets.set(order.price, (buckets.get(order.price) ?? 0) + order.quantity);
  }
  return Array.from(buckets.entries()).map(([price, quantity]) => ({ price, quantity }));
}

function findHuntDeal(
  item: MarketItem,
  key: string,
  orders: MarketOrder[],
  rank?: number,
  subtype?: string
): HuntDeal | null {
  const variantOrders = orders.filter((order) =>
    order.visible &&
    order.price > 0 &&
    isLiveStatus(order.user.status) &&
    order.rank === rank &&
    order.subtype === subtype
  );
  const sells = variantOrders.filter((order) => order.type === "sell").sort((a, b) => a.price - b.price);
  const buys = variantOrders.filter((order) => order.type === "buy").sort((a, b) => b.price - a.price);
  const cheapest = sells[0];
  if (!cheapest) return null;

  const bestBuyer = buys.find((order) => order.user.name !== cheapest.user.name);
  const nextSeller = sells.find((order, index) => index > 0 && order.user.name !== cheapest.user.name);
  let resellPrice = 0;
  let kind: HuntDeal["kind"] | null = null;

  if (bestBuyer && bestBuyer.price > cheapest.price) {
    resellPrice = bestBuyer.price;
    kind = "Instant buyer";
  } else if (nextSeller && nextSeller.price - cheapest.price > HUNT_MIN_PROFIT) {
    resellPrice = nextSeller.price - 1;
    kind = "Undercut gap";
  }

  if (!kind) return null;
  const profit = resellPrice - cheapest.price;
  const roi = profit / cheapest.price;
  if (profit <= HUNT_MIN_PROFIT || roi < HUNT_MIN_ROI) return null;

  return {
    key,
    item,
    seller: cheapest.user.name,
    buyPrice: cheapest.price,
    resellPrice,
    profit,
    roi,
    quantity: Math.max(1, Math.min(cheapest.quantity, bestBuyer?.quantity ?? cheapest.quantity)),
    rank: cheapest.rank,
    subtype: cheapest.subtype,
    kind
  };
}

function rankHuntDeals(deals: HuntDeal[]) {
  return deals.sort((a, b) => {
    const kindDifference = Number(b.kind === "Instant buyer") - Number(a.kind === "Instant buyer");
    return b.profit - a.profit || kindDifference || b.roi - a.roi;
  });
}

function pause(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
