# Warframe Market Sniper

A local React dashboard for Warframe Market order analysis, one-click order management, snipe watches, trade history, and AlecaFrame inventory review.

## Features

- Live Warframe Market item search and public order books
- Buy and sell order creation for a connected verified account
- Removal of latest, buy, or sell account orders
- Snipe targets and suggested buy/resell prices
- Local trade ledger and price/depth charts
- Local AlecaFrame `lastData.dat` inventory sync
- Equipped, category, set-completion, and minimum-price inventory filters
- Rate-limited bulk sell-order posting

## Requirements

- Windows
- Node.js 20 or newer
- pnpm
- A verified Warframe Market account for account order actions
- AlecaFrame for automatic inventory sync

The inventory reader looks for `%LOCALAPPDATA%/AlecaFrame/lastData.dat`. Inventory data is decrypted and processed locally by the Vite development server and is not committed to Git.

## Run Locally

```powershell
pnpm install
pnpm dev
```

Open `http://127.0.0.1:5173/`.

Create a production bundle with:

```powershell
pnpm build
```

## Account Security

- The Warframe Market password is sent only during sign-in and is never written to disk by this project.
- The returned access token is stored in browser `sessionStorage` and expires when the browser session ends.
- `.gitignore` excludes token, inventory, environment, log, dependency, and build files.
- Review bulk order confirmations carefully before accepting them.

## API Use

The app identifies itself with a dedicated user agent and limits automated requests to respect Warframe Market's public API rate limit. Warframe Market's legacy authorization flow is deprecated and may change.

Warframe Market is a community project and is not associated with Digital Extremes. This project is an independent third-party tool and is not affiliated with Warframe Market, AlecaFrame, Overwolf, or Digital Extremes.

## License

MIT. See [LICENSE](LICENSE).

