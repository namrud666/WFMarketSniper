import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { createDecipheriv } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

function localInventoryPlugin() {
  return {
    name: "local-warframe-inventory",
    configureServer(server: any) {
      server.middlewares.use("/local/inventory", (_request: any, response: any) => {
        try {
          const filePath = join(process.env.LOCALAPPDATA ?? "", "AlecaFrame", "lastData.dat");
          const encrypted = readFileSync(filePath);
          const key = Buffer.from("LEO-ALEC\tEO-ALEC", "utf8");
          const iv = Buffer.from([49, 50, 70, 71, 66, 51, 54, 45, 76, 69, 51, 45, 113, 61, 57, 0]);
          const decipher = createDecipheriv("aes-128-cbc", key, iv);
          const decoded = Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
          let inventory = JSON.parse(decoded);
          if (inventory.InventoryJson) inventory = JSON.parse(inventory.InventoryJson);

          const equippedUpgradeIds = new Set<string>();
          const equipmentGroups = ["Suits", "LongGuns", "Pistols", "Melee", "Sentinels", "SentinelWeapons", "SpaceSuits", "SpaceGuns", "SpaceMelee", "MechSuits", "OperatorAmps"];
          for (const group of equipmentGroups) {
            for (const equipment of inventory[group] ?? []) {
              for (const config of equipment.Configs ?? []) {
                for (const upgradeId of config.Upgrades ?? []) {
                  if (typeof upgradeId === "string" && upgradeId) equippedUpgradeIds.add(upgradeId);
                }
              }
            }
          }

          const stacks = new Map<string, { gameRef: string; quantity: number; rank?: number; equipped: boolean }>();
          const stackGroups = ["Recipes", "MiscItems", "RawUpgrades", "SpecialItems", "FusionTreasures", "Antiques"];
          for (const group of stackGroups) {
            for (const entry of inventory[group] ?? []) {
              if (!entry.ItemType) continue;
              const key = `${entry.ItemType}|0`;
              const current = stacks.get(key);
              stacks.set(key, {
                gameRef: entry.ItemType,
                quantity: (current?.quantity ?? 0) + Math.max(1, Number(entry.ItemCount ?? 1)),
                equipped: false,
                ...(group === "RawUpgrades" ? { rank: 0 } : {})
              });
            }
          }

          for (const entry of inventory.Upgrades ?? []) {
            if (!entry.ItemType) continue;
            let rank = 0;
            try { rank = Number(JSON.parse(entry.UpgradeFingerprint ?? "{}").lvl ?? 0); } catch { rank = 0; }
            const itemId = entry.ItemId?.$oid ?? "";
            const equipped = equippedUpgradeIds.has(itemId);
            const key = `${entry.ItemType}|${rank}|${equipped ? "equipped" : "free"}`;
            const current = stacks.get(key);
            stacks.set(key, { gameRef: entry.ItemType, quantity: (current?.quantity ?? 0) + 1, rank, equipped });
          }

          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({
            source: filePath,
            updatedAt: statSync(filePath).mtime.toISOString(),
            items: Array.from(stacks.values())
          }));
        } catch (error) {
          response.statusCode = 404;
          response.setHeader("Content-Type", "application/json");
          response.end(JSON.stringify({ error: error instanceof Error ? error.message : "Inventory cache unavailable" }));
        }
      });
    }
  };
}

export default defineConfig({
  plugins: [react(), localInventoryPlugin()],
  server: {
    port: 5173,
    proxy: {
      "/wm": {
        target: "https://api.warframe.market",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/wm/, ""),
        headers: {
          "platform": "pc",
          "language": "en",
          "crossplay": "true",
          "User-Agent": "WarframeMarketSniper/0.1"
        }
      }
    }
  }
});
